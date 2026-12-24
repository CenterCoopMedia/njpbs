"use strict";
// Reads the public addresses of a Post and judges each answer. It loads no Firebase package, so the
// check of a release before its switch can use the same rules as the readback after it.
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { postRoutePath } = require("./post-slug-contract");

const PUBLIC_READ_TIMEOUT = "public-read-timeout";

function publicReadTimeout() {
  return Object.assign(new Error("Public Post confirmation timed out"), { code: PUBLIC_READ_TIMEOUT });
}

// Bound headers AND body consumption. Aborting alone need not settle a stalled
// stream; the deadline also prevents any late result from reaching settlement.
async function withinDeadline(milliseconds, work, stopped, timeoutError = publicReadTimeout) {
  stopped?.throwIfAborted();
  const controller = new AbortController();
  let timer, stop;
  const ended = new Promise((resolve, reject) => {
    // Settle with the guard's reason before the read can reject on abort.
    const end = (error) => {
      reject(error);
      controller.abort(error);
    };
    timer = setTimeout(() => end(timeoutError()), milliseconds);
    stop = () => end(stopped.reason);
    stopped?.addEventListener("abort", stop);
  });
  try {
    return await Promise.race([work(controller.signal), ended]);
  } finally {
    clearTimeout(timer);
    stopped?.removeEventListener("abort", stop);
    controller.abort();
  }
}

const isPublicRefreshPending = (response) =>
  response.headers.get("x-njpbs-publication-refresh") === "pending" && response.headers.get("retry-after") === "1";

async function verifyPublicHtml(response, maxBytes = 2 * 1024 * 1024, fullDocument = false, onChunk) {
  if (
    !response.body ||
    !/^[a-f0-9]{64}$/.test(response.headers.get("x-njpbs-html-sha256") ?? "") ||
    Number(response.headers.get("content-length")) > maxBytes
  )
    throw new Error("Public Post bytes are unavailable");
  const reader = response.body.getReader();
  let size = 0;
  const digest = createHash("sha256");
  let prefix = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) throw new Error("Public Post bytes exceed their bound");
      if (onChunk) onChunk(chunk.value);
      digest.update(chunk.value);
      if (fullDocument) {
        if (prefix.length < 1024) prefix = Buffer.concat([prefix, Buffer.from(chunk.value)]).subarray(0, 1024);
        tail = Buffer.concat([tail, Buffer.from(chunk.value)]).subarray(-1024);
      }
    }
  } finally {
    await reader.cancel();
  }
  const htmlDigest = digest.digest("hex");
  if (htmlDigest !== response.headers.get("x-njpbs-html-sha256")) {
    throw Object.assign(new Error("Public Post bytes changed"), { bytesChanged: true });
  }
  if (
    fullDocument &&
    (!/^\s*<!doctype html>/i.test(prefix.toString("utf8")) || !/<\/html\s*>/i.test(tail.toString("utf8")))
  ) {
    throw new Error("Public Page document is incomplete");
  }
  return htmlDigest;
}

// A 100 percent version deployment reaches edges over seconds, and
// ?cms-code= selects no version. On dev run 45409644014 (Nov. 24, 2026) the
// switch landed at 14:07:16.9Z, edges still answered from the previous version
// 4 to 6 s later, and a single read at about 9.5 s failed a working deploy.
// A read answered by the previous renderer is read again; the first answer
// from any other renderer is judged once. The wait ends on that answer; what it
// waits for is logged each notice interval.
const OWNED_ROUTE_ROLLOUT_NOTICE_MS = 60_000;
const OWNED_ROUTE_ROLLOUT_INTERVAL_MS = 1_000;
// A route can also answer wrong for a while after the switch, from the new
// renderer: a failed or slow Post authority read answers the durable
// withdrawal 410 (workers/src/transitional-post-read-worker.ts:437,462), and
// Worker and Functions authority caches keep a decision for up to 60 s
// (transitional-post-read-worker.ts:24, functions/lib/public-decision-cache.js:18).
// On release 4fd60c9 (Nov. 30, 2026) one such read per pass sent the whole
// reconcile pass back for 4.5 minutes. A wrong answer is read again on the
// rollout interval for this long, on that route only; the last answer decides.
const OWNED_ROUTE_SETTLE_MS = 60_000;
const CANDIDATE_ROLLOUT = Object.freeze({
  noticeMs: OWNED_ROUTE_ROLLOUT_NOTICE_MS,
  settleMs: OWNED_ROUTE_SETTLE_MS,
  now: Date.now,
  report: (notice) => console.warn(JSON.stringify({ event: "public_route_wait", ...notice })),
  wait: () => delay(OWNED_ROUTE_ROLLOUT_INTERVAL_MS),
});

// The dev staff gateway in front of dev.njpbs.org rebuilds every answer with
// "private, no-store" (workers/src/staff-site-worker.ts:24,145); production
// njpbs.org has no gateway and answers "no-store". Both forbid storage. The
// rule still refuses an answer a cache may keep, such as the Assets fallback,
// which is what the exact "no-store" comparison was stopping.
function forbidsStorage(value) {
  return (value ?? "").split(",").some((part) => part.split("=")[0].trim().toLowerCase() === "no-store");
}

// Refuses with the first compared field that differs, naming what was
// expected and what the answer carried.
function firstMismatch(checks) {
  for (const [field, expected, found, ok = found === expected] of checks) {
    if (!ok) return `${field} expected ${expected}, found ${found ?? "absent"}`;
  }
  return null;
}

async function refuseFirstMismatch(response, message, checks, details) {
  const mismatch = firstMismatch(checks);
  if (!mismatch) return;
  await response.body?.cancel();
  throw Object.assign(new Error(`${message}: ${mismatch}`), { wrongAnswer: true }, details);
}

// A Post that must be public gets an error answer that no cache keeps: readers miss that Post, and
// nothing else is wrong. A withdrawn Post that is still served, an answer that a cache may keep or
// another publication's page is not such an answer.
function postNotShown(expected, response) {
  const cacheControl = response.headers.get("cache-control");
  return (
    expected < 400 &&
    response.status >= 400 &&
    (forbidsStorage(cacheControl) || (response.status >= 500 && !cacheControl))
  );
}

// A read that got no answer proves nothing about the candidate. A refused
// redirect or a judged mismatch is an answer.
function unansweredRead(error) {
  return (
    error?.code === PUBLIC_READ_TIMEOUT ||
    (error instanceof TypeError && ["fetch failed", "terminated"].includes(error.message))
  );
}

// Reads one public path until an answer comes from a renderer other than the
// previous one, then lets judge decide it. A refused answer is read again until
// settleMs after the first refusal. Each unanswered read doubles the time the
// next one gets, so a slow answer is waited for.
async function judgeCandidateAnswer(
  { url, fetchPublic, headers, candidate, previousRendererSha, stopped, rollout = CANDIDATE_ROLLOUT },
  judge,
) {
  const previous = previousRendererSha && previousRendererSha !== candidate.commitSha ? previousRendererSha : null;
  const started = rollout.now();
  let noticeAt = started + rollout.noticeMs,
    readMs = 10_000,
    waitingFor,
    settleUntil,
    refusal;
  // Read the body inside the deadline; the deadline aborts the request when it settles.
  // After a refusal, no read outlasts the settle window.
  const read = () =>
    withinDeadline(
      refusal ? Math.max(1, Math.min(readMs, settleUntil - rollout.now())) : readMs,
      async (signal) => {
        const response = await fetchPublic(url, {
          method: "GET",
          redirect: "manual",
          signal,
          headers: new Headers(headers),
        });
        // Assets answer while the Post authority read is still out: not an answer yet.
        const pending = isPublicRefreshPending(response)
          ? `The public route still waits for its Post authority (${response.status})`
          : previous && response.headers.get("x-njpbs-renderer-sha") === previous
            ? "The public route still answers from the previous renderer; the candidate version has not reached it"
            : null;
        if (pending) await response.body?.cancel();
        else await judge(response);
        return pending;
      },
      stopped,
    );
  for (;;) {
    try {
      waitingFor = await read();
      if (!waitingFor) return;
    } catch (error) {
      if (unansweredRead(error)) {
        waitingFor = `The public route did not answer: ${error.message}${error.cause?.code ? ` (${error.cause.code})` : ""}`;
        readMs = Math.min(readMs * 2, 30 * 60_000);
      } else {
        if (stopped?.aborted) throw error;
        refusal = error;
        settleUntil ??= rollout.now() + rollout.settleMs;
        waitingFor = `The public route answered wrong: ${error.message}`;
      }
    }
    // The window ends on time even when later reads get no answer.
    if (refusal && rollout.now() >= settleUntil) throw refusal;
    if (rollout.now() >= noticeAt) {
      rollout.report({ path: new URL(url).pathname, waitedMs: rollout.now() - started, waitingFor });
      noticeAt = rollout.now() + rollout.noticeMs;
    }
    await rollout.wait();
    stopped?.throwIfAborted();
  }
}

// Staff keep publishing during the lease. An answer that differs from the
// owner read before the readback is judged once more against the owner read
// after it, so a Post published or unpublished during the readback does not
// fail the release. Static proofs keep their own expectations.
async function verifyOwnedPostRoutes({
  state,
  staticProof,
  contentRedirectUrl,
  spotlight = false,
  candidate,
  admission,
  fetchPublic,
  target,
  headers,
  previousRendererSha,
  stopped,
  rollout = CANDIDATE_ROLLOUT,
  currentState,
  currentSpotlight,
}) {
  const slugs = staticProof?.ownedSlugs ?? state.ownedSlugs;
  let owner = state,
    redirect = contentRedirectUrl;
  // The candidate serves every owned slug of a Spotlight Post under its section.
  let section = spotlight;
  const checks = (slug, response) => {
    // New-admission selection cannot discard an already accepted route.
    // Invalid metadata still refuses visible proof; retained withdrawals stay absent.
    const enabled = !!staticProof || !owner.visible || (candidate.noBuildPost.enabled && admission.valid);
    const expected = !enabled
      ? 503
      : !(staticProof?.visible ?? owner.visible)
        ? 410
        : slug === (staticProof?.slug ?? owner.slug)
          ? redirect
            ? 302
            : 200
          : 308;
    const header = (name) => response.headers.get(name);
    return {
      expected,
      list: [
        ["status", expected, response.status],
        ["cache-control", "a no-store directive", header("cache-control"), forbidsStorage(header("cache-control"))],
        ...(enabled
          ? [
              [
                "x-njpbs-content-source",
                staticProof ? "cms-static-return" : "cms-no-build",
                header("x-njpbs-content-source"),
              ],
              ["x-njpbs-publication-operation", owner.operationId, header("x-njpbs-publication-operation")],
              [
                "x-njpbs-source-version",
                String(staticProof?.sourceVersion ?? owner.sourceVersion),
                header("x-njpbs-source-version"),
              ],
              ["x-njpbs-renderer-sha", candidate.commitSha, header("x-njpbs-renderer-sha")],
            ]
          : []),
        ...(enabled && !staticProof
          ? [
              [
                "x-njpbs-admission-revision",
                String(admission.admissionRevision ?? "unavailable"),
                header("x-njpbs-admission-revision"),
              ],
            ]
          : []),
        ...(expected === 308
          ? [["location", postRoutePath(staticProof?.slug ?? owner.slug, section), header("location")]]
          : []),
        ...(expected === 302
          ? [
              ["location", redirect, header("location")],
              ["x-robots-tag", "noindex, nofollow", header("x-robots-tag")],
            ]
          : []),
      ],
    };
  };
  // A newer owner is read in full again: it can own more routes (a slug
  // change) or turn an already read alias back into its canonical route.
  const read = new Set();
  for (let slug; (slug = (staticProof ? slugs : owner.ownedSlugs).find((next) => !read.has(next))) !== undefined;) {
    read.add(slug);
    await judgeCandidateAnswer(
      {
        url: `${target.origin}${postRoutePath(slug, section)}?cms-code=${candidate.workerVersionId}`,
        fetchPublic,
        headers,
        candidate,
        previousRendererSha,
        stopped,
        rollout,
      },
      async (response) => {
        let judged = checks(slug, response);
        if (firstMismatch(judged.list) && currentState && !staticProof) {
          const current = await currentState();
          if (
            current?.operationId &&
            current.mode !== "static" &&
            current.ownedSlugs.includes(slug) &&
            (current.operationId !== owner.operationId || current.sourceVersion !== owner.sourceVersion)
          ) {
            owner = current;
            redirect = current.contentRedirectUrl;
            const currentSection = Boolean(await currentSpotlight?.());
            read.clear();
            if (currentSection !== section) {
              // The answer came from the old section address; read this slug again at the new one.
              section = currentSection;
              await response.body?.cancel();
              return;
            }
            read.add(slug);
            judged = checks(slug, response);
          }
        }
        await refuseFirstMismatch(
          response,
          `The public candidate did not preserve its instant Post routes (${postRoutePath(slug, section)})`,
          judged.list,
          {
            postNotShown: postNotShown(judged.expected, response),
            withdrawnServed: judged.expected === 410 && response.status < 400,
          },
        );
        if (judged.expected === 200) await verifyPublicHtml(response);
        else await response.body?.cancel();
      },
    );
  }
}

module.exports = {
  CANDIDATE_ROLLOUT,
  PUBLIC_READ_TIMEOUT,
  forbidsStorage,
  isPublicRefreshPending,
  judgeCandidateAnswer,
  publicReadTimeout,
  refuseFirstMismatch,
  unansweredRead,
  verifyOwnedPostRoutes,
  verifyPublicHtml,
  withinDeadline,
};

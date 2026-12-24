"use strict";
const { operatorRefusal } = require("./operator-refusal");

const { postRoutePath, postRoutePaths } = require("./post-slug-contract");
const { createHash, randomUUID } = require("node:crypto");
const { contentLink } = require("./content-link");
const { setTimeout: delay } = require("node:timers/promises");
const { FieldValue } = require("firebase-admin/firestore");
const { TRANSPORT, readNoBuildPostDecisionInTransaction } = require("./no-build-post-publication");
const {
  isNoBuildPostId,
  readNoBuildPostOwner,
  listNoBuildPostOwners,
  readNoBuildPostCapability,
  effectiveNoBuildPostState,
} = require("./no-build-post-ownership");
const { spotlightRouteFor } = require("./no-build-post-state");
const { settleBuildQueue, settleBuildQueueInTransaction } = require("./publish-build-state");
const { selectReleasePosts } = require("./release-post-selection");
const { publishedBlockResourceError } = require("./published-resource-check");
const { postProofDue } = require("./no-build-post-proof-state");
const {
  publicationAttempt,
  publicationClaim,
  publicationFailure,
  publicationRetry,
  readReleaseLeased,
} = require("./background-output-attempt");
const { readNoBuildFamilyAdmission } = require("./no-build-family-admission");
const {
  deploymentPublicationTarget,
  assertPublicationTarget,
  assertPublicationDatabase,
  publicationPostCacheTag,
} = require("./publication-target");
const { readPublicContextRevisionInTransaction, publicContextDigestInRange } = require("./public-context-revision");
const DUE_QUEUE_LIMIT = 32;

function assertReadbackTarget(firestore, target) {
  const expected = assertPublicationTarget(target);
  const emulator =
    /^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") &&
    /^demo-[a-z0-9-]+$/.test(firestore.projectId ?? "");
  if (!emulator) assertPublicationDatabase(firestore, expected);
  return expected;
}

function publicReadbackHeaders(target, value) {
  const headers = new Headers(value);
  const id = headers.get("cf-access-client-id");
  const secret = headers.get("cf-access-client-secret");
  if (target.environment === "development" ? !id?.trim() || !secret?.trim() : id !== null || secret !== null) {
    throw new Error("Public Post readback credentials do not match its target");
  }
  for (const name of headers.keys()) {
    if (!["cf-access-client-id", "cf-access-client-secret", "cache-control"].includes(name))
      throw new Error("Invalid public Post readback headers");
  }
  return headers;
}

const PUBLIC_READ_TIMEOUT = "public-read-timeout";

function publicReadTimeout() {
  return Object.assign(new Error("Public Post confirmation timed out"), { code: PUBLIC_READ_TIMEOUT });
}

function wakeReadTimeout() {
  return Object.assign(publicReadTimeout(), { wakeDeadline: true });
}

function endedByWake(error) {
  return error?.code === PUBLIC_READ_TIMEOUT && error.wakeDeadline === true;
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

function withinWakeDeadline(milliseconds, work) {
  return withinDeadline(milliseconds, work, undefined, wakeReadTimeout);
}

async function purgePostRoutes(state, config, fetchImpl, target) {
  const routes = [...new Set(state.ownedSlugs.map((slug) => publicationPostCacheTag(target, slug)))];
  if (!routes.length || routes.length > 100 || !state.ownedSlugs.includes(state.slug))
    throw new Error("Invalid Post purge routes");
  const tags = [...routes, publicationPostCacheTag(target, "background")];
  await purgePublicCacheTags(tags, config, fetchImpl);
  return { operationId: state.operationId, tags, acknowledged: true };
}

async function purgePublicCacheTags(tags, config, fetchImpl) {
  if (!/^[a-f0-9]{32}$/.test(config?.zoneId ?? "") || !config?.token)
    throw new Error("Public purge configuration is unavailable");
  return withinDeadline(5_000, async (signal) => {
    for (let offset = 0; offset < tags.length; offset += 100) {
      const response = await fetchImpl(`https://api.cloudflare.com/client/v4/zones/${config.zoneId}/purge_cache`, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ tags: tags.slice(offset, offset + 100) }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Post purge failed");
      }
      const result = await response.json();
      if (result?.success !== true) throw new Error("Post purge failed");
    }
  });
}

// Home uses the existing Post background tag and purge transport. Fetch the
// already-bound secret only when publication confirmation needs invalidation.
async function purgePublicHome({ target, fetchPurge = fetch, purgeConfig } = {}) {
  if (assertPublicationTarget(target).environment !== "production") return;
  const config = purgeConfig ?? {
    zoneId: process.env.CMS_MEDIA_CLOUDFLARE_ZONE_ID,
    token: process.env.CMS_MEDIA_CACHE_PURGE_TOKEN,
  };
  await purgePublicCacheTags([publicationPostCacheTag(target, "background")], config, fetchPurge);
}

const isPublicRefreshPending = (response) =>
  response.headers.get("x-njpbs-publication-refresh") === "pending" && response.headers.get("retry-after") === "1";

async function readPublicPostAfterRefresh(url, fetchPublic, signal, headers, observed = {}) {
  headers = new Headers(headers);
  while (!signal.aborted) {
    const response = await fetchPublic(url, {
      method: "GET",
      redirect: "manual",
      signal,
      ...(headers.keys().next().done ? {} : { headers }),
    });
    observed.refreshPending = isPublicRefreshPending(response);
    if (!observed.refreshPending) return response;
    await response.body?.cancel();
    // Public reads return Assets while their edge refresh runs. This polling is
    // inside the existing ten-second deadline and retains the same operation.
    await delay(1_000, undefined, { signal });
  }
  throw new Error("Public Post confirmation timed out");
}

async function readPublicPostReceipt(state, fetchPublic, signal, target, headers, observed) {
  const path = postRoutePath(state.slug, state.spotlight === true);
  const read = async () => {
    const response = await readPublicPostAfterRefresh(
      `${target.origin}${path}`,
      fetchPublic,
      signal,
      headers,
      observed,
    );
    // A renderer activated after acceptance can serve the Post from the other
    // section of its slug. Follow that single 301 to the address it serves.
    const location = response.status === 301 && response.headers.get("location");
    if (!location || location === path || !postRoutePaths(state.slug).includes(location)) return response;
    await response.body?.cancel();
    return readPublicPostAfterRefresh(`${target.origin}${location}`, fetchPublic, signal, headers, observed);
  };
  const response = await read();
  const header = (name) => response.headers.get(name);
  const redirect = state.visible && state.contentRedirectUrl;
  await refuseFirstMismatch(response, "Public Post receipt is unavailable", [
    ["status", state.visible ? (redirect ? 302 : 200) : 410, response.status],
    ...(redirect
      ? [
          ["location", state.contentRedirectUrl, header("location")],
          ["x-robots-tag", "noindex, nofollow", header("x-robots-tag")],
        ]
      : []),
    ["cache-control", "no-store", header("cache-control")],
    ["x-njpbs-content-source", "cms-no-build", header("x-njpbs-content-source")],
    ["x-njpbs-publication-operation", state.operationId, header("x-njpbs-publication-operation")],
    ["x-njpbs-source-version", String(state.sourceVersion), header("x-njpbs-source-version")],
    ["x-njpbs-snapshot-sha256", state.snapshotDigest ?? null, header("x-njpbs-snapshot-sha256")],
    ["x-njpbs-dataset-figures-sha256", state.datasetFiguresDigest ?? null, header("x-njpbs-dataset-figures-sha256")],
    // Without the durable marker an outage copy could still show this Post.
    ...(state.visible
      ? []
      : [["x-njpbs-durable-withdrawal-operation", state.operationId, header("x-njpbs-durable-withdrawal-operation")]]),
  ]);
  const revisionHeader = response.headers.get("x-njpbs-admission-revision");
  const admissionRevision = /^[1-9][0-9]*$/.test(revisionHeader ?? "") ? Number(revisionHeader) : null;
  if (
    (admissionRevision === null && (state.visible || revisionHeader !== "unavailable")) ||
    (admissionRevision !== null && !Number.isSafeInteger(admissionRevision))
  ) {
    await response.body?.cancel();
    throw new Error("Public admission receipt is unavailable");
  }
  const htmlDigest = state.visible && !state.contentRedirectUrl ? await verifyPublicHtml(response) : null;
  if (!state.visible || state.contentRedirectUrl) await response.body?.cancel();
  return {
    operationId: state.operationId,
    sourceVersion: state.sourceVersion,
    visible: state.visible,
    htmlDigest,
    ...(state.visible && state.contentRedirectUrl ? { contentRedirectUrl: response.headers.get("location") } : {}),
    admissionRevision,
    rendererSha: response.headers.get("x-njpbs-renderer-sha"),
    contextDigest: response.headers.get("x-njpbs-context-sha256"),
    ...(state.snapshotDigest ? { snapshotDigest: state.snapshotDigest } : {}),
    ...(state.datasetFiguresDigest ? { datasetFiguresDigest: state.datasetFiguresDigest } : {}),
  };
}

/** The one wait of every public proof. A page answers in steps: 503 while its CMS read is slow, then an earlier
 * publication, then its own. Only that last answer is the proof, so every other one is read again until the limit.
 * A newer publication ends the wait, because its own check proves the page. */
async function untilProved(
  milliseconds,
  read,
  { observed = /** @type {{ refusal?: unknown }} */ ({}), isCurrent = async () => true } = {},
) {
  return withinDeadline(milliseconds, async (signal) => {
    for (;;) {
      try {
        return await read(signal);
      } catch (error) {
        if (signal.aborted) throw error;
        observed.refusal = error;
        if (!(await isCurrent())) throw error;
      }
      await delay(1_000, undefined, { signal });
    }
  });
}

/** The page can still be on its way when the first wait ends, so that check goes on at once. */
function proofWaitEnded(error) {
  return error?.code === PUBLIC_READ_TIMEOUT;
}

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

// floorDigest is the context the publication settled against. The response
// may carry it or any later context: its operation header already proves it
// was rendered after the publication's own context change (#778).
async function assertCurrentPostReceipt(firestore, transaction, state, receipt, { floorDigest = null } = {}) {
  const current = (await readNoBuildPostOwner({ firestore, transaction, postId: state.postId })).state;
  const pointer = (await transaction.get(firestore.doc("system/publicDeployment"))).data();
  const contextRevision = await readPublicContextRevisionInTransaction(transaction, firestore);
  const admission = await readNoBuildFamilyAdmission({ firestore, transaction });
  const serving = effectiveNoBuildPostState(current, await readNoBuildPostCapability({ firestore, transaction }));
  if (admission.admissionRevision !== receipt.admissionRevision) throw new Error("Public admission changed");
  if (
    current?.operationId !== receipt.operationId ||
    current.sourceVersion !== receipt.sourceVersion ||
    current.visible !== receipt.visible ||
    current.snapshotDigest !== receipt.snapshotDigest ||
    current.datasetFiguresDigest !== receipt.datasetFiguresDigest ||
    serving?.rendererSha !== receipt.rendererSha ||
    serving.rendererSha !== pointer.activeCommitSha
  )
    throw new Error("Public Post receipt changed");
  if (!publicContextDigestInRange(receipt.contextDigest, contextRevision, { floorDigest })) {
    throw new Error(
      `Public Post context is outside the publication range: found ${receipt.contextDigest ?? "absent"}, current revision ${contextRevision}`,
    );
  }
}

// The stored reason separates a timeout, a pending edge refresh, a header
// mismatch and a changed publication. Unknown errors keep only their code.
function postProofError(error, observed, subject = "Post") {
  if (error?.code === PUBLIC_READ_TIMEOUT) {
    if (observed.refusal) return postProofError(observed.refusal, {}, subject);
    return observed.refreshPending
      ? `Public ${subject} check timed out while the public edge refresh was pending`
      : `Public ${subject} check timed out`;
  }
  if (typeof error?.message === "string" && /^(Public |The public |Post purge failed$)/.test(error.message))
    return error.message.slice(0, 300);
  if (unansweredRead(error)) return `Public ${subject} check got no answer from the public site`;
  return `Public ${subject} check failed (${String(error?.code ?? error?.name ?? "unknown").slice(0, 80)})`;
}

// Requires the #3208 public Worker: after a successful purge its next request
// awaits current authority and renders this snapshot, without an Assets fallback.
async function settleServedPost({ firestore, state, claim, purgeReceipt, now }) {
  return firestore.runTransaction(async (transaction) => {
    let servingReceipt;
    const settled = await settleBuildQueueInTransaction(firestore, transaction, {
      queueId: state.operationId,
      status: "success",
      acceptQueue: (queue) => queue.transport === TRANSPORT && queue.claim === claim,
      preflight: async () => {
        const owner = (await readNoBuildPostOwner({ firestore, transaction, postId: state.postId })).state;
        const serving = effectiveNoBuildPostState(owner, await readNoBuildPostCapability({ firestore, transaction }));
        const reply = await readNoBuildPostDecisionInTransaction({
          firestore,
          transaction,
          path: postRoutePath(state.slug, state.spotlight === true),
          rendererSha: serving?.rendererSha,
        });
        const document = (await transaction.get(firestore.doc(`cmsPosts/${state.postId}`))).data();
        if (
          reply.kind !== "post" ||
          reply.receipt.operationId !== state.operationId ||
          reply.receipt.sourceVersion !== state.sourceVersion ||
          document?.publishBuildPending !== true ||
          document.publishBuildQueueId !== state.operationId
        )
          throw new Error("Public Post serving changed");
        servingReceipt = reply.receipt;
        await assertCurrentPostReceipt(firestore, transaction, state, servingReceipt, {
          floorDigest: servingReceipt.contextDigest,
        });
      },
      queueUpdate: () => ({
        status: "success",
        completedAt: FieldValue.serverTimestamp(),
        error: null,
        claim: null,
        nextAttemptAt: null,
        servingReceipt,
        purgeReceipt,
        postProof: { status: "pending", ...publicationClaim({}, claim, now()), error: null },
      }),
    });
    if (settled !== "settled") return false;
    transaction.update(firestore.doc(`cmsPosts/${state.postId}`), {
      publicPostProof: {
        operationId: state.operationId,
        sourceVersion: state.sourceVersion,
        status: "pending",
        retryPending: true,
      },
    });
    return true;
  });
}

async function postOperationIsCurrent(firestore, state) {
  return (
    (await readNoBuildPostOwner({ firestore, transaction: undefined, postId: state.postId })).state?.operationId ===
    state.operationId
  );
}

async function verifyServedPost({ firestore, state, claim, fetchPublic, target, readHeaders, now, proofWaitMs }) {
  const queueRef = firestore.doc(`cmsPublishQueue/${state.operationId}`);
  const postRef = firestore.doc(`cmsPosts/${state.postId}`);
  const observed = {};
  let cause, waitEnded;
  try {
    const receipt = await untilProved(
      proofWaitMs,
      (signal) => readPublicPostReceipt(state, fetchPublic, signal, target, readHeaders, observed),
      { observed, isCurrent: () => postOperationIsCurrent(firestore, state) },
    );
    await firestore.runTransaction(async (transaction) => {
      const queue = (await transaction.get(queueRef)).data();
      const document = (await transaction.get(postRef)).data();
      if (queue?.status !== "success" || queue.postProof?.claim !== claim) return;
      await assertCurrentPostReceipt(firestore, transaction, state, receipt, {
        floorDigest: queue.servingReceipt?.contextDigest,
      });
      transaction.update(queueRef, {
        publicReceipt: receipt,
        postProof: {
          ...queue.postProof,
          status: "verified",
          claim: null,
          nextAttemptAt: null,
          error: null,
          completedAt: FieldValue.serverTimestamp(),
        },
      });
      if (
        document?.publicPostProof?.operationId === state.operationId &&
        document.published?.sourceVersion === state.sourceVersion
      ) {
        transaction.update(postRef, {
          "publicPostProof.status": "verified",
          "publicPostProof.retryPending": false,
          "publicPostProof.error": null,
        });
      }
    });
    return;
  } catch (error) {
    cause = postProofError(error, observed); /* Publication stays successful; its proof retries. */
    waitEnded = proofWaitEnded(error);
  }
  await firestore.runTransaction(async (transaction) => {
    const queue = (await transaction.get(queueRef)).data();
    const document = (await transaction.get(postRef)).data();
    if (queue?.status !== "success" || queue.postProof?.claim !== claim) return;
    const failure = publicationFailure(
      queue.postProof,
      "postProof",
      now(),
      await readReleaseLeased(firestore, transaction),
      cause,
      waitEnded,
    );
    const resourceError =
      document?.published?.sourceVersion === state.sourceVersion
        ? publishedBlockResourceError(document.published.blocks ?? [], "/posts/")
        : null;
    failure.error = resourceError ?? cause;
    transaction.update(queueRef, failedPostProof(queue, failure));
    if (
      document?.publicPostProof?.operationId === state.operationId &&
      document.published?.sourceVersion === state.sourceVersion
    ) {
      transaction.update(postRef, {
        "publicPostProof.status": "failed",
        "publicPostProof.retryPending": failure.nextAttemptAt !== null,
        "publicPostProof.error": failure.error,
      });
    }
  });
}

// The alert pass finds an exhausted proof by this marker and deletes it once
// the alert is sent or the proof no longer needs one.
function failedPostProof(queue, failure) {
  return {
    postProof: { ...queue.postProof, ...failure },
    ...(failure.nextAttemptAt === null ? { postProofAlertPendingAt: FieldValue.serverTimestamp() } : {}),
  };
}

// Only the owner's current operation is retried. A proof whose publication a
// later withdrawal or publication replaced proves nothing current, so it is
// closed as superseded instead of keeping its retry time. On Nov. 30, 2026, 24
// replaced proofs created from Oct. 30 on still showed a retry due.
async function closeReplacedPostProof(firestore, queueRef, now) {
  await firestore.runTransaction(async (transaction) => {
    const queue = (await transaction.get(queueRef)).data();
    if (!postProofDue(queue, now()) || typeof queue.noBuildPost?.postId !== "string") return;
    const owner = (await readNoBuildPostOwner({ firestore, transaction, postId: queue.noBuildPost.postId })).state;
    if (owner?.operationId === queueRef.id) return;
    transaction.update(queueRef, {
      postProof: { ...queue.postProof, status: "superseded", claim: null, nextAttemptAt: null },
    });
  });
}

// Publication and its later proof keep independent bounded retries under the
// same queue. A lost process after success cannot leave the proof unowned.
async function recoverNoBuildPostDetail({
  firestore,
  fetchPublic = fetch,
  fetchPurge = fetch,
  purgeConfig,
  operationId,
  now = Date.now,
  target = deploymentPublicationTarget(firestore),
  headers = {},
  proofWaitMs = 10_000,
}) {
  target = assertReadbackTarget(firestore, target);
  const readHeaders = publicReadbackHeaders(target, headers);
  if (!operationId) {
    // Reserve time for the last bounded purge/readback before the scheduler's
    // sixty-second limit. A retry is discoverable through its existing due time.
    const startedAt = now();
    const deadline = startedAt + 45_000;
    const queues = firestore.collection("cmsPublishQueue");
    const [details, proofs, withdrawn] = await Promise.all([
      queues.where("nextAttemptAt", "<=", startedAt).limit(DUE_QUEUE_LIMIT).get(),
      queues.where("postProof.nextAttemptAt", "<=", startedAt).limit(DUE_QUEUE_LIMIT).get(),
      // Only removals with work carry the marker, so no limit can starve one.
      // Older rows need no marker: on Dec. 21, 2026, every withdrawn owner had its receipt.
      queues.orderBy("withdrawalOutputsPendingAt").get(),
    ]);
    // An idle minute reads only due rows and their own owners, never every
    // owner (#1140). A full owner read remains for a filled due query.
    const activeIds = new Set();
    const isActive = (state) => Boolean(state?.operationId) && state.mode !== "static";
    for (const row of [...details.docs, ...proofs.docs]) {
      const postId = row.data()?.noBuildPost?.postId;
      if (row.data()?.transport !== TRANSPORT || !isNoBuildPostId(postId)) continue;
      const { state } = await readNoBuildPostOwner({ firestore, transaction: undefined, postId });
      if (isActive(state) && state.operationId === row.id) activeIds.add(row.id);
    }
    const due = new Map();
    const addDue = (row) => {
      if (!activeIds.has(row.id)) return;
      const queue = row.data();
      if (queue?.transport !== TRANSPORT || (!publicationAttempt(queue, "post", now()) && !postProofDue(queue, now())))
        return;
      due.set(row.id, queue.status === "success" ? queue.postProof.nextAttemptAt : queue.nextAttemptAt);
    };
    if (details.size < DUE_QUEUE_LIMIT && proofs.size < DUE_QUEUE_LIMIT) {
      details.docs.forEach(addDue);
      proofs.docs.forEach(addDue);
    } else {
      // If either query fills, read the current owners' queues so old rows
      // cannot hide due work.
      (await listNoBuildPostOwners({ firestore })).forEach(({ state }) => {
        if (isActive(state)) activeIds.add(state.operationId);
      });
      const ids = [...activeIds];
      for (let offset = 0; offset < ids.length && now() < deadline; offset += 100) {
        const rows = await firestore.getAll(...ids.slice(offset, offset + 100).map((id) => queues.doc(id)));
        rows.forEach(addDue);
      }
    }
    const ordered = [...due].sort(
      ([leftId, leftTime], [rightId, rightTime]) => leftTime - rightTime || leftId.localeCompare(rightId),
    );
    for (let offset = 0; offset < ordered.length && now() < deadline; offset += 4) {
      await Promise.all(
        ordered.slice(offset, offset + 4).map(([operationId]) =>
          recoverNoBuildPostDetail({
            firestore,
            fetchPublic,
            fetchPurge,
            purgeConfig,
            operationId,
            now,
            target,
            headers: readHeaders,
            proofWaitMs,
          }),
        ),
      );
    }
    for (const row of proofs.docs) {
      if (now() >= deadline) break;
      if (!activeIds.has(row.id)) await closeReplacedPostProof(firestore, row.ref, now);
    }
    for (const row of withdrawn.docs) {
      if (now() >= deadline) break;
      try {
        await require("./no-build-post-withdrawal").settlePostWithdrawalOutputs({ firestore, operationId: row.id });
      } catch {
        /* Unknown output proof keeps removal feedback pending. */
      }
    }
    return;
  }
  if (!/^[A-Za-z0-9]{20}$/.test(operationId)) throw new Error("Invalid Post confirmation operation");
  const accepted = (await firestore.doc(`cmsPublishQueue/${operationId}`).get()).data();
  if (accepted?.transport !== TRANSPORT || typeof accepted.noBuildPost?.postId !== "string") return;
  const owner = await readNoBuildPostOwner({ firestore, postId: accepted.noBuildPost.postId });
  const state = owner.state;
  if (!state?.operationId || state.mode === "static" || state.operationId !== operationId) return;
  const queueRef = firestore.doc(`cmsPublishQueue/${state.operationId}`);
  const claim = randomUUID();
  const acquired = await firestore.runTransaction(async (transaction) => {
    const queue = (await transaction.get(queueRef)).data();
    const current = (await readNoBuildPostOwner({ firestore, transaction, postId: state.postId })).state;
    if (!queue || queue.transport !== TRANSPORT || current?.operationId !== state.operationId) return false;
    if (postProofDue(queue, now())) {
      if (publicationAttempt(queue.postProof, "postProof", now()) === "exhaust") {
        const postRef = firestore.doc(`cmsPosts/${state.postId}`);
        const document = (await transaction.get(postRef)).data();
        // Exhaustion keeps the last attempt's reason instead of the generic one.
        const failure = publicationFailure(
          queue.postProof,
          "postProof",
          now(),
          await readReleaseLeased(firestore, transaction),
        );
        if (queue.postProof.error) failure.error = queue.postProof.error;
        transaction.update(queueRef, failedPostProof(queue, failure));
        if (
          document?.publicPostProof?.operationId === state.operationId &&
          document.published?.sourceVersion === state.sourceVersion
        ) {
          transaction.update(postRef, {
            "publicPostProof.status": "failed",
            "publicPostProof.retryPending": failure.nextAttemptAt !== null,
            "publicPostProof.error": failure.error,
          });
        }
        return "exhausted";
      }
      transaction.update(queueRef, {
        postProof: { ...queue.postProof, status: "pending", ...publicationClaim(queue.postProof, claim, now()) },
      });
      return "proof";
    }
    const attempt = publicationAttempt(queue, "post", now());
    if (!attempt) return false;
    if (attempt === "exhaust") {
      const { isDeepStrictEqual: same } = require("node:util");
      const operation = queue.noBuildPost;
      if (
        operation?.schemaVersion !== 1 ||
        [
          "postId",
          "operationId",
          "sourceVersion",
          "visible",
          "rendererSha",
          "generation",
          "slug",
          "ownedSlugs",
          "snapshotDigest",
          "datasetFiguresDigest",
          "contentRedirectUrl",
        ].some((key) => !same(operation[key], current[key])) ||
        !same(current.runtime, queue.backgroundRuntime)
      )
        return false;
      transaction.update(
        queueRef,
        publicationFailure(queue, "post", now(), await readReleaseLeased(firestore, transaction)),
      );
      return "exhausted";
    }
    transaction.update(queueRef, publicationClaim(queue, claim, now()));
    return true;
  });
  if (!acquired) return;
  if (acquired === "exhausted") return;
  const proof = { firestore, state, claim, fetchPublic, target, readHeaders, now, proofWaitMs };
  if (acquired === "proof") return verifyServedPost(proof);
  const observed = {};
  let reason;
  let waitEnded = false;
  try {
    const purgeReceipt = await purgePostRoutes(state, purgeConfig, fetchPurge, target);
    if (state.visible) {
      if (await settleServedPost({ firestore, state, claim, purgeReceipt, now })) {
        await verifyServedPost(proof);
      }
      return;
    }
    const receipt = await untilProved(
      proofWaitMs,
      (signal) => readPublicPostReceipt(state, fetchPublic, signal, target, readHeaders, observed),
      { observed, isCurrent: () => postOperationIsCurrent(firestore, state) },
    );
    await settleBuildQueue(firestore, {
      queueId: state.operationId,
      status: "success",
      acceptQueue: (queue) => queue.transport === TRANSPORT && queue.claim === claim,
      preflight: ({ transaction }) => assertCurrentPostReceipt(firestore, transaction, state, receipt),
      queueUpdate: {
        status: "success",
        completedAt: FieldValue.serverTimestamp(),
        error: null,
        claim: null,
        nextAttemptAt: null,
        publicReceipt: receipt,
        purgeReceipt,
      },
    });
    return;
  } catch (error) {
    // The record keeps the reason, and the next attempt keeps the exact operation.
    reason = postProofError(error, observed);
    waitEnded = proofWaitEnded(error);
  }
  await firestore.runTransaction(async (transaction) => {
    const queue = (await transaction.get(queueRef)).data();
    if (queue?.claim !== claim || queue.status === "success") return;
    const leased = await readReleaseLeased(firestore, transaction);
    transaction.update(queueRef, publicationFailure(queue, "post", now(), leased, reason, waitEnded));
  });
}

async function existingNoBuildPostPublication({
  firestore,
  changes,
  retry = false,
  actor,
  baseVersion,
  buildDeps = {},
  authorizeInTransactionFn = null,
}) {
  const result = await firestore.runTransaction(async (transaction) => {
    const postChanges = changes.filter((change) => change.collection === "cmsPosts");
    if (!postChanges.length) return null;
    const states = await Promise.all(
      postChanges.map((change) => readNoBuildPostOwner({ firestore, transaction, postId: change.id })),
    );
    const state = states.find((owner) => owner.state?.operationId && owner.state.mode !== "static")?.state;
    if (!state) return null;
    if (authorizeInTransactionFn) {
      await authorizeInTransactionFn({ firestore, transaction });
    }
    if (
      changes.length !== 1 ||
      changes[0].sourceVersion !== state.sourceVersion ||
      (changes[0].operation === "withdraw") === state.visible
    ) {
      throw operatorRefusal(
        Object.assign(new Error("This Post requires its existing instant publication operation."), { status: 409 }),
      );
    }
    const ref = firestore.doc(`cmsPublishQueue/${state.operationId}`);
    const queue = (await transaction.get(ref)).data();
    if (queue?.transport !== TRANSPORT)
      throw operatorRefusal(Object.assign(new Error("Instant publication ownership is unavailable."), { status: 409 }));
    if (retry && !state.visible && queue.homeFullBuild) {
      if (!/^[A-Za-z0-9]{20}$/.test(queue.homeFullBuild.queueId))
        throw operatorRefusal(Object.assign(new Error("Home publication ownership is unavailable."), { status: 409 }));
      const fullBuild = (await transaction.get(firestore.doc(`cmsPublishQueue/${queue.homeFullBuild.queueId}`))).data();
      if (fullBuild?.status !== "success") return { homeWithdrawalOperationId: state.operationId };
    }
    const writeOutputs =
      retry && !state.visible
        ? await require("./no-build-post-withdrawal").prepareWithdrawalOutputRetry({
            firestore,
            transaction,
            postId: state.postId,
            sourceVersion: state.sourceVersion,
            actor,
            baseVersion,
          })
        : null;
    const writeHome = retry
      ? await require("./no-build-home-confirmation").prepareNoBuildHomePostRefreshRetry({
          firestore,
          transaction,
          postId: state.postId,
          sourceOperationId: state.operationId,
          sourceVersion: state.sourceVersion,
        })
      : null;
    if (retry && publicationRetry(queue, "post"))
      transaction.update(ref, { status: "pending", attempts: 0, claim: null, nextAttemptAt: 0, error: null });
    if (writeOutputs) writeOutputs();
    if (writeHome) writeHome();
    return {
      success: true,
      queueId: state.operationId,
      dispatched: false,
      status: "pending",
      transport: TRANSPORT,
      existingBuild: true,
      message: "This publication retains its instant publication operation.",
      ...(queue.status === "success" && queue.publicReceipt
        ? {
            publicReceipt: {
              collection: "cmsPosts",
              id: state.postId,
              sourceVersion: state.sourceVersion,
              status: "confirmed",
              label: "Post",
            },
          }
        : {}),
    };
  });
  if (result?.homeWithdrawalOperationId)
    return require("./transitional-post-withdrawal").retryPostWithdrawalBuild(
      {
        firestore,
        changes,
        actor,
        baseVersion,
        operationId: result.homeWithdrawalOperationId,
        authorizeInTransactionFn,
      },
      buildDeps,
    );
  return result;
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
  throw Object.assign(new Error(`${message}: ${mismatch}`), details);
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

// Each route is one slow read. This many run together, which is what the
// public Worker and its Function are asked to answer at once.
const ROUTE_READS_TOGETHER = 8;

// Ends on the first failure: the other waits stop, because a wait for a route
// has no limit of its own.
async function readTogether(items, read) {
  const stop = new AbortController();
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const item = items[next++];
      stop.signal.throwIfAborted();
      await read(item, stop.signal);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(ROUTE_READS_TOGETHER, items.length) }, lane));
  } catch (error) {
    stop.abort(error);
    throw error;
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
          { postNotShown: postNotShown(judged.expected, response) },
        );
        if (judged.expected === 200) await verifyPublicHtml(response);
        else await response.body?.cancel();
      },
    );
  }
}

async function verifyStaticPostOutputs({
  staticProof,
  candidate,
  fetchPublic,
  target,
  headers,
  previousRendererSha,
  stopped,
  rollout = CANDIDATE_ROLLOUT,
}) {
  const proof = require("./no-build-post-static-return").projectStaticProof(staticProof);
  const paths = [
    "/_publication.json",
    "/_content-status.json",
    "/posts/",
    "/feeds/news.xml",
    "/api/v1/content.json",
    "/pagefind/pagefind.js",
    "/search/meaning-index.json",
    proof.files.find((file) => /^\/sitemap(?:-index)?\.xml$/.test(file.path))?.path,
    proof.files.find((file) => file.path.startsWith("/authors/"))?.path ?? "/authors/",
  ];
  for (const path of paths) {
    const file = proof.files.find((file) => file.path === path);
    await judgeCandidateAnswer(
      {
        url: `${target.origin}${path}?cms-code=${candidate.workerVersionId}`,
        fetchPublic,
        headers,
        candidate,
        previousRendererSha,
        stopped,
        rollout,
      },
      async (response) => {
        const header = (name) => response.headers.get(name);
        await refuseFirstMismatch(
          response,
          `The static Post candidate did not prove its complete public outputs (${path})`,
          [
            ["status", file ? 200 : 404, response.status],
            ["cache-control", "a no-store directive", header("cache-control"), forbidsStorage(header("cache-control"))],
            ["x-njpbs-content-source", "cms-static-return", header("x-njpbs-content-source")],
            ["x-njpbs-renderer-sha", candidate.commitSha, header("x-njpbs-renderer-sha")],
            ["x-njpbs-source-version", String(proof.sourceVersion), header("x-njpbs-source-version")],
          ],
        );
        if (file) {
          if ((await verifyPublicHtml(response, file.bytes)) !== file.digest)
            throw new Error("The static Post candidate bytes changed");
        } else await response.body?.cancel();
      },
    );
  }
}

// During the switch the pointer's active commit is the version being replaced.
async function readReplacedRendererSha(firestore) {
  return (await firestore.doc("system/publicDeployment").get()).data()?.activeCommitSha;
}

/**
 * Reads the chosen Posts and every withdrawn Post on the public site after the switch. Traffic is already on the
 * candidate, so a Post that is not shown does not fail the proof of the release: it is
 * returned, and the caller names it. `knownFailures` gives, by Post, the publication that the release
 * before this one did not show either; a newer publication of that Post is read. `posts` names the Posts to read; without it they are chosen here.
 */
async function verifyNoBuildPostPublicRoute({
  firestore,
  candidate,
  fetchPublic = fetch,
  target,
  headers = {},
  rollout = CANDIDATE_ROLLOUT,
  knownFailures = new Map(),
  posts,
}) {
  const failedPosts = [];
  if (!candidate.noBuildPost) return failedPosts;
  target = assertReadbackTarget(firestore, target ?? deploymentPublicationTarget(firestore));
  const readHeaders = publicReadbackHeaders(target, headers);
  const allOwners = (await listNoBuildPostOwners({ firestore })).filter((owner) => owner.state.operationId);
  if (!allOwners.length) return failedPosts;
  const isStatic = ({ state }) => state.mode === "static" || candidate.noBuildStatic?.postId === state.postId;
  const { reasons, summary } = posts ? { reasons: posts } : await selectReleasePosts({ firestore, owners: allOwners });
  const owners = allOwners.filter(
    (owner) =>
      isStatic(owner) ||
      !owner.state.visible ||
      (reasons.has(owner.state.postId) && knownFailures.get(owner.state.postId) !== owner.state.operationId),
  );
  rollout.report({ event: "public_posts_selected", reads: owners.length, ...summary });
  const previousRendererSha = await readReplacedRendererSha(firestore);
  const admission = await readNoBuildFamilyAdmission({ firestore });
  const options = {
    candidate,
    admission,
    fetchPublic,
    target,
    previousRendererSha,
    rollout,
    headers: { ...Object.fromEntries(readHeaders), "cache-control": "no-cache" },
  };
  const verifyOwner = async (state, stopped) => {
    const staticProof =
      candidate.noBuildStatic?.postId === state.postId
        ? candidate.noBuildStatic
        : state.mode === "static"
          ? state.staticProof
          : null;
    let contentRedirectUrl = state.contentRedirectUrl;
    const readMetadata = async () =>
      (await firestore.doc(`cmsPosts/${state.postId}`).get()).data()?.published?.metadata ?? {};
    if (staticProof) {
      const link = staticProof.visible
        ? contentLink(await readMetadata(), postRoutePath(staticProof.slug, false))
        : null;
      contentRedirectUrl = link?.external ? link.href : undefined;
    }
    const currentSpotlight = async () => spotlightRouteFor(candidate.noBuildPost, await readMetadata());
    await verifyOwnedPostRoutes({
      ...options,
      stopped,
      state,
      staticProof,
      contentRedirectUrl,
      spotlight: (staticProof?.visible ?? state.visible) && (await currentSpotlight()),
      currentSpotlight,
      currentState: async () =>
        (await readNoBuildPostOwner({ firestore, transaction: undefined, postId: state.postId })).state,
    });
    if (staticProof) await verifyStaticPostOutputs({ ...options, stopped, staticProof });
  };
  const verifyCurrentOwner = async (state, stopped) => {
    try {
      await verifyOwner(state, stopped);
    } catch (error) {
      // Staff keep publishing during the lease, so a mismatch may be a newer
      // publication of this Post. Judge its current owner once more.
      if (stopped.aborted) throw error;
      const current = (await readNoBuildPostOwner({ firestore, transaction: undefined, postId: state.postId })).state;
      if (
        !current?.operationId ||
        (current.operationId === state.operationId && current.sourceVersion === state.sourceVersion)
      )
        throw error;
      await verifyOwner(current, stopped);
    }
  };
  await readTogether(owners, async (owner, stopped) => {
    try {
      await verifyCurrentOwner(owner.state, stopped);
    } catch (error) {
      // The other checks of the answer passed before its bytes were read. So readers get this publication from
      // this release, no cache keeps it, and an open record would only stop the release that corrects it.
      if (!(error.postNotShown || error.bytesChanged) || isStatic(owner)) throw error;
      failedPosts.push({ postId: owner.state.postId, slug: owner.state.slug, reason: error.message });
    }
  });
  if (JSON.stringify(await readNoBuildFamilyAdmission({ firestore })) !== JSON.stringify(admission)) {
    throw new Error("Public admission changed during code verification");
  }
  return failedPosts;
}
module.exports = {
  purgePublicHome,
  recoverNoBuildPostDetail,
  existingNoBuildPostPublication,
  verifyNoBuildPostPublicRoute,
  verifyOwnedPostRoutes,
  assertCurrentPostReceipt,
  assertReadbackTarget,
  publicReadbackHeaders,
  readPublicPostAfterRefresh,
  readPublicPostReceipt,
  postProofError,
  withinDeadline,
  withinWakeDeadline,
  wakeReadTimeout,
  endedByWake,
  untilProved,
  proofWaitEnded,
  verifyPublicHtml,
  CANDIDATE_ROLLOUT,
  PUBLIC_READ_TIMEOUT,
};

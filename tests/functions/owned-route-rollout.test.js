import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { verifyOwnedPostRoutes } = require("../../functions/lib/no-build-post-recovery.js");
const { publicationTarget } = require("../../functions/lib/publication-target.js");

const previous = "a".repeat(40), candidateSha = "b".repeat(40);
const state = { slug: "owned-story", ownedSlugs: ["owned-story"], visible: true, operationId: "op-1", sourceVersion: 2 };
const candidate = { commitSha: candidateSha, workerVersionId: "version-2", noBuildPost: { enabled: true } };
const admission = { valid: true, admissionRevision: 1 };
const html = "<!doctype html><html><body>Owned</body></html>";

function answer(renderer, status = 200, extra = {}) {
  return new Response(status === 200 ? html : "Post unavailable", { status, headers: {
    "cache-control": "no-store", "x-njpbs-content-source": "cms-no-build", "x-njpbs-publication-operation": "op-1",
    "x-njpbs-source-version": "2", "x-njpbs-admission-revision": "1",
    ...(renderer ? { "x-njpbs-renderer-sha": renderer } : {}),
    ...(status === 200 ? { "x-njpbs-html-sha256": createHash("sha256").update(html).digest("hex") } : {}),
    ...extra,
  } });
}

// The candidate's fail-closed answer while its Post authority read fails
// (workers/src/transitional-post-read-worker.ts:378), as the 4fd60c9 release
// reconcile saw for visible Posts.
function withdrawalAnswer() {
  return new Response(null, { status: 410, headers: {
    "cache-control": "no-store", "x-njpbs-content-source": "durable-post-withdrawal",
    "x-njpbs-gone-branch": "post-tombstone-authority", "x-njpbs-publication-operation": "op-0",
    "x-njpbs-source-version": "1", "x-njpbs-withdrawal-revision": "1", "x-njpbs-durable-withdrawal-operation": "op-0",
    "x-robots-tag": "noindex, nofollow",
  } });
}

function verify(answers, noticeMs = 60_000, { routeState = state, answersFor = () => answers } = {}) {
  let clock = 0, reads = 0;
  const notices = [], paths = [], served = new Map();
  const fetchPublic = async url => {
    reads++;
    const path = new URL(url).pathname, list = answersFor(path), index = served.get(path) ?? 0;
    paths.push(path);
    served.set(path, index + 1);
    return list[Math.min(index, list.length - 1)]();
  };
  const rollout = { noticeMs, settleMs: 60_000, now: () => clock, report: notice => notices.push(notice), wait: async () => { clock += 1_000; } };
  const run = verifyOwnedPostRoutes({ state: routeState, candidate, admission, fetchPublic, target: publicationTarget("production"),
    headers: {}, previousRendererSha: previous, rollout });
  return { run, reads: () => reads, clock: () => clock, notices, paths };
}

it("reads again while the previous renderer answers, then judges the candidate once", async () => {
  const check = verify([() => answer(previous), () => answer(previous), () => answer(candidateSha)]);
  await expect(check.run).resolves.toBeUndefined();
  expect(check.reads()).toBe(3);
});

it("reads a stale withdrawal answer again once and accepts the fresh answer", async () => {
  const check = verify([withdrawalAnswer, () => answer(candidateSha)]);
  await expect(check.run).resolves.toBeUndefined();
  expect(check.reads()).toBe(2);
  expect(check.clock()).toBe(1_000);
});

it("re-reads only the route that answered wrong, not every owned route", async () => {
  const routeState = { ...state, ownedSlugs: ["owned-story", "older-slug"] };
  const moved = () => answer(candidateSha, 308, { location: "/posts/owned-story/" });
  const check = verify([], 60_000, { routeState,
    answersFor: path => path === "/posts/owned-story/" ? [() => answer(candidateSha)] : [withdrawalAnswer, moved] });
  await expect(check.run).resolves.toBeUndefined();
  expect(check.paths).toEqual(["/posts/owned-story/", "/posts/older-slug/", "/posts/older-slug/"]);
});

it("refuses a candidate failure that stays wrong through the settle window", async () => {
  const check = verify([() => answer(candidateSha, 500)]);
  await expect(check.run).rejects.toThrow("(/posts/owned-story/): status expected 200, found 500");
  expect(check.reads()).toBe(61);
  expect(check.clock()).toBe(60_000);
});

it("refuses with the wrong answer when the window ends while later reads get no answer", async () => {
  const lost = () => { throw new TypeError("fetch failed"); };
  const check = verify([withdrawalAnswer, lost]);
  await expect(check.run).rejects.toThrow("(/posts/owned-story/): status expected 200, found 410");
  expect(check.reads()).toBe(61);
});

it("ends a read still waiting for an answer when the settle window ends", async () => {
  let reads = 0;
  const fetchPublic = async (url, { signal }) => reads++ === 0 ? withdrawalAnswer()
    : new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  const rollout = { noticeMs: 60_000, settleMs: 50, now: Date.now, report: () => {}, wait: () => new Promise(resolve => setTimeout(resolve, 10)) };
  const started = Date.now();
  await expect(verifyOwnedPostRoutes({ state, candidate, admission, fetchPublic, target: publicationTarget("production"),
    headers: {}, previousRendererSha: previous, rollout })).rejects.toThrow("status expected 200, found 410");
  expect(Date.now() - started).toBeLessThan(1_000);
});

it("refuses a withdrawal answer that stays through the settle window and names the wait", async () => {
  const check = verify([withdrawalAnswer], 30_000);
  await expect(check.run).rejects.toThrow("(/posts/owned-story/): status expected 200, found 410");
  expect(check.reads()).toBe(61);
  expect(check.notices[0]).toMatchObject({ waitingFor: expect.stringContaining("The public route answered wrong") });
});

it("names what it waits for each notice interval and goes on until the candidate answers", async () => {
  const check = verify([...Array(12).fill(() => answer(previous)), () => answer(candidateSha)], 5_000);
  await expect(check.run).resolves.toBeUndefined();
  expect(check.reads()).toBe(13);
  expect(check.notices.map(notice => notice.waitedMs)).toEqual([5_000, 10_000]);
  expect(check.notices[0]).toMatchObject({ path: "/posts/owned-story/", waitingFor: expect.stringContaining("still answers from the previous renderer") });
});

it("reads again after a lost answer and keeps its error", async () => {
  const lost = () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }); };
  const check = verify([lost, lost, () => answer(candidateSha)], 1_000);
  await expect(check.run).resolves.toBeUndefined();
  expect(check.reads()).toBe(3);
  expect(check.notices[0].waitingFor).toBe("The public route did not answer: fetch failed (ECONNRESET)");
});

it("accepts the dev staff gateway's private, no-store answer", async () => {
  const check = verify([() => answer(candidateSha, 200, { "cache-control": "private, no-store" })]);
  await expect(check.run).resolves.toBeUndefined();
});

it("refuses a cacheable answer and names the field", async () => {
  const check = verify([() => answer(candidateSha, 200, { "cache-control": "public, max-age=60" })]);
  await expect(check.run).rejects.toThrow("cache-control expected a no-store directive, found public, max-age=60");
});

it("names the first differing field with its expected and found values", async () => {
  const check = verify([() => answer(candidateSha, 200, { "x-njpbs-publication-operation": "op-2" })]);
  await expect(check.run).rejects.toThrow("x-njpbs-publication-operation expected op-1, found op-2");
});

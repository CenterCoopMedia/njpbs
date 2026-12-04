import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import purgeModule from "../../functions/lib/post-route-purge.js";
import reconcileModule from "../../functions/publish-reconcile.js";
import "../../functions/lib/firebase.js";
const db = isolatedFirestore("post-route-purge.test.js");

const { routePurgeSecretNames, createCloudflareRoutePurger, routeTags, attemptPostRoutePurge, retryPostRoutePurges, prepareRoutePurgeInTransaction } = purgeModule;
const { createPublishQueueReconcileRunner } = reconcileModule;
const config = { enabled: true, environment: "dev", projectId: db.projectId, zoneId: "1".repeat(32) };
const token = randomBytes(32).toString("hex");
const START = Date.parse("2026-10-07T13:00:00Z");
const changes = [{ collection: "cmsPosts", id: "purge-post", sourceVersion: 7 }];
const log = () => ({ warn: vi.fn(), info: vi.fn() });
function adapter(fetchImpl, settings = config) { return createCloudflareRoutePurger({ config: settings, getToken: () => token, fetchImpl }); }
async function seed(overrides = {}) {
  await db.doc("cmsPosts/purge-post").set({ version: 8, status: "draft", publiclyVisible: true,
    publishBuildPending: true, publishBuildQueueId: null, title: "Private later draft",
    published: { sourceVersion: 7, metadata: { type: "post", slug: "new-post", previousSlugs: ["old-post", "new-post"] } }, ...overrides });
}
const success = () => new Response(JSON.stringify({ success: true, errors: [], messages: [], result: { id: "fixture-purge" } }),
  { headers: { "Content-Type": "application/json" } });
// A queue row accepted before the serializer producer was retired keeps its
// prepared purge state; the reconcile runner still drains it.
async function retainedQueue() {
  await seed();
  let state;
  await db.runTransaction(async transaction => {
    state = await prepareRoutePurgeInTransaction({ firestore: db, transaction, config, changes, now: START });
  });
  const ref = db.doc("cmsPublishQueue/purge-queue");
  await ref.set({ status: "pending", error: null, transport: "serializer", changes, routePurge: state });
  return ref;
}

beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") || process.env.GCLOUD_PROJECT !== "demo-njpbs") {
    throw new Error("This suite requires the local demo Firestore emulator");
  }
});
beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: "DELETE" }, db);
});

describe("dev route tag purge", () => {
  it("refuses production tags before any provider request", async () => {
    const fetchImpl = vi.fn();
    await expect(adapter(fetchImpl).purge(["njpbs-post-background"]))
      .rejects.toMatchObject({ code: "purge_invalid_tags", retryable: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("builds distinct canonical/retired route tags and rejects invalid slugs", () => {
    expect(routeTags(["old-post", "new-post", "old-post"])).toEqual(["njpbs-dev-post-old-post", "njpbs-dev-post-new-post"]);
    expect(() => routeTags(["/posts/private/"])).toThrow();
  });
  it("uses the cache-tag API schema, chunks tags and keeps the token only in the request", async () => {
    const fetchImpl = vi.fn(async (url, request) => {
      expect(url).toBe(`https://api.cloudflare.com/client/v4/zones/${config.zoneId}/purge_cache`);
      expect(request.method).toBe("POST");
      expect(request.headers.Authorization).toBe(`Bearer ${token}`);
      expect(request.redirect).toBe("error");
      expect(request.body).not.toContain(token);
      expect(Object.keys(JSON.parse(request.body))).toEqual(["tags"]);
      return success();
    });
    const tags = Array.from({ length: 31 }, (_, index) => `njpbs-dev-post-route-${index}`);
    await adapter(fetchImpl).purge(tags);
    expect(fetchImpl.mock.calls.map(call => JSON.parse(call[1].body).tags)).toEqual([tags.slice(0, 30), tags.slice(30)]);
  });
  it.each([{ enabled: false }, { environment: "production" }, { projectId: "njpbs-production" }, { zoneId: "" }])(
    "makes no request for disabled or non-dev configuration %j", async override => {
      const fetchImpl = vi.fn();
      await adapter(fetchImpl, { ...config, ...override }).purge(["njpbs-dev-post-new-post"]);
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  it("binds the named token only in the explicitly configured dev deployment", () => {
    const env = { SHADOW_POST_ROUTE_PURGE_ENABLED: "true", SHADOW_POST_ROUTE_PURGE_ZONE_ID: config.zoneId,
      SHADOW_POST_ROUTE_PURGE_PROJECT_ID: "example-dev", GCLOUD_PROJECT: "example-dev" };
    expect(routePurgeSecretNames(env)).toEqual(["SHADOW_POST_ROUTE_PURGE_TOKEN"]);
    expect(routePurgeSecretNames({ ...env, GCLOUD_PROJECT: "njpbs-production" })).toEqual([]);
    expect(routePurgeSecretNames({ ...env, SHADOW_POST_ROUTE_PURGE_ENABLED: "false" })).toEqual([]);
  });
  it.each([true, false, "wrong-project"])("binds the token to every publish/withdrawal/recovery Function only when admitted: %s", mode => {
    // A fresh local process reads real trigger metadata. No token value exists,
    // no handler runs, and no remote client is called.
    const script = `const owners = [require('./functions/save').cmsSaveContent, require('./functions/publish').cmsPublish,
      require('./functions/scheduled-publish').onScheduledPublish,
      require('./functions/lifecycle-transition').cmsTransitionContent,
      require('./functions/bulk-archive').cmsBulkArchiveContent,
      require('./functions/publish-reconcile').onPublishQueueReconcile];
      console.log(JSON.stringify(owners.map(fn => fn.__endpoint.secretEnvironmentVariables
        .some(secret => secret.key === 'SHADOW_POST_ROUTE_PURGE_TOKEN'))));`;
    const env = { ...process.env, GCLOUD_PROJECT: config.projectId,
      SHADOW_POST_ROUTE_PURGE_ENABLED: mode === false ? "false" : "true",
      SHADOW_POST_ROUTE_PURGE_ENVIRONMENT: "dev", SHADOW_POST_ROUTE_PURGE_ZONE_ID: config.zoneId,
      SHADOW_POST_ROUTE_PURGE_PROJECT_ID: mode === "wrong-project" ? "another-dev" : config.projectId };
    delete env.SHADOW_POST_ROUTE_PURGE_TOKEN;
    const result = spawnSync(process.execPath, ["-e", script], { env, encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(Array(6).fill(mode === true));
  });
  it.each([408, 429, 500])("classifies transient HTTP %i for retry", async status => {
    await expect(adapter(async () => new Response(null, { status })).purge(["njpbs-dev-post-new-post"]))
      .rejects.toMatchObject({ code: `purge_http_${status}`, retryable: true });
  });
  it("records missing configuration and provider refusal using fixed codes", async () => {
    const missing = createCloudflareRoutePurger({ config, getToken: () => undefined, fetchImpl: vi.fn() });
    await expect(missing.purge(["njpbs-dev-post-new-post"])).rejects.toMatchObject({ code: "purge_not_configured", retryable: false });
    const unavailable = createCloudflareRoutePurger({ config, getToken() { throw new Error(token); }, fetchImpl: vi.fn() });
    await expect(unavailable.purge(["njpbs-dev-post-new-post"])).rejects.toMatchObject({ code: "purge_not_configured", retryable: false });
    await expect(adapter(async () => new Response(JSON.stringify({ success: false, errors: [{ message: token }] })))
      .purge(["njpbs-dev-post-new-post"])).rejects.toMatchObject({ code: "purge_refused", retryable: false });
  });
  it("completes stale-row reconciliation and its health ping before isolating a failed purge query", async () => {
    const events = [];
    const logger = log();
    const firestore = { projectId: config.projectId, collection() { events.push("purge"); throw new Error(token); } };
    const run = createPublishQueueReconcileRunner({ firestore, log: logger,
      reconcileStaleFn: async () => { events.push("reconcile"); return 3; },
      getHealthchecksUrl: () => "https://example.test/health", fetchImpl: async () => { events.push("health"); return { ok: true }; },
      routePurge: { config } });
    expect(await run()).toEqual({ reconciledCount: 3 });
    expect(events).toEqual(["reconcile", "health", "purge"]);
    expect(logger.warn).toHaveBeenCalledWith("Post route purge retry unavailable", { code: "purge_retry_unavailable" });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(token);
  });
  it("bounds background purge work and leaves an aborted attempt durable for recovery", async () => {
    await seed();
    let state;
    await db.runTransaction(async transaction => {
      state = await prepareRoutePurgeInTransaction({ firestore: db, transaction, config, changes, now: START });
    });
    await db.doc("cmsPublishQueue/purge-queue").set({ status: "success", routePurge: state });
    const events = [];
    const stop = new AbortController();
    const fetchImpl = vi.fn(async (_url, request) => {
      events.push("purge");
      await new Promise((_, reject) => {
        if (request.signal.aborted) reject(new Error(token));
        else request.signal.addEventListener("abort", () => reject(new Error(token)), { once: true });
        stop.abort();
      });
    });
    const logger = log();
    const run = createPublishQueueReconcileRunner({ firestore: db, now: () => START, log: logger,
      reconcileStaleFn: async () => { events.push("reconcile"); return 0; },
      getHealthchecksUrl: () => "https://example.test/health", fetchImpl: async () => { events.push("health"); return { ok: true }; },
      routePurge: { config, purger: adapter(fetchImpl), signal: stop.signal } });
    expect(await run()).toEqual({ reconciledCount: 0 });
    expect(events).toEqual(["reconcile", "health", "purge"]);
    expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith("Post route purge retry unavailable", { code: "purge_retry_unavailable" });
    // Firestore operations cannot be cancelled. Either their expiring claim or
    // their fixed retry result remains durable; neither changes publication.
    const row = (await db.doc("cmsPublishQueue/purge-queue").get()).data();
    expect(row.status).toBe("success");
    expect(["processing", "retry"]).toContain(row.routePurge.phase);
    expect(row.routePurge.nextAttemptAt).toBe(START + 60_000);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(token);
  });
  it("expires a hung retry query within the total wait budget", async () => {
    const events = [];
    const logger = log();
    const query = { where() { return this; }, orderBy() { return this; }, limit() { return this; },
      get() { events.push("query"); return new Promise(() => {}); } };
    const firestore = { projectId: config.projectId, collection: () => query };
    const run = createPublishQueueReconcileRunner({ firestore, log: logger,
      reconcileStaleFn: async () => { events.push("reconcile"); return 0; },
      getHealthchecksUrl: () => "https://example.test/health", fetchImpl: async () => { events.push("health"); return { ok: true }; },
      routePurge: { config, budgetMs: 20 } });
    expect(await run()).toEqual({ reconciledCount: 0 });
    expect(events).toEqual(["reconcile", "health", "query"]);
    expect(logger.warn).toHaveBeenCalledWith("Post route purge retry unavailable", { code: "purge_retry_unavailable" });
  });
  it("retains queued work while the adapter is disabled and refuses a changed zone", async () => {
    await seed();
    let state;
    await db.runTransaction(async transaction => {
      state = await prepareRoutePurgeInTransaction({ firestore: db, transaction, config, changes, now: START });
    });
    const ref = db.doc("cmsPublishQueue/purge-queue");
    await ref.set({ status: "success", routePurge: state });
    const fetchImpl = vi.fn();
    expect(await attemptPostRoutePurge({ firestore: db, queueId: ref.id, config,
      purger: adapter(fetchImpl, { ...config, enabled: false }), now: () => START })).toBe(false);
    expect((await ref.get()).data().routePurge.phase).toBe("pending");
    expect(await attemptPostRoutePurge({ firestore: db, queueId: ref.id, config: { ...config, zoneId: "2".repeat(32) },
      purger: adapter(fetchImpl), now: () => START })).toBe(false);
    expect((await ref.get()).data()).toMatchObject({ status: "success", routePurge: { phase: "failed", error: "purge_retry_refused" } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("recovers an interrupted claim, fences its late result and stops at the retry cap", async () => {
    await seed();
    let state;
    await db.runTransaction(async transaction => {
      state = await prepareRoutePurgeInTransaction({ firestore: db, transaction, config, changes, now: START });
    });
    const ref = db.doc("cmsPublishQueue/purge-queue");
    await ref.set({ status: "success", routePurge: { ...state, phase: "processing", attempts: 1, claim: "interrupted", nextAttemptAt: START } });
    const purger = adapter(async () => success());
    expect(await retryPostRoutePurges({ firestore: db, config, purger, now: () => START })).toBe(1);
    expect((await ref.get()).data()).toMatchObject({ status: "success", routePurge: { phase: "success", attempts: 2 } });
    let resume;
    await ref.update({ routePurge: state });
    // Use a network barrier to exercise late completion after claim replacement.
    let started;
    const barrier = new Promise(resolve => { started = resolve; });
    const late = attemptPostRoutePurge({ firestore: db, queueId: ref.id, config, now: () => START,
      purger: { async purge() { started(); await new Promise(resolve => { resume = resolve; }); } } });
    await barrier;
    await attemptPostRoutePurge({ firestore: db, queueId: ref.id, config, purger, now: () => START + 60_000 });
    resume();
    await late;
    expect((await ref.get()).data().routePurge.attempts).toBe(2);
    await ref.update({ routePurge: { ...state, phase: "processing", attempts: 6, nextAttemptAt: START, claim: "last-interruption" } });
    expect(await retryPostRoutePurges({ firestore: db, config, purger, now: () => START })).toBe(0);
    expect((await ref.get()).data()).toMatchObject({ status: "success", routePurge: { phase: "failed", error: "purge_retry_refused" } });
  });
});

describe("retained route purge rows", () => {
  it("records a retained row's transient failure and retries it with backoff through the existing background runner", async () => {
    const ref = await retainedQueue();
    let time = START;
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 })).mockImplementation(success);
    const purger = adapter(fetchImpl);
    expect(await attemptPostRoutePurge({ firestore: db, queueId: ref.id, config, purger, now: () => time, log: log() })).toBe(true);
    expect((await ref.get()).data()).toMatchObject({ status: "pending", error: null,
      routePurge: { phase: "retry", attempts: 1, nextAttemptAt: START + 60_000, error: "purge_http_503" } });
    const run = createPublishQueueReconcileRunner({ firestore: db, now: () => time, log: log(),
      getHealthchecksUrl: () => "https://example.test/health", fetchImpl: async () => ({ ok: true }),
      routePurge: { config, purger, now: () => time, log: log() } });
    await run();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    time += 60_000;
    await run();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect((await ref.get()).data()).toMatchObject({ status: "pending", routePurge: { phase: "success", attempts: 2 } });
    await run();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it.each([400, 401, 403])("records a retained row's permanent HTTP %i failure without rollback or token logging", async status => {
    const ref = await retainedQueue();
    const logger = log();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ errors: [{ message: token }] }), { status }));
    expect(await attemptPostRoutePurge({ firestore: db, queueId: ref.id, config, purger: adapter(fetchImpl),
      now: () => START, log: logger })).toBe(true);
    const row = (await ref.get()).data();
    expect(row.status).toBe("pending");
    expect(row.routePurge).toMatchObject({ phase: "failed", attempts: 1, error: `purge_http_${status}`, nextAttemptAt: null });
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(token);
    expect(await retryPostRoutePurges({ firestore: db, config, purger: adapter(fetchImpl), now: () => START + 99_000 })).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

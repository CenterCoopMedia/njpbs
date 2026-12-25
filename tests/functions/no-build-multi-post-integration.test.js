import { deleteApp, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore, Timestamp, Transaction } from "firebase-admin/firestore";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import bulk from "../../functions/bulk-archive.js";
import fallback from "../../functions/lib/transitional-post-withdrawal.js";
import "../../functions/lib/firebase.js";
import save from "../../functions/save.js";
import lifecycle from "../../functions/lifecycle-transition.js";
import publication from "../../functions/lib/no-build-post-publication.js";
import registry from "../../functions/lib/no-build-post-ownership.js";
import recovery from "../../functions/lib/no-build-post-recovery.js";
import deployment from "../../functions/lib/public-deployment.js";
import targets from "../../functions/lib/publication-target.js";
import publicContent from "../../functions/public-content.js";
import publisher from "../../functions/publish.js";
import videoWithdrawal from "../../functions/lib/public-video-withdrawal.js";
import { createNoBuildPostWorker } from "../../workers/src/no-build-post-worker";
import { readPublicContentStatus } from "../../admin/src/lib/public-content-status";
// Staff-facing refusal text, copied from what production shows; never import it.
const POST_REFUSAL = "This Post has no build-free publication path. The full-site build was retired on October 13, 2026. Ask an administrator.";
// The staff-facing refusal, copied from what production shows; never import it.
const RETIRED_BUILD_REFUSAL = "The full-site build was retired on October 13, 2026. This change has no build-free publication path yet. Ask an administrator.";
const db = isolatedFirestore("no-build-multi-post-integration.test.js");

const sha = "a".repeat(40);
const actor = { uid: "editor-fixture", email: "editor@example.test",
  principal: { id: "editor-fixture", grants: [{ role: "editor", sections: ["news"] }] } };
const quiet = { info() {}, warn() {}, error() {} };
const pointer = () => ({ ...deployment.initialPublicDeploymentPointer(), activeGeneration: 1,
  activeDeploymentId: "11111111-1111-4111-8111-111111111111", activeCommitSha: sha,
  lastReservedGeneration: 1, newestEligibleGeneration: 1, newestEligibleBuildBatchId: "baseline", mediaLifecycleReady: true });
const document = (id, slug = `${id}-story`) => ({ id, type: "post", title: `${id} title`, status: "approved", section: "news",
  slug, previousSlugs: [], version: 1, createdBy: actor.uid, tags: [], categories: [], credits: [], blocks: [] });
function response() { return { code: 200, headersSent: false, status(code) { this.code = code; return this; }, set() { return this; },
  json(body) { this.body = body; this.headersSent = true; return this; } }; }
async function invoke(handler, body) {
  const result = response();
  await handler({ method: "POST", body, headers: {}, ip: "127.0.0.1" }, result);
  return result;
}
const handler = () => save.createCmsSaveHandler({ firestore: db, requirePrincipalFn: async () => actor,
  now: () => "2026-10-11T12:00:00.000Z", enablePublishSnapshot: true, log: quiet,
  assertPublishReadyFn: async () => { throw new Error("Full-build dispatch is outside this publication"); } });
async function publish(id, version = 1, changes = {}, owner = handler()) {
  if (Object.keys(changes).length) {
    const edit = await invoke(owner, { collection: "cmsPosts", id, baseVersion: version,
      ...(changes.slug ? { slug: changes.slug } : {}), document: Object.fromEntries(Object.entries(changes).filter(([key]) => key !== "slug")) });
    if (edit.code !== 200) return edit;
    version++;
  }
  return invoke(owner, { collection: "cmsPosts", id, baseVersion: version, publish: true, document: {} });
}
const owner = async postId => (await registry.readNoBuildPostOwner({ firestore: db, postId })).state;
async function decision(path, method = "GET") {
  const result = await invoke(publicContent.createCmsGetPublicPageHandler({ firestore: db, log: quiet }),
    { mode: "no-build-post-v1", path, rendererSha: sha, method });
  if (result.code !== 200) throw new Error("Private Post read was refused");
  return JSON.parse(JSON.stringify(result.body));
}
function worker(target) {
  // Keep the cached copy alive; Node can cancel its sibling when an ignored
  // Response clone is collected during the fresh authority read.
  const cache = new Map();
  return createNoBuildPostWorker({ target, rendererSha: sha, getDecision: decision,
    cache: { async match(request) { return cache.get(request.url)?.clone(); },
      async put(request, response) { cache.set(request.url, response); } },
    render: async content => `<!doctype html><html><body>${content.posts[0].title}</body></html>`,
    fetchAsset: async request => Response.json({ schemaVersion: 1, buildBatchId: "baseline", generation: 1, commitSha: sha,
      ...(new URL(request.url).pathname === "/_content-status.json" ? { collections: ["cmsPages", "cmsPosts"], routes: [
        { path: "/about/", source: "site" }, { path: "/posts/first-story/", source: "cms", sourceVersion: 1 },
      ] } : {}) }),
  });
}
async function snapshot() {
  return { posts: (await db.collection("cmsPosts").get()).docs.map(row => row.data()),
    queues: (await db.collection("cmsPublishQueue").get()).docs.map(row => row.data()),
    history: (await db.collection("cmsVersionHistory").get()).size, audit: (await db.collection("admin_logs").get()).size,
    owners: (await registry.listNoBuildPostOwners({ firestore: db })).map(value => value.state),
    background: (await db.collection("cmsBackgroundOutputs").get()).docs.map(row => row.data()) };
}
beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") || !/^demo-njpbs(?:-[a-z0-9-]+)?$/.test(db.projectId)) {
    throw new Error("Use a local demo Firestore emulator");
  }
});
beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`, { method: "DELETE" }, db);
  await db.doc("system/noBuildPostAdmission").set({ schemaVersion: 2, revision: 1, enabled: true,
    families: { posts: { mode: "all" } }, backgroundBucket: "fixture-bucket" });
  await db.doc("system/publicDeployment").set(pointer());
  await db.doc(registry.CAPABILITY_PATH).set({ schemaVersion: 2, rendererSha: sha, servingEnabled: true, generation: 1 });
  await db.doc("system/publicDeployment/contexts/public").set({ schemaVersion: 1, revision: 1 });
  await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: sha, serializerId: "node-compute-publisher",
    cloud: { phase: "ready", commitSha: sha, serializerId: "cloudflare-publisher" } });
  await db.doc("sections/news").set({ label: "News" });
  for (const id of ["first", "second"]) await db.doc(`cmsPosts/${id}`).set(document(id));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("multi-Post admission and retained ownership", () => {
  it("reads only the changed Posts for the next catalog, and answers as a full read does", async () => {
    let fullReads = 0, clients = 0;
    const read = Transaction.prototype.get;
    vi.spyOn(Transaction.prototype, "get").mockImplementation(function (ref, ...args) {
      if (ref.path === registry.OWNER_COLLECTION) fullReads++;
      return read.call(this, ref, ...args);
    });
    const catalog = (firestore = db) => publication.readNoBuildPostDecision({ firestore, path: "/_publication.json", rendererSha: sha, log: quiet });
    const expectCatalog = async (full, expected = {}) => {
      fullReads = 0;
      const answer = await catalog();
      expect(fullReads).toBe(full ? 1 : 0);
      // A new client keeps no catalog, so it reads every Post.
      const app = initializeApp({ projectId: db.projectId }, `full-read-${++clients}`);
      expect(answer).toEqual(await catalog(getFirestore(app)));
      expect(fullReads).toBe(full ? 2 : 1);
      await deleteApp(app);
      expect(Object.fromEntries((answer.catalog.posts).map(post => [post.postId, post.visible]))).toMatchObject(expected);
    };
    const transition = lifecycle.createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet });
    const unpublish = async (id, baseVersion) =>
      expect((await invoke(transition, { collection: "cmsPosts", id, baseVersion, action: "unpublish" })).code).toBe(200);
    for (const id of ["third", "fourth"]) await db.doc(`cmsPosts/${id}`).set(document(id));
    expect((await publish("first")).code).toBe(200);
    expect((await publish("second")).code).toBe(200);
    await expectCatalog(true);
    await expectCatalog(false);
    // A publication, a new address, a withdrawal, and two changes between two reads.
    expect((await publish("third")).code).toBe(200);
    await expectCatalog(false, { third: true });
    expect((await publish("second", 2, { slug: "renamed-second" })).code).toBe(200);
    await expectCatalog(false, { second: true });
    await unpublish("first", 2);
    await expectCatalog(false, { first: false });
    expect((await publish("fourth")).code).toBe(200);
    await unpublish("third", 2);
    await expectCatalog(false, { third: false, fourth: true });
    // One Post changed twice, or something else changed: the numbers have a gap.
    await unpublish("fourth", 2);
    expect((await publish("fourth", 3)).code).toBe(200);
    await expectCatalog(true, { fourth: true });
    await db.doc("system/publicDeployment/contexts/public").update({ revision: FieldValue.increment(1) });
    await expectCatalog(true);
    // An operator control, Home, and a damaged record behind a new publication.
    await db.doc("system/noBuildPostAdmission").update({ revision: 2 });
    await expectCatalog(true);
    await db.doc("cmsPages/home").set({ status: "published", publiclyVisible: true, published: { metadata: {}, blocks: [] } });
    await expectCatalog(true);
    expect((await publish("fourth", 4, { title: "New title" })).code).toBe(200);
    await db.doc("cmsPosts/fourth").update({ "published.sourceVersion": 99 });
    await expectCatalog(true);
    expect((await catalog()).kind).toBe("partial-receipts");
  });
  it("publishes a Post without a read of the other owners, and still refuses beside a retained static Post", async () => {
    const siteCheck = vi.fn(async () => {});
    const owned = save.createCmsSaveHandler({ firestore: db, requirePrincipalFn: async () => actor, now: () => "2026-10-11T12:00:00.000Z",
      enablePublishSnapshot: true, log: quiet, assertPublishedMediaSafeFn: siteCheck });
    expect((await publish("first", 1, {}, owned)).code).toBe(200);
    expect(siteCheck).not.toHaveBeenCalled();
    // The file of the accepted Post is still checked.
    await db.doc("cmsPosts/second").update({ heroImage: "missing-image", heroImageAlt: "Alt text" });
    expect((await publish("second", 1, {}, owned)).code).toBe(409);
    expect((await db.doc("cmsPosts/second").get()).data().published).toBeUndefined();
    const { state } = await registry.readNoBuildPostOwner({ firestore: db, postId: "first" });
    await db.doc("cmsPosts/second").update({ heroImage: FieldValue.delete(), heroImageAlt: FieldValue.delete() });
    await db.doc(`${registry.OWNER_COLLECTION}/first`).set({ ...state, mode: "static", staticProof: { schemaVersion: 1,
      postId: "first", operationId: state.operationId, sourceVersion: 2, visible: true, slug: "first-story",
      ownedSlugs: ["first-story"], snapshotDigest: "d".repeat(64), contextDigest: "e".repeat(64),
      files: ["/posts/first-story/", "/posts/", "/feeds/news.xml", "/api/v1/content.json", "/pagefind/pagefind.js", "/search/meaning-index.json",
        "/_publication.json", "/_content-status.json", "/sitemap.xml"].map(path => ({ path, bytes: 1, digest: "f".repeat(64) })) } });
    const blocked = await publish("second", 1, {}, owned);
    expect(blocked.code, JSON.stringify(blocked.body)).toBe(409);
    expect(blocked.body.error).toMatch(/retained static Post/);
  });
  it.each(["unpublish", "archive"])("retains every cloud Post tombstone without a new safety queue on %s", async action => {
    expect((await publish("first")).code).toBe(200);
    expect((await publish("second")).code).toBe(200);
    expect((await publish("first", 2, { slug: "renamed-first" })).code).toBe(200);
    expect((await decision("/posts/first-story/")).kind).toBe("alias");
    const secondBefore = await owner("second");
    const homeBefore = (await db.doc("cmsPages/home").get()).data();
    const lifecycleActor = action === "archive" ? { ...actor, principal: { id: actor.uid, grants: [{ role: "admin" }] } } : actor;
    const transition = lifecycle.createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => lifecycleActor, log: quiet });
    const firstRemoval = await invoke(transition, { collection: "cmsPosts", id: "first", baseVersion: 4, action });
    expect(firstRemoval.code, JSON.stringify(firstRemoval.body)).toBe(200);
    expect(await owner("second")).toEqual(secondBefore);
    const secondRemoval = await invoke(transition, { collection: "cmsPosts", id: "second", baseVersion: 2, action });
    expect(secondRemoval.code, JSON.stringify(secondRemoval.body)).toBe(200);
    for (const [id, result] of [["first", firstRemoval], ["second", secondRemoval]]) {
      const currentOwner = await owner(id);
      const fullQueueId = result.body.publication.homeFullBuildQueueId;
      expect(fullQueueId).toBeNull();
      const queue = (await db.doc(`cmsPublishQueue/${currentOwner.operationId}`).get()).data();
      expect(queue.homeFullBuild).toBeUndefined();
      expect(queue).toMatchObject({ status: "pending", transport: "post-no-build-v1",
        changes: [{ collection: "cmsPosts", id, sourceVersion: currentOwner.sourceVersion, operation: "withdraw" }] });
      expect((await db.doc(`cmsPosts/${id}`).get()).data()).toMatchObject({ publiclyVisible: false,
        publishBuildPending: true, publishBuildQueueId: currentOwner.operationId });
      expect((await db.doc(`cmsPublishQueue/${currentOwner.operationId}/backgroundOutputs/listings`).get()).exists).toBe(true);
      await fallback.warnFirstHomeFailure({ firestore: db, operationId: currentOwner.operationId, preparationFailed: true });
      expect((await db.doc(`cmsPublishQueue/${currentOwner.operationId}`).get()).data().homeFallback).toBeUndefined();
    }
    for (const slug of ["first-story", "renamed-first", "second-story"]) {
      expect((await decision(`/posts/${slug}/`)).kind).toBe("gone");
      expect((await worker().fetch(new Request(`https://njpbs.org/posts/${slug}/`))).status).toBe(410);
    }
    expect((await db.collection("cmsPublishQueue").where("transport", "==", "serializer").get()).size).toBe(0);
    expect((await db.doc("cmsPages/home").get()).data()).toEqual(homeBefore);
  });
  it("keeps each cloud Post bulk archive on its own build-free operation", async () => {
    expect((await publish("first")).code).toBe(200);
    expect((await publish("second")).code).toBe(200);
    const adminActor = { uid: "archive-admin", principal: { id: "archive-admin", grants: [{ role: "admin" }] } };
    await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
    await db.doc("users/archive-admin").set({ active: true, accessTier: "admin" });
    const result = await invoke(bulk.createCmsBulkArchiveHandler({ firestore: db, requireAdminFn: async () => adminActor, log: quiet }),
      { items: [{ id: "first", baseVersion: 2 }, { id: "second", baseVersion: 2 }] });
    expect(result.code, JSON.stringify(result.body)).toBe(200);
    expect((await db.collection("cmsPublishQueue").where("transport", "==", "serializer").get()).empty).toBe(true);
    expect(result.body.outcomes.map(row => row.publication.homeFullBuildQueueId)).toEqual([null, null]);
    for (const row of result.body.outcomes) {
      expect((await db.doc(`cmsPosts/${row.id}`).get()).data().publishBuildQueueId).toBe(row.publication.queueId);
    }
    expect((await owner("first")).visible).toBe(false);
    expect((await owner("second")).visible).toBe(false);
  });
  it.each([{ mode: "all" }, { mode: "ids", ids: ["first"] }])("refuses an unowned Post while admission is paused: %j", async selector => {
    await db.doc("system/noBuildPostAdmission").update({ enabled: false, families: { posts: selector } });
    const serving = save.createCmsSaveHandler({ firestore: db, requirePrincipalFn: async () => actor,
      now: () => "2026-10-11T12:00:00.000Z", enablePublishSnapshot: true, log: quiet,
      assertPublishReadyFn: fields => publisher.assertPublishReady(fields, { firestore: db,
        getTransport: () => "serializer", log: quiet }) });
    const before = await snapshot();
    const result = await publish("first", 1, {}, serving);
    expect(result.code, JSON.stringify(result.body)).toBe(409);
    expect(result.body.error).toBe(POST_REFUSAL);
    expect(await snapshot()).toEqual(before);
    expect(await owner("first")).toBeNull();
  });
  it("lets an ordinary Editor publish two Posts and supersedes only the addressed predecessor", async () => {
    expect((await publish("first")).code).toBe(200);
    expect((await publish("second")).code).toBe(200);
    const first = await owner("first");
    const second = await owner("second");
    expect(first.operationId).not.toBe(second.operationId);
    expect(first.runtime).toEqual({ owner: "cloudflare", release: sha });
    expect(second.runtime).toEqual(first.runtime);
    expect((await publish("first", 2, { title: "First revision" })).code).toBe(200);
    expect((await db.doc(`cmsPublishQueue/${first.operationId}`).get()).data().status).toBe("cancelled");
    expect((await db.doc(`cmsPublishQueue/${second.operationId}`).get()).data().status).toBe("pending");
    expect((await owner("second"))).toEqual(second);
    expect((await db.collection("cmsVersionHistory").get()).size).toBe(4);
    expect((await db.collection("cmsPublishQueue").get()).docs.every(row => row.data().transport === "post-no-build-v1")).toBe(true);
  });
  it("admits a server-minted Post ID without a full-build readiness probe", async () => {
    const saved = await invoke(handler(), { collection: "cmsPosts", section: "news",
      document: { type: "post", title: "A new Post", slug: "a-new-post", credits: [], blocks: [], tags: [], categories: [] } });
    expect(saved.code, JSON.stringify(saved.body)).toBe(200);
    const result = await publish(saved.body.document.id, saved.body.document.version);
    expect(result.code, JSON.stringify(result.body)).toBe(200);
    expect(result.body.publication.transport).toBe("post-no-build-v1");
    expect((await owner(result.body.document.id)).operationId).toBe(result.body.publication.queueId);
  });
  it.each(["missing", "starting", "wrong release", "wrong serializer"])("refuses %s cloud identity without partial acceptance", async mode => {
    const ref = db.doc("system/cmsPublicationRuntime");
    if (mode === "missing") await ref.update({ cloud: null });
    else await ref.update({ cloud: { phase: mode === "starting" ? "starting" : "ready",
      commitSha: mode === "wrong release" ? "b".repeat(40) : sha,
      serializerId: mode === "wrong serializer" ? "cloudflare-dev-publisher" : "cloudflare-publisher" } });
    const before = await snapshot();
    expect((await publish("first")).code).not.toBe(200);
    expect(await snapshot()).toEqual(before);
  });
  it("reads changed admission in a running handler, keeps excluded routes protected and permits withdrawal", async () => {
    const running = handler();
    expect((await publish("first", 1, {}, running)).code).toBe(200);
    expect((await invoke(running, { collection: "cmsPosts", id: "first", baseVersion: 2,
      document: { title: "Private first draft" } })).code).toBe(200);
    await db.doc("system/noBuildPostAdmission").update({ revision: 2, families: { posts: { mode: "ids", ids: ["second"] } } });
    const before = await snapshot();
    expect((await publish("first", 3, {}, running)).code).toBe(409);
    expect(await snapshot()).toEqual(before);
    expect((await publish("second", 1, {}, running)).code).toBe(200);
    expect((await db.doc("cmsPosts/first").get()).data().version).toBe(3);
    const result = await invoke(lifecycle.createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet }),
      { collection: "cmsPosts", id: "first", baseVersion: 3, action: "unpublish" });
    expect(result.code, JSON.stringify(result.body)).toBe(200);
    expect((await decision("/posts/first-story/")).kind).toBe("gone");
    expect((await decision("/posts/second-story/")).kind).toBe("post");
  });
  it("refuses a legacy-provider Post while new Posts bind cloud ownership", async () => {
    await db.doc(registry.LEGACY_STATE_PATH).set({ schemaVersion: 1, postId: "first", rendererSha: sha,
      servingEnabled: true, generation: 0, operationId: null, sourceVersion: null, slug: null, visible: false, ownedSlugs: [] });
    const legacy = await publish("first");
    expect(legacy.code).toBe(409);
    expect(legacy.body.error).toBe(RETIRED_BUILD_REFUSAL);
    expect(await owner("first")).toMatchObject({ operationId: null, sourceVersion: null, visible: false });
    expect((await publish("second")).code).toBe(200);
    expect((await owner("second")).runtime.owner).toBe("cloudflare");
  });
  it.each(["missing", "scalar"])("refuses new ownership without a family renderer capability: %s", async mode => {
    const ref = db.doc(registry.CAPABILITY_PATH);
    if (mode === "missing") await ref.delete();
    else await ref.set({ schemaVersion: 1, postId: "second", rendererSha: sha, servingEnabled: true, generation: 1 });
    const before = await snapshot();
    expect((await publish("first")).code).toBe(409);
    expect(await snapshot()).toEqual(before);
  });
  it("keeps a retained alias reserved after withdrawal and refuses ambiguous route ownership", async () => {
    expect((await publish("first")).code).toBe(200);
    expect((await publish("first", 2, { slug: "first-renamed" })).code).toBe(200);
    const withdrawn = await invoke(lifecycle.createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet }),
      { collection: "cmsPosts", id: "first", baseVersion: 4, action: "unpublish" });
    expect(withdrawn.code).toBe(200);
    await db.doc("cmsPosts/second").update({ slug: "first-story" });
    const before = await snapshot();
    const refused = await publish("second");
    expect(refused.code, JSON.stringify(refused.body)).toBe(409);
    expect(await snapshot()).toEqual(before);
    await db.doc("cmsPosts/second").update({ slug: "second-story" });
    expect((await publish("second")).code).toBe(200);
    await db.doc(`${registry.OWNER_COLLECTION}/second`).update({ ownedSlugs: ["second-story", "first-story"] });
    await expect(decision("/posts/first-story/")).rejects.toThrow("Private Post read was refused");
    expect((await worker().fetch(new Request("https://njpbs.org/posts/first-story/"))).status).toBe(503);
  });
  it("refuses a scalar code candidate that cannot preserve two retained Posts", async () => {
    await publish("first"); await publish("second");
    const before = await snapshot();
    await expect(db.runTransaction(transaction => publication.assertNoBuildCandidateInTransaction({ firestore: db, transaction,
      candidate: { commitSha: "b".repeat(40), generation: 2, noBuildPost: { schemaVersion: 1,
        rendererSha: "b".repeat(40), postId: "first", enabled: true, authoritative: true } } }))).rejects.toMatchObject({ status: 409 });
    expect(await snapshot()).toEqual(before);
  });
  // Dev 2026-11-26: 82 withdrawn test Posts were deleted directly in Firestore,
  // and every later candidate was refused at the lease (#686). A withdrawn owner
  // keeps its routes at 410 from its own state; a visible one still refuses.
  it("keeps a withdrawn Post at 410 after its record was deleted, through the lease and the public reader", async () => {
    expect((await publish("first")).code).toBe(200);
    expect((await publish("second")).code).toBe(200);
    const withdrawn = await invoke(lifecycle.createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet }),
      { collection: "cmsPosts", id: "first", baseVersion: 2, action: "unpublish" });
    expect(withdrawn.code, JSON.stringify(withdrawn.body)).toBe(200);
    const retained = await owner("first");
    expect(retained.visible).toBe(false);
    await db.doc("cmsPosts/first").delete();
    const nextSha = "b".repeat(40);
    const candidate = { commitSha: nextSha, generation: 2,
      noBuildPost: { schemaVersion: 2, families: ["posts"], rendererSha: nextSha, enabled: true, authoritative: true } };
    await expect(db.runTransaction(transaction => publication.assertNoBuildCandidateInTransaction({ firestore: db, transaction, candidate })))
      .resolves.toBeDefined();
    for (const slug of retained.ownedSlugs) {
      expect(await publication.readNoBuildPostDecision({ firestore: db, path: `/posts/${slug}/`, rendererSha: sha }))
        .toMatchObject({ kind: "gone", receipt: { postId: "first", visible: false, sourceVersion: retained.sourceVersion } });
    }
    const catalog = await publication.readNoBuildPostDecision({ firestore: db, path: "/_publication.json", rendererSha: sha, log: quiet });
    expect(catalog.catalog.posts.find(post => post.postId === "first")).toMatchObject({ visible: false });
    expect(catalog.catalog.refusedPosts ?? []).toEqual([]);

    await db.doc("cmsPosts/second").delete();
    const before = await snapshot();
    await expect(db.runTransaction(transaction => publication.assertNoBuildCandidateInTransaction({ firestore: db, transaction, candidate })))
      .rejects.toMatchObject({ status: 409, message: "Instant Post second has no Post record. Restore the Post." });
    expect(await snapshot()).toEqual(before);
  });
  it("changes shared renderer capability without rewriting accepted queues, then binds a new operation to active release", async () => {
    expect((await publish("first")).code).toBe(200);
    const retained = await owner("first");
    const ref = db.doc(`cmsPublishQueue/${retained.operationId}`);
    const accepted = (await ref.get()).data();
    const nextSha = "b".repeat(40);
    await db.runTransaction(async transaction => {
      const candidate = { commitSha: nextSha, generation: 2,
        noBuildPost: { schemaVersion: 2, families: ["posts"], rendererSha: nextSha, enabled: true, authoritative: true } };
      const state = await publication.assertNoBuildCandidateInTransaction({ firestore: db, transaction, candidate });
      publication.writeNoBuildCandidateActivation(transaction, db, state, candidate);
      transaction.update(db.doc("system/publicDeployment"), { activeCommitSha: nextSha, activeGeneration: 2,
        lastReservedGeneration: 2, newestEligibleGeneration: 2, newestEligibleBuildBatchId: "next-code" });
      transaction.update(db.doc("system/cmsPublicationRuntime"), { cloud: { phase: "ready", commitSha: nextSha, serializerId: "cloudflare-publisher" } });
    });
    expect(await owner("first")).toEqual(retained);
    expect((await ref.get()).data()).toEqual(accepted);
    const updated = await publish("first", 2, { title: "Active source" });
    expect(updated.code, JSON.stringify(updated.body)).toBe(200);
    const next = await owner("first");
    expect(next.rendererSha).toBe(nextSha);
    expect(next.runtime).toEqual({ owner: "cloudflare", release: nextSha });
    expect((await ref.get()).data().backgroundRuntime).toEqual(accepted.backgroundRuntime);
  });
});

describe("independent public routes, catalog and confirmation", () => {
  it("keeps the published Post sealed through video withdrawal and the next independent publication", async () => {
    await db.doc(registry.CAPABILITY_PATH).update({ dataFigureVersion: 1 });
    const assetId = "fixture-video";
    const media = {
      url: `https://media.njpbs.org/cms-media/video/${assetId}/${"a".repeat(64)}.mp4`,
      posterUrl: `https://media.njpbs.org/cms-media/video/${assetId}/${"b".repeat(64)}.jpg`,
      width: 1280, height: 720, mimeType: "video/mp4",
    };
    const videoRef = db.doc(`cmsPublicVideos/${assetId}`);
    await videoRef.set({ schemaVersion: 1, sourceId: "video-library", assetId, media });
    const postRef = db.doc("cmsPosts/first");
    await postRef.update({ blocks: [{ id: "fixture-video", type: "video", visible: true, order: 0,
      data: { sourceId: "video-library", assetId, title: "Fixture video" } }] });
    const first = await publish("first");
    expect(first.code, JSON.stringify(first.body)).toBe(200);
    const site = worker();
    const get = path => site.fetch(new Request(`https://njpbs.org${path}`));
    const settle = () => recovery.recoverNoBuildPostDetail({ firestore: db,
      purgeConfig: { zoneId: "f".repeat(32), token: "fixture-token" },
      fetchPurge: async () => Response.json({ success: true }), fetchPublic: request => site.fetch(new Request(request)) });
    await settle();
    const before = await postRef.get();
    expect(before.data().published.blocks[0].data.public).toEqual(media);
    const removal = await publish("first", before.data().version, { blocks: [] });
    expect(removal.code, JSON.stringify(removal.body)).toBe(200);
    await settle();
    const after = await postRef.get();
    const accepted = await owner("first");
    expect(after.data()).toMatchObject({ publishBuildPending: false, publicSourceVersion: accepted.sourceVersion });
    expect(accepted.snapshotDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(after.data().published.previousVideoCopies).toEqual(
      [media.url, media.posterUrl].map(url => ({ assetId, url })));

    const deleted = vi.fn(async () => ({}));
    // The deleted copies read as absent after the purge.
    const purge = vi.fn(async (url, options) => options.method === "POST" ? Response.json({ success: true })
      : new Response(null, { status: 404 }));
    await videoWithdrawal.createPublicVideoWithdrawalHandler({ firestore: db,
      r2Fn: () => ({ client: { send: deleted }, bucket: "fixture" }),
      purgeConfigFn: () => ({ zoneId: "f".repeat(32), token: "fixture-token" }),
      fetchImpl: purge, log: quiet,
    })({ data: { before, after }, params: { id: "first" } });
    expect(deleted.mock.calls.map(([command]) => command.input.Key)).toEqual(
      [media.url, media.posterUrl].map(url => new URL(url).pathname.slice(1)));
    expect(purge.mock.calls.map(([url, { method }]) => method === "POST" ? "purge" : url)).toEqual(["purge", media.url, media.posterUrl]);
    expect((await videoRef.get()).data().revoked).toBe(true);
    expect.soft((await postRef.get()).data().published).toEqual(after.data().published);
    expect.soft((await get("/_publication.json")).status).toBe(200);
    const aggregates = await Promise.allSettled(["/posts/", "/search/meaning-index.json"].map(path =>
      publication.readNoBuildPostDecision({ firestore: db, path, rendererSha: sha })));
    for (const result of aggregates) {
      expect.soft(result).toMatchObject({ status: "fulfilled", value: { kind: "background" } });
    }

    const next = await publish("second");
    expect(next.code, JSON.stringify(next.body)).toBe(200);
    expect.soft((await get("/_content-status.json")).status).toBe(200);
    expect.soft((await get("/posts/second-story/")).status).toBe(200);
    await settle();
    const queue = (await db.doc(`cmsPublishQueue/${next.body.publication.queueId}`).get()).data();
    expect.soft(queue.publicReceipt?.operationId).toBe(next.body.publication.queueId);
    const republish = await publish("first", after.data().version, { title: "No video history" });
    expect(republish.code, JSON.stringify(republish.body)).toBe(200);
    expect((await postRef.get()).data().published.previousVideoCopies).toBeUndefined();
  });

  it.each(["snapshot_mismatch", "malformed_owner"])("omits a refused Post with %s while keeping its baseline route reserved", async reason => {
    await db.doc(registry.CAPABILITY_PATH).update({ dataFigureVersion: 1 });
    for (const id of ["first", "second"]) expect((await publish(id)).code).toBe(200);
    if (reason === "snapshot_mismatch") {
      await db.doc("cmsPosts/first").update({ "published.previousVideoCopies": [] });
    } else {
      await db.doc(`${registry.OWNER_COLLECTION}/first`).update({ snapshotDigest: "invalid" });
    }
    const log = { warn: vi.fn() };
    const catalog = await publication.readNoBuildPostDecision({ firestore: db, path: "/_publication.json", rendererSha: sha, log });
    expect(catalog.kind).toBe("partial-receipts");
    expect(catalog.catalog.posts.map(post => post.postId)).toEqual(["second"]);
    expect(log.warn).toHaveBeenCalledWith("Public Post catalog owner refused", { postId: "first", reason });
    const site = worker();
    const get = path => site.fetch(new Request(`https://njpbs.org${path}`));
    const receipt = await get("/_publication.json");
    const status = await get("/_content-status.json");
    expect(receipt.status).toBe(200);
    expect(status.status).toBe(200);
    const routes = readPublicContentStatus(await status.json(), await receipt.json());
    expect(routes.map(route => route.path)).toEqual(["/about/", "/posts/second-story/"]);
    expect((await get("/posts/first-story/")).status).toBe(503);
    expect((await get("/posts/second-story/")).status).toBe(200);
    // The active release gives the same catalog while another release holds its lease.
    await db.doc("system/publicDeployment").set(deployment.assertPublicDeploymentPointer({ ...pointer(), state: "deploying",
      leaseToken: "lease-fixture", leaseAcquiredAt: Timestamp.now(), lastReservedGeneration: 2, newestEligibleGeneration: 2,
      newestEligibleBuildBatchId: "release", candidateGeneration: 2, candidateBuildBatchId: "release", candidateCommitSha: "b".repeat(40),
      predecessorGeneration: 1, predecessorDeploymentId: pointer().activeDeploymentId, predecessorCommitSha: sha }));
    expect(await publication.readNoBuildPostDecision({ firestore: db, path: "/_publication.json", rendererSha: sha, log })).toEqual(catalog);
    await expect(publication.readNoBuildPostDecision({ firestore: db, path: "/_publication.json", rendererSha: "b".repeat(40), log })).rejects.toThrow();
  });

  it.each(["paused", "narrowed"])("serves and settles both accepted operations when valid admission is %s", async mode => {
    await publish("first"); await publish("second");
    const accepted = await Promise.all([owner("first"), owner("second")]);
    expect((await invoke(handler(), { collection: "cmsPosts", id: "first", baseVersion: 2,
      document: { title: "Private next revision" } })).code).toBe(200);
    await db.doc("system/noBuildPostAdmission").update({ revision: 2, enabled: mode !== "paused",
      families: { posts: mode === "narrowed" ? { mode: "ids", ids: ["another-post"] } : { mode: "all" } } });
    const before = await snapshot();
    expect((await publish("first", 3)).code).toBe(409);
    expect(await snapshot()).toEqual(before);
    const site = worker();
    const catalog = await decision("/_publication.json");
    expect(catalog.catalog.posts.map(post => post.operationId)).toEqual(accepted.map(state => state.operationId));
    expect((await site.fetch(new Request("https://njpbs.org/_publication.json"))).status).toBe(200);
    for (const state of accepted) {
      const result = await site.fetch(new Request(`https://njpbs.org/posts/${state.slug}/`));
      expect(result.status).toBe(200);
      expect(result.headers.get("x-njpbs-publication-operation")).toBe(state.operationId);
    }
    await recovery.recoverNoBuildPostDetail({ firestore: db, purgeConfig: { zoneId: "f".repeat(32), token: "fixture-token" },
      fetchPurge: async () => Response.json({ success: true }), fetchPublic: request => site.fetch(new Request(request)) });
    for (const state of accepted) {
      expect(await owner(state.postId)).toEqual(state);
      expect((await db.doc(`cmsPublishQueue/${state.operationId}`).get()).data()).toMatchObject({
        status: "success", attempts: 1, publicReceipt: { operationId: state.operationId, admissionRevision: 2 } });
      expect((await db.doc(`cmsPosts/${state.postId}`).get()).data()).toMatchObject({
        publishBuildPending: false, publicSourceVersion: state.sourceVersion });
    }
    expect((await db.collection("cmsPublishQueue").get()).size).toBe(2);
  });
  it("overlays both Posts in matching ordinary receipts and preserves the other Post across rename and withdrawal", async () => {
    await publish("first"); await publish("second");
    await db.doc("cmsPosts/second").update({ title: "Private second draft" });
    const site = worker();
    const status = await (await site.fetch(new Request("https://njpbs.org/_content-status.json"))).json();
    const receipt = await (await site.fetch(new Request("https://njpbs.org/_publication.json"))).json();
    const routes = readPublicContentStatus(status, receipt);
    expect(routes.map(route => route.path)).toEqual(["/about/", "/posts/first-story/", "/posts/second-story/"]);
    expect((await decision("/posts/second-story/")).published.document.published.metadata.title).toBe("second title");
    expect((await publish("first", 2, { slug: "first-renamed" })).code).toBe(200);
    expect(await decision("/posts/first-story/")).toMatchObject({ kind: "alias", location: "/posts/first-renamed/" });
    expect((await decision("/posts/second-story/")).kind).toBe("post");
    const result = await invoke(lifecycle.createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet }),
      { collection: "cmsPosts", id: "first", baseVersion: 4, action: "unpublish" });
    expect(result.code).toBe(200);
    const nextStatus = await (await site.fetch(new Request("https://njpbs.org/_content-status.json"))).json();
    expect(nextStatus.routes.map(route => route.path)).toEqual(["/about/", "/posts/second-story/"]);
    for (const path of ["/posts/first-story/", "/posts/first-renamed/"]) expect((await decision(path)).kind).toBe("gone");
  });
  it("settles both exact current queues through minute recovery without selecting one singleton", async () => {
    await publish("first"); await publish("second");
    const site = worker();
    await recovery.recoverNoBuildPostDetail({ firestore: db, purgeConfig: { zoneId: "f".repeat(32), token: "fixture-token" },
      fetchPurge: async () => Response.json({ success: true }), fetchPublic: request => site.fetch(new Request(request)) });
    for (const id of ["first", "second"]) {
      const state = await owner(id);
      const queue = (await db.doc(`cmsPublishQueue/${state.operationId}`).get()).data();
      expect(queue.status).toBe("success");
      expect(queue.servingReceipt.operationId).toBe(state.operationId);
      expect(queue.purgeReceipt.acknowledged).toBe(true);
      expect(queue.publicReceipt.operationId).toBe(state.operationId);
      expect((await db.doc(`cmsPosts/${id}`).get()).data().publishBuildPending).toBe(false);
    }
  });
  it("recovers both public proofs at their original due time without another purge or publication", async () => {
    await publish("first"); await publish("second");
    const accepted = await Promise.all([owner("first"), owner("second")]);
    const site = worker();
    let time = 1_000_000;
    let proofAvailable = false;
    let purges = 0;
    let reads = 0;
    const input = { firestore: db, now: () => time, proofWaitMs: 900,
      purgeConfig: { zoneId: "f".repeat(32), token: "fixture-token" },
      fetchPurge: async () => { purges++; return Response.json({ success: true }); },
      fetchPublic: request => {
        reads++;
        if (!proofAvailable) throw new Error("Synthetic public proof outage");
        return site.fetch(new Request(request));
      } };
    // The first wait ends on its limit, so the second check is due at once. The third one has to wait.
    await recovery.recoverNoBuildPostDetail(input);
    for (const state of accepted)
      expect((await db.doc(`cmsPublishQueue/${state.operationId}`).get()).data().postProof)
        .toMatchObject({ status: "failed", attempts: 1, claim: null, nextAttemptAt: time });
    await recovery.recoverNoBuildPostDetail(input);
    for (const state of accepted) {
      const queue = (await db.doc(`cmsPublishQueue/${state.operationId}`).get()).data();
      expect(queue).toMatchObject({ status: "success", attempts: 1,
        postProof: { status: "failed", attempts: 2, claim: null, nextAttemptAt: time + 120_000 } });
      expect(queue.publicReceipt).toBeUndefined();
      expect((await db.doc(`cmsPosts/${state.postId}`).get()).data()).toMatchObject({
        publishBuildPending: false, publicSourceVersion: state.sourceVersion,
        publicPostProof: { operationId: state.operationId, status: "failed", retryPending: true } });
    }
    const beforeDue = await snapshot();
    proofAvailable = true;
    time += 119_999;
    await recovery.recoverNoBuildPostDetail(input);
    expect(await snapshot()).toEqual(beforeDue);
    expect([purges, reads]).toEqual([2, 4]);
    // Older superseded proofs can fill the indexed lookup ahead of current work.
    const oldProofs = Array.from({ length: 32 }, () => db.collection("cmsPublishQueue").doc());
    const historical = db.batch();
    for (const ref of oldProofs) historical.set(ref, { transport: "post-no-build-v1", status: "success",
      postProof: { status: "failed", attempts: 1, claim: null, nextAttemptAt: time - 1 } });
    await historical.commit();
    time++;
    await recovery.recoverNoBuildPostDetail(input);
    for (const state of accepted) {
      const queue = (await db.doc(`cmsPublishQueue/${state.operationId}`).get()).data();
      expect(queue).toMatchObject({ status: "success", attempts: 1,
        postProof: { status: "verified", attempts: 3, claim: null, nextAttemptAt: null, error: null } });
      expect(queue.publicReceipt).toMatchObject({ operationId: state.operationId,
        sourceVersion: state.sourceVersion, visible: true,
        htmlDigest: createHash("sha256").update(`<!doctype html><html><body>${state.postId} title</body></html>`).digest("hex") });
      expect(await owner(state.postId)).toEqual(state);
      expect((await db.doc(`cmsPosts/${state.postId}`).get()).data()).toMatchObject({
        publishBuildPending: false, publicSourceVersion: state.sourceVersion,
        publicPostProof: { operationId: state.operationId, status: "verified", retryPending: false } });
    }
    const cleanup = db.batch();
    for (const ref of oldProofs) cleanup.delete(ref);
    await cleanup.commit();
    expect((await db.collection("cmsPublishQueue").get()).size).toBe(2);
    time += 10 * 60_000;
    const batchReads = vi.spyOn(db, "getAll");
    try {
      await recovery.recoverNoBuildPostDetail(input);
      const queueReads = batchReads.mock.calls.flat().filter(ref => ref.path?.startsWith("cmsPublishQueue/"));
      expect(queueReads).toEqual([]);
    } finally {
      batchReads.mockRestore();
    }
    expect([purges, reads]).toEqual([2, 6]);
  });
  it("closes a replaced Post proof as superseded and still proves the current publication", async () => {
    await publish("first");
    const state = await owner("first");
    const site = worker();
    const time = 1_000_000;
    // A failed proof left by a publication that a later operation replaced.
    const replaced = db.collection("cmsPublishQueue").doc();
    await replaced.set({ transport: "post-no-build-v1", status: "success", noBuildPost: { postId: state.postId },
      postProof: { status: "failed", attempts: 1, claim: null, nextAttemptAt: time - 1, error: "Public Post check timed out" } });
    await recovery.recoverNoBuildPostDetail({ firestore: db, now: () => time,
      purgeConfig: { zoneId: "f".repeat(32), token: "fixture-token" },
      fetchPurge: async () => Response.json({ success: true }),
      fetchPublic: request => site.fetch(new Request(request)) });
    expect((await replaced.get()).data().postProof).toEqual({ status: "superseded", attempts: 1, claim: null,
      nextAttemptAt: null, error: "Public Post check timed out" });
    expect((await db.doc(`cmsPublishQueue/${state.operationId}`).get()).data()).toMatchObject({
      status: "success", postProof: { status: "verified" }, publicReceipt: { operationId: state.operationId } });
  });
  it("confirms a dev Post through the Access gateway without losing the accepted operation", async () => {
    await publish("first");
    const state = await owner("first");
    const site = worker(targets.publicationTarget("development"));
    const requests = [];
    await recovery.recoverNoBuildPostDetail({ firestore: db, operationId: state.operationId,
      target: targets.publicationTarget("development"),
      headers: { "cf-access-client-id": "fixture-access-id", "cf-access-client-secret": "fixture-access-secret" },
      purgeConfig: { zoneId: "f".repeat(32), token: "fixture-token" },
      fetchPurge: async () => Response.json({ success: true }),
      fetchPublic: async (url, init) => {
        const headers = new Headers(init.headers);
        requests.push({ origin: new URL(url).origin, redirect: init.redirect });
        if (headers.get("cf-access-client-id") !== "fixture-access-id" ||
            headers.get("cf-access-client-secret") !== "fixture-access-secret") {
          return new Response(null, { status: 302 });
        }
        return site.fetch(new Request(url, init));
      } });
    expect(requests).toEqual([{ origin: "https://dev-public.example.org", redirect: "manual" }]);
    expect((await db.doc(`cmsPublishQueue/${state.operationId}`).get()).data()).toMatchObject({
      status: "success", publicReceipt: { operationId: state.operationId } });
    expect((await db.doc("cmsPosts/first").get()).data()).toMatchObject({
      publishBuildPending: false, publicSourceVersion: state.sourceVersion });
    expect((await db.collection("cmsPublishQueue").get()).size).toBe(1);
  });
  it("waits for an edge refresh within the same confirmation attempt and never accepts the temporary Assets", async () => {
    await publish("first");
    const state = await owner("first");
    const site = worker();
    let reads = 0;
    await recovery.recoverNoBuildPostDetail({ firestore: db, operationId: state.operationId,
      purgeConfig: { zoneId: "f".repeat(32), token: "fixture-token" },
      fetchPurge: async () => Response.json({ success: true }),
      fetchPublic: async (url, init) => {
        if (++reads === 1) return new Response("Full-build Assets", { headers: {
          "x-njpbs-publication-refresh": "pending", "retry-after": "1" } });
        return site.fetch(new Request(url, init));
      } });
    expect(reads).toBe(2);
    expect((await db.doc(`cmsPublishQueue/${state.operationId}`).get()).data()).toMatchObject({
      status: "success", attempts: 1, publicReceipt: { operationId: state.operationId } });
    expect((await db.doc("cmsPosts/first").get()).data().publishBuildPending).toBe(false);
    expect((await db.collection("cmsPublishQueue").get()).size).toBe(1);
  });
  it("ends a recovery pass before its scheduler limit and serves remaining due operations on the next pass", async () => {
    const ids = ["first", "second", "third", "fourth", "fifth"];
    for (const id of ids) {
      if (!["first", "second"].includes(id)) await db.doc(`cmsPosts/${id}`).set(document(id));
      expect((await publish(id)).code).toBe(200);
    }
    const site = worker();
    let clock = Date.now();
    let reads = 0;
    const input = { firestore: db, now: () => clock, purgeConfig: { zoneId: "f".repeat(32), token: "fixture-token" },
      fetchPurge: async () => Response.json({ success: true }), fetchPublic: async request => {
        const result = await site.fetch(new Request(request));
        if (++reads === 4) clock += 45_001;
        return result;
      } };
    await recovery.recoverNoBuildPostDetail(input);
    const after = (await db.collection("cmsPublishQueue").get()).docs.map(row => row.data());
    expect(after.filter(queue => queue.status === "success")).toHaveLength(4);
    expect(after.filter(queue => queue.status === "pending" && queue.attempts === 0)).toHaveLength(1);
    await recovery.recoverNoBuildPostDetail(input);
    expect((await db.collection("cmsPublishQueue").get()).docs.every(row => row.data().status === "success")).toBe(true);
  });
  it("binds dev readback and Access headers to the explicit target, refusing mixed target values before network", async () => {
    await publish("first");
    const state = await owner("first");
    const html = "<!doctype html><html><body>Dev Post</body></html>";
    const headers = { "cf-access-client-id": "fixture-access-id", "cf-access-client-secret": "fixture-access-secret" };
    const target = targets.publicationTarget("development");
    const requests = [];
    const fetchPublic = async (url, options) => {
      requests.push({ origin: new URL(url).origin, headers: new Headers(options.headers), redirect: options.redirect });
      return new Response(html, { headers: { "cache-control": "no-store", "x-njpbs-content-source": "cms-no-build",
        "x-njpbs-publication-operation": state.operationId, "x-njpbs-source-version": String(state.sourceVersion),
        "x-njpbs-admission-revision": "1", "x-njpbs-renderer-sha": sha,
        "x-njpbs-html-sha256": createHash("sha256").update(html).digest("hex") } });
    };
    const candidate = { commitSha: sha, workerVersionId: "fixture-version", noBuildPost: {
      schemaVersion: 2, families: ["posts"], rendererSha: sha, enabled: true, authoritative: true } };
    await recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target, headers, fetchPublic });
    expect(requests).toHaveLength(1);
    expect(requests[0].origin).toBe("https://dev-public.example.org");
    expect(requests[0].headers.get("cf-access-client-secret")).toBe("fixture-access-secret");
    expect(requests[0].redirect).toBe("manual");
    await expect(recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target: { ...target, origin: "https://njpbs.org" }, headers, fetchPublic })).rejects.toThrow("mixed");
    expect(requests).toHaveLength(1);
  });
  it("reads the chosen routes together and names a Post that the new release does not show", async () => {
    const ids = ["first", "second", ...Array.from({ length: 10 }, (_, index) => `other-${index}`)];
    for (const id of ids) {
      if (!["first", "second"].includes(id)) await db.doc(`cmsPosts/${id}`).set(document(id));
      expect((await publish(id)).code).toBe(200);
    }
    const target = targets.publicationTarget("production");
    const candidate = { commitSha: sha, workerVersionId: "fixture-version", noBuildPost: {
      schemaVersion: 2, families: ["posts"], rendererSha: sha, enabled: true, authoritative: true } };
    const slugs = new Map(await Promise.all(ids.map(async id => [(await owner(id)).slug, id])));
    const html = "<!doctype html><html><body>Post</body></html>";
    let together = 0, peak = 0, reads = 0;
    const broken = [...slugs.keys()][0];
    const read = refuse => async url => {
      reads++;
      peak = Math.max(peak, ++together);
      await new Promise(resolve => setTimeout(resolve, 20));
      together--;
      const state = await owner(slugs.get(new URL(url).pathname.split("/")[2]));
      if (refuse && state.slug === broken) return new Response("", { status: 500 });
      return new Response(html, { headers: { "cache-control": "no-store", "x-njpbs-content-source": "cms-no-build",
        "x-njpbs-publication-operation": state.operationId, "x-njpbs-source-version": String(state.sourceVersion),
        "x-njpbs-admission-revision": "1", "x-njpbs-renderer-sha": sha,
        "x-njpbs-html-sha256": createHash("sha256").update(html).digest("hex") } });
    };
    expect(await recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target, fetchPublic: read(false) })).toEqual([]);
    expect(reads).toBe(ids.length);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    // No settle window: a refusal that stays is judged at once.
    const rollout = { ...recovery.CANDIDATE_ROLLOUT, settleMs: 0 };
    reads = 0;
    // The traffic is on the release already, so the other Posts are still read and the proof ends.
    expect(await recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target, fetchPublic: read(true), rollout }))
      .toEqual([{ postId: slugs.get(broken), slug: broken, reason: expect.stringContaining("status expected 200, found 500") }]);
    expect(reads).toBe(ids.length);
    // A Post that the release before this one did not show either is not read.
    reads = 0;
    expect(await recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target, fetchPublic: read(true), rollout,
      knownFailures: new Map([[slugs.get(broken), (await owner(slugs.get(broken))).operationId]]) })).toEqual([]);
    expect(reads).toBe(ids.length - 1);
    // Staff published it again after the check: that publication is read.
    reads = 0;
    expect(await recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target, fetchPublic: read(true), rollout,
      knownFailures: new Map([[slugs.get(broken), "an-earlier-publication"]]) })).toHaveLength(1);
    expect(reads).toBe(ids.length);
  });
  it("names a Post whose bytes differ from their digest when the rest of its answer is right", async () => {
    expect((await publish("first")).code).toBe(200);
    const state = await owner("first");
    const candidate = { commitSha: sha, workerVersionId: "fixture-version", noBuildPost: {
      schemaVersion: 2, families: ["posts"], rendererSha: sha, enabled: true, authoritative: true } };
    const read = (headers = {}) => recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target: targets.publicationTarget("production"),
      rollout: { ...recovery.CANDIDATE_ROLLOUT, settleMs: 0 }, fetchPublic: async () => new Response("changed", { headers: {
        "cache-control": "no-store", "x-njpbs-content-source": "cms-no-build", "x-njpbs-publication-operation": state.operationId,
        "x-njpbs-source-version": String(state.sourceVersion), "x-njpbs-admission-revision": "1", "x-njpbs-renderer-sha": sha,
        "x-njpbs-html-sha256": "0".repeat(64), ...headers } }) });
    expect(await read()).toEqual([{ postId: "first", slug: state.slug, reason: "Public Post bytes changed" }]);
    // Any other wrong field keeps the record open.
    for (const [name, value] of [["cache-control", "public, max-age=60"], ["x-njpbs-content-source", "assets"], ["x-njpbs-publication-operation", "other"],
      ["x-njpbs-source-version", "99"], ["x-njpbs-admission-revision", "2"], ["x-njpbs-renderer-sha", "f".repeat(40)]])
      await expect(read({ [name]: value })).rejects.toThrow(`${name} expected`);
  });
  it("names every wrong answer at the end of the release run, and still fails for a fault of the check itself", async () => {
    for (const id of ["first", "second"]) expect((await publish(id)).code).toBe(200);
    const candidate = { commitSha: sha, workerVersionId: "fixture-version", noBuildPost: {
      schemaVersion: 2, families: ["posts"], rendererSha: sha, enabled: true, authoritative: true } };
    const read = fetchPublic => recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target: targets.publicationTarget("production"),
      posts: new Set(["first", "second"]), nameWrongAnswers: true, rollout: { ...recovery.CANDIDATE_ROLLOUT, settleMs: 0 }, fetchPublic });
    const failed = await read(async () => new Response("page", { headers: { "cache-control": "public, max-age=60" } }));
    expect(failed.map(({ postId }) => postId).sort()).toEqual(["first", "second"]);
    for (const post of failed) expect(post).toEqual({ postId: post.postId, slug: post.slug, reason: expect.stringContaining("cache-control expected a no-store directive") });
    await expect(read(async () => { throw new Error("The check itself broke"); })).rejects.toThrow("The check itself broke");
  });
  it.each([
    ["a withdrawn Post is still served", true, { status: 200, headers: { "cache-control": "no-store" } }, "status expected 410, found 200"],
    ["a cache may keep the error answer", false, { status: 404, headers: { "cache-control": "public, max-age=60" } }, "status expected 200, found 404"],
    ["a cache may keep the page", false, { status: 200, headers: { "cache-control": "public, max-age=60" } }, "cache-control expected a no-store directive"],
  ])("keeps the proof of the release open when %s", async (_case, withdraw, answer, reason) => {
    expect((await publish("first")).code).toBe(200);
    if (withdraw) {
      const transition = lifecycle.createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet });
      expect((await invoke(transition, { collection: "cmsPosts", id: "first", baseVersion: 2, action: "unpublish" })).code).toBe(200);
    }
    const candidate = { commitSha: sha, workerVersionId: "fixture-version", noBuildPost: {
      schemaVersion: 2, families: ["posts"], rendererSha: sha, enabled: true, authoritative: true } };
    await expect(recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target: targets.publicationTarget("production"),
      fetchPublic: async () => new Response("page", answer), rollout: { ...recovery.CANDIDATE_ROLLOUT, settleMs: 0 } })).rejects.toThrow(reason);
  });
  it("reads every withdrawn Post, also one that was withdrawn before the last release", async () => {
    for (const id of ["first", "second"]) expect((await publish(id)).code).toBe(200);
    const transition = lifecycle.createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet });
    expect((await invoke(transition, { collection: "cmsPosts", id: "first", baseVersion: 2, action: "unpublish" })).code).toBe(200);
    const state = await owner("first");
    const candidate = { commitSha: sha, workerVersionId: "fixture-version", noBuildPost: {
      schemaVersion: 2, families: ["posts"], rendererSha: sha, enabled: true, authoritative: true } };
    const paths = [];
    // No Post is chosen, as when nothing changed since the last release.
    const read = (answer, options = {}) => recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target: targets.publicationTarget("production"),
      ...options, posts: new Set(), knownFailures: new Map([["first", state.operationId]]), rollout: { ...recovery.CANDIDATE_ROLLOUT, settleMs: 0 },
      fetchPublic: async url => { paths.push(new URL(url).pathname); return answer(); } });
    await expect(read(() => new Response("page", { headers: { "cache-control": "no-store" } }))).rejects.toThrow("status expected 410, found 200");
    expect(new Set(paths)).toEqual(new Set([`/posts/${state.slug}/`]));
    // At the end of the release run no lease is held, so the read names the Post in place of an error.
    expect(await read(() => new Response("page", { headers: { "cache-control": "no-store" } }), { nameWrongAnswers: true }))
      .toEqual([{ postId: "first", slug: state.slug, reason: expect.stringContaining("status expected 410, found 200"), withdrawnServed: true }]);
    expect(await read(() => new Response("", { status: 410, headers: { "cache-control": "no-store", "x-njpbs-content-source": "cms-no-build",
      "x-njpbs-publication-operation": state.operationId, "x-njpbs-source-version": String(state.sourceVersion),
      "x-njpbs-admission-revision": "1", "x-njpbs-renderer-sha": sha } }))).toEqual([]);
  });
  it("keeps the proof of the release open when the content database fails, and ends the other waits", async () => {
    for (const id of ["first", "second"]) expect((await publish(id)).code).toBe(200);
    const target = targets.publicationTarget("production");
    const candidate = { commitSha: sha, workerVersionId: "fixture-version", noBuildPost: {
      schemaVersion: 2, families: ["posts"], rendererSha: sha, enabled: true, authoritative: true } };
    let failing = false;
    const signals = [];
    const firestore = new Proxy(db, { get(source, key) {
      if (key === "doc") return path => {
        if (failing && path === "cmsPosts/first") throw new Error("The database did not answer");
        return source.doc(path);
      };
      const value = Reflect.get(source, key);
      return typeof value === "function" ? value.bind(source) : value;
    } });
    const fetchPublic = async (_url, { signal }) => { signals.push(signal); return new Promise(() => {}); };
    // The failure starts after the Posts are chosen.
    const rollout = { ...recovery.CANDIDATE_ROLLOUT, report: () => { failing = true; } };
    await expect(recovery.verifyNoBuildPostPublicRoute({ firestore, candidate, target, fetchPublic, rollout }))
      .rejects.toThrow("The database did not answer");
    await vi.waitFor(() => expect(signals.every(signal => signal.aborted)).toBe(true));
  });
  it("judges the first answer against the current owner when staff unpublish a Post while its route is read", async () => {
    expect((await publish("first")).code).toBe(200);
    const before = await owner("first");
    const target = targets.publicationTarget("production");
    const candidate = { commitSha: sha, workerVersionId: "fixture-version", noBuildPost: {
      schemaVersion: 2, families: ["posts"], rendererSha: sha, enabled: true, authoritative: true } };
    const transition = lifecycle.createCmsTransitionContentHandler({ firestore: db, requirePrincipalFn: async () => actor, log: quiet });
    let reads = 0;
    // The unpublish lands between the readback's owner read and its route read.
    // A later read meets a republish, as the Dec. 2 toggle Post did: before this
    // change only the one-time re-check after the settle window reads again,
    // and it judges that read against the owner it read before the republish.
    const html = "<!doctype html><html><body>Post</body></html>";
    const fetchPublic = async () => {
      if (++reads === 1) expect((await invoke(transition, { collection: "cmsPosts", id: "first", baseVersion: 2, action: "unpublish" })).code).toBe(200);
      if (reads === 2) expect((await publish("first", 3)).code).toBe(200);
      const current = await owner("first");
      return new Response(current.visible ? html : null, { status: current.visible ? 200 : 410, headers: { "cache-control": "no-store",
        "x-njpbs-content-source": "cms-no-build", "x-njpbs-publication-operation": current.operationId,
        "x-njpbs-source-version": String(current.sourceVersion), "x-njpbs-admission-revision": "1", "x-njpbs-renderer-sha": sha,
        ...current.visible ? { "x-njpbs-html-sha256": createHash("sha256").update(html).digest("hex") } : {} } });
    };
    // No settle window: the first answer has to pass.
    const rollout = { ...recovery.CANDIDATE_ROLLOUT, settleMs: 0 };
    await recovery.verifyNoBuildPostPublicRoute({ firestore: db, candidate, target, fetchPublic, rollout });
    const after = await owner("first");
    expect(after.visible).toBe(false);
    expect(after.operationId).not.toBe(before.operationId);
    expect(reads).toBe(1);
  });
  it("checks a background catalog's authority after the serve without qualifying every Post again", async () => {
    expect((await publish("first")).code).toBe(200);
    expect((await publish("second")).code).toBe(200);
    const read = authorityOnly => publication.readNoBuildPostDecision({ firestore: db, path: "/_astro/missing.js", rendererSha: sha, log: quiet,
      ...(authorityOnly ? { authorityOnly } : {}) });
    const full = await read(false);
    expect(full.kind).toBe("background");
    const authority = await read(true);
    expect(authority).toMatchObject({ kind: "background", backgroundBucket: full.backgroundBucket,
      catalog: { admissionRevision: full.catalog.admissionRevision, contextDigest: full.catalog.contextDigest } });
    await db.doc("system/noBuildPostAdmission").update({ revision: 2 });
    expect((await read(true)).catalog.admissionRevision).not.toBe(full.catalog.admissionRevision);
    await db.doc("system/publicDeployment").update({ activeCommitSha: "b".repeat(40) });
    await expect(read(true)).rejects.toThrow();
    await expect(publication.readNoBuildPostDecision({ firestore: db, path: "/posts/first-story/", rendererSha: sha, log: quiet,
      authorityOnly: true })).rejects.toThrow("aggregate background output");
  });
});

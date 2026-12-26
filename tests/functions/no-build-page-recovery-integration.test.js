import { readFileSync } from "node:fs";
import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { interruptConfirmation } from "../helpers/interrupt-confirmation.js";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore";
import ownership from "../../functions/lib/no-build-page-ownership.js";
import recovery from "../../functions/lib/no-build-page-recovery.js";
import recheckEndpoint from "../../functions/recheck-publication.js";
import absence from "../../functions/lib/public-absence.js";
import serving from "../../functions/lib/no-build-page-serving.js";
import deployment from "../../functions/lib/public-deployment.js";
import context from "../../functions/lib/public-context-revision.js";
import publicContext from "../../functions/lib/public-context-publication.js";
import snapshots from "../../functions/lib/publish-snapshot.js";
import targetContract from "../../functions/lib/publication-target.js";
import getContent from "../../functions/get-content.js";
import listContent from "../../functions/list-content.js";
import confirmation from "../../functions/no-build-post-confirmation.js";
import { createNoBuildPageWorker } from "../../workers/src/no-build-page-worker";
import homeWithdrawal from "../../functions/lib/no-build-post-home-withdrawal.js";
import homeConfirmation from "../../functions/lib/no-build-home-confirmation.js";
import publishEndpoint from "../../functions/publish.js";
import postOwnership from "../../functions/lib/no-build-post-ownership.js";
import { retainedHomeSources, pageDocument } from "../../site/tests/fixtures/published-pages/fixtures";
import settingsConfirmation from "../../functions/lib/no-build-page-settings-confirmation.js";
import pageProof from "../../functions/lib/page-consumer-proof.js";
import alerts from "../../functions/lib/post-background-alerts.js";
import proofReads from "../../functions/lib/settings-proof-transaction.js";
import postSettingsConfirmation from "../../functions/lib/no-build-post-settings-confirmation.js";
import postRecovery from "../../functions/lib/no-build-post-recovery.js";
import postPublication from "../../functions/lib/no-build-post-publication.js";
import { createNoBuildPostWorker } from "../../workers/src/no-build-post-worker";
import { createTransitionalPostReadWorker } from "../../workers/src/transitional-post-read-worker";
import aggregateConfirmation from "../../functions/lib/no-build-page-aggregate-confirmation.js";
import homeSelection from "../../functions/lib/home-source-selection-admission.js";
import { schedulePacketFixture } from "./page-schedule-packet-fixture";
import { projectPublicPageContextRead } from "../../site/src/lib/public-page-context-render";
import { createRequire } from "node:module";
import { backgroundStorageFixture } from "./background-storage-fixture";

const require = createRequire(import.meta.url);

const sha = "a".repeat(40);
const operationId = "A".repeat(20);
const pageId = `page-${"1".repeat(32)}`;
const target = targetContract.publicationTarget("development");
const headers = { "cf-access-client-id": "fixture-id", "cf-access-client-secret": "fixture-secret" };
const actor = { uid: "editor-fixture", principal: { id: "editor-fixture", grants: [{ role: "editor", sections: ["about"] }] } };
let app, firestore, state, document, scheduleFixture, homeCodeFixture, pageStorageBoundary;
const ownerRef = () => firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/${pageId}`);
const queueRef = () => firestore.doc(`cmsPublishQueue/${operationId}`);
async function seed(visible = true) {
  const working = { version: 7, title: "Published fixture", slug: "proof-page", section: "about", previousSlugs: ["old-proof"], blocks: [] };
  const published = snapshots.createPublishedSnapshot({ collection: "cmsPages", document: working,
    publishedAt: "2026-10-12T10:00:00.000Z", publishedBy: "fixture" });
  document = { ...working, version: 8, title: "Private later draft", blocks: [], status: "draft", publiclyVisible: visible,
    published, publishBuildQueueId: operationId, publishBuildPending: true };
  state = { schemaVersion: 1, pageId, operationId, sourceVersion: 7, path: "/proof-page/", ownedPaths: ["/proof-page/", "/old-proof/"],
    visible, rendererSha: sha, generation: 2, snapshotDigest: ownership.digest(published),
    admissionRevision: 2, contextRevision: 3, contextDigest: context.publicContextDigest(3),
    servingEnabled: true, runtime: { owner: "cloudflare", release: sha } };
  if (!visible) state.durableWithdrawal = { schemaVersion: 1, pageId, operationId, sourceVersion: 7,
    revision: state.generation, ownedPaths: state.ownedPaths, snapshotDigest: state.snapshotDigest, contextRevision: 3 };
  const batch = firestore.batch();
  batch.set(firestore.doc("system/publicDeployment"), { ...deployment.initialPublicDeploymentPointer(), activeGeneration: 2,
    lastReservedGeneration: 2, newestEligibleGeneration: 2, newestEligibleBuildBatchId: "fixture", activeCommitSha: sha, activeDeploymentId: "fixture" });
  batch.set(firestore.doc("system/publicDeployment/contexts/public"), { schemaVersion: 1, revision: 3 });
  batch.set(firestore.doc(ownership.PAGE_CAPABILITY_PATH), { schemaVersion: 1, rendererSha: sha, servingEnabled: true, generation: 2 });
  batch.set(firestore.doc("system/noBuildPostAdmission"), { schemaVersion: 2, revision: 2, enabled: true,
    families: { pages: { mode: "ids", ids: [pageId] } }, backgroundBucket: target.backgroundBucket });
  batch.set(firestore.doc(`cmsPages/${pageId}`), document);
  batch.set(ownerRef(), state);
  const { servingEnabled, runtime, durableWithdrawal, ...operation } = state;
  batch.set(queueRef(), { status: "pending", transport: "page-no-build-v1", noBuildPage: operation, backgroundRuntime: runtime,
    changes: [{ collection: "cmsPages", id: pageId, sourceVersion: 7, ...(visible ? {} : { operation: "withdraw" }) }],
    attempts: 0, claim: null, nextAttemptAt: 0 });
  for (const path of state.ownedPaths) batch.set(ownership.pageRouteRef(firestore, path), { schemaVersion: 1, pageId, path });
  await batch.commit();
}
function worker(options = {}) {
  const cache = new Map();
  return createNoBuildPageWorker({ rendererSha: options.rendererSha ?? sha, rendererReady: true,
    readWithdrawal: options.readWithdrawal ?? (async path => {
      // The fixture R2 catalog is independent of the serving route claims.
      const rows = await firestore.collection(ownership.PAGE_OWNER_COLLECTION)
        .where("durableWithdrawal.ownedPaths", "array-contains", path).get();
      const marker = rows.docs[0]?.data()?.durableWithdrawal;
      return marker?.ownedPaths.includes(path) ? { pageId: marker.pageId, operationId: marker.operationId,
        sourceVersion: marker.sourceVersion, revision: marker.revision, ownedPaths: marker.ownedPaths, verifiedAt: 1234 } : null;
    }),
    now: options.now,
    lastGood: options.lastGood,
    cache: { async match(request) { return cache.get(request.url)?.clone(); }, async put(request, response) { cache.set(request.url, response.clone()); } },
    getDecision: options.getDecision ?? (path => serving.readNoBuildPageDecision({ firestore, path, rendererSha: options.rendererSha ?? sha,
      currentCodeRequest: scheduleFixture?.request })),
    fetchAsset: options.fetchAsset ?? (async () => new Response("Static active Page fixture", { headers: {
      "x-njpbs-publication-operation": "stale-asset-operation", "x-njpbs-content-source": "cms-page-no-build" } })),
    renderContext: async content => {
      if (options.renderContext) await options.renderContext(content);
      return options.contextHtml?.(content) ?? `<!doctype html><html><body>${content.target.documentId}</body></html>`;
    },
    render: async content => {
      if (options.render) await options.render(content);
      return options.pageHtml?.(content) ?? options.html ?? `<!doctype html><html><body><h1>${content.pages[0].title}</h1></body></html>`;
    } });
}
// A proof reads again after one second. A test whose public answer never proves the Page ends its wait after the second read.
const NO_PROOF_WAIT = { proofWaitMs: 1_500 };
const fetchPublic = instance => async (url, options) => instance.fetch(new Request(url, options));
const recover = options => recovery.recoverNoBuildPageDetail({ firestore, operationId, target, headers, fetchPublic: fetchPublic(worker()), ...options });
beforeAll(async () => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") || process.env.GCLOUD_PROJECT !== "demo-njpbs") throw new Error("Use a local demo Firestore emulator");
  app = initializeApp({ projectId: "njpbs-site-dev" }, "page-recovery-emulator");
  firestore = getFirestore(app);
  await firestore.doc("system/publicDeployment").get();
  pageStorageBoundary = await backgroundStorageFixture(target.backgroundBucket);
});
afterAll(async () => { await scheduleFixture?.close(); await homeCodeFixture?.close(); await pageStorageBoundary?.close(); await firestore.terminate(); await deleteApp(app); });
beforeEach(async () => {
  await scheduleFixture?.close(); scheduleFixture = null;
  await homeCodeFixture?.close(); homeCodeFixture = null;
  pageStorageBoundary.objects.clear(); pageStorageBoundary.reads.length = 0; pageStorageBoundary.writes.length = 0;
  pageStorageBoundary.refuseReads(false); pageStorageBoundary.onRead(null);
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/njpbs-site-dev/databases/(default)/documents`, { method: "DELETE" });
  await seed();
});
it("refuses a production target with the development database before accessing authority", async () => {
  await expect(recovery.recoverNoBuildPageDetail({ firestore,
    target: targetContract.publicationTarget("production") })).rejects.toThrow("mixed publication database");
});
it("confirms canonical bytes and every manual redirect, then exposes exact completion without touching a draft", async () => {
  await recover();
  const queue = (await queueRef().get()).data();
  expect(queue.status).toBe("success");
  expect(queue.publicReceipt.routes).toMatchObject([{ path: "/proof-page/", status: 200 }, { path: "/old-proof/", status: 308 }]);
  expect(queue.publicReceipt.routes[0].htmlDigest).toMatch(/^[a-f0-9]{64}$/);
  const stored = (await firestore.doc(`cmsPages/${pageId}`).get()).data();
  expect(stored).toMatchObject({ title: "Private later draft", version: 8, publicSourceVersion: 7, publishBuildPending: false, publishBuildQueueId: null });
  const metadata = await getContent.publicationMetadata(firestore, stored, "cmsPages", pageId);
  expect(metadata).toMatchObject({ queueStatus: "success", publicationTransport: "page-no-build-v1",
    pageReceipt: { operationId, sourceVersion: 7, visible: true } });
  const response = { code: 0, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await listContent.createCmsListContentHandler({ firestore, requirePrincipalFn: async () => actor, log: { warn() {}, error() {} } })(
    { method: "POST", body: { view: "pages" } }, response);
  expect(response.code).toBe(200);
  expect(response.body.pages[0]).toMatchObject({ pageReceipt: metadata.pageReceipt, publicationTransport: "page-no-build-v1" });
});
it("retries the same Page after a lost response and reports its active claim to Admin", async () => {
  const state = async () => (await getContent.publicationMetadata(firestore,
    (await firestore.doc(`cmsPages/${pageId}`).get()).data(), "cmsPages", pageId)).pageConfirmation;
  expect(await state()).toEqual({ checking: false, attempts: 0, nextAttemptAt: 0 });
  let during;
  await recover({ ...NO_PROOF_WAIT, fetchPublic: async () => { during = await state(); throw new Error("Lost response"); } });
  expect(during).toEqual({ checking: true, attempts: 1, nextAttemptAt: expect.any(Number) });
  expect((await queueRef().get()).data()).toMatchObject({ status: "pending", attempts: 1, claim: null });
  expect(await state()).toEqual({ checking: false, attempts: 1, nextAttemptAt: expect.any(Number) });
  await recover({ now: () => Date.now() + 120_000 });
  expect((await queueRef().get()).data()).toMatchObject({ status: "success", attempts: 2 });
  expect((await firestore.collection("cmsPublishQueue").get()).size).toBe(1);
  expect(await state()).toBeUndefined();
});
it("deduplicates duplicate wakes with the durable queue claim", async () => {
  await Promise.all([recover(), recover()]);
  expect((await queueRef().get()).data()).toMatchObject({ status: "success", attempts: 1 });
});
it("refuses a stale alias even when the canonical route is exact", async () => {
  const real = fetchPublic(worker());
  await recover({ ...NO_PROOF_WAIT, fetchPublic: async (url, options) => url.includes("old-proof") ? new Response(null, { status: 404 }) : real(url, options) });
  expect((await queueRef().get()).data().status).toBe("pending");
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().publicSourceVersion).toBeUndefined();
});
// Unrelated context jobs advance the shared revision every few minutes. A Page
// served at its own context or a later one is still this publication (#778).
it("rerenders current authority and completes recovery when only the shared context advances after the last route receipt", async () => {
  const renderedContexts = [];
  const changed = worker({ render: async content => {
    renderedContexts.push(content.target.contextRevision);
    await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 4 });
  } });
  const response = await changed.fetch(new Request(`${target.origin}/proof-page/`));
  expect(response.status).toBe(200);
  expect(renderedContexts).toEqual([3, 4]);
  expect(await response.text()).toBe("<!doctype html><html><body><h1>Published fixture</h1></body></html>");
  expect(response.headers.get("x-njpbs-content-source")).toBe("cms-page-no-build");
  expect(response.headers.get("x-njpbs-context-sha256")).toBe(context.publicContextDigest(4));
  expect(response.headers.get("x-njpbs-publication-operation")).toBe(operationId);
  expect(response.headers.get("x-njpbs-source-version")).toBe("7");
  await seed();
  const real = fetchPublic(worker());
  // Recovery reads the owned routes in parallel, and a context change between
  // them is a retry, so the context advances once every route has answered.
  const answered = new Set();
  await recover({ fetchPublic: async (url, options) => {
    const response = await real(url, options);
    answered.add(new URL(url).pathname);
    if (answered.size === state.ownedPaths.length) await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 4 });
    return response;
  } });
  expect((await queueRef().get()).data().status).toBe("success");
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().publicSourceVersion).toBe(7);
});
it("keeps every accepted Page route readable from Assets during an authority outage without completing the operation", async () => {
  const outage = worker({ getDecision: async () => { throw new Error("Private authority unavailable"); } });
  for (const path of state.ownedPaths) {
    for (const method of ["GET", "HEAD"]) {
      const response = await outage.fetch(new Request(`${target.origin}${path}`, { method }));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-njpbs-publication-refresh")).toBe("pending");
      expect(response.headers.get("x-njpbs-publication-operation")).toBeNull();
      expect(await response.text()).toBe(method === "HEAD" ? "" : "Static active Page fixture");
    }
  }
  // An injected clock passes the deadline at the first public read, after the claim. Runner speed cannot expire it first.
  let time = Date.now();
  const deadline = time + 2_000, read = fetchPublic(outage);
  await recover({ now: () => time, deadline, fetchPublic: async (url, options) => {
    time = deadline;
    return read(url, options);
  } });
  expect((await queueRef().get()).data()).toMatchObject({ status: "pending", attempts: 1 });
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().publicSourceVersion).toBeUndefined();
});
it("completes an original operation on a compatible release and current context without relabeling provenance", async () => {
  const successor = "b".repeat(40);
  await firestore.doc("system/publicDeployment").update({ activeCommitSha: successor });
  await firestore.doc(ownership.PAGE_CAPABILITY_PATH).update({ rendererSha: successor, generation: 3 });
  await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 4 });
  await recover({ fetchPublic: fetchPublic(worker({ rendererSha: successor })) });
  expect((await queueRef().get()).data()).toMatchObject({ status: "success", backgroundRuntime: { release: sha },
    publicReceipt: { rendererSha: successor, contextDigest: context.publicContextDigest(4) } });
  expect((await ownerRef().get()).data()).toEqual(state);
});
it("withdraws every canonical and retained path with invalid admission or a disabled serving capability", async () => {
  await seed(false);
  await firestore.doc("system/noBuildPostAdmission").delete();
  await firestore.doc(ownership.PAGE_CAPABILITY_PATH).update({ servingEnabled: false });
  await recover();
  expect((await queueRef().get()).data()).toMatchObject({ status: "success",
    publicReceipt: { admissionRevision: null, visible: false, routes: [{ status: 410 }, { status: 410 }] } });
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().publicSourceVersion).toBeNull();
});
it("does not complete a Page withdrawal until its exact durable marker has reached the reader", async () => {
  await seed(false);
  await recover({ proofWaitMs: 1_500, fetchPublic: fetchPublic(worker({ readWithdrawal: async () => null })) });
  expect((await queueRef().get()).data()).toMatchObject({ status: "pending", attempts: 1,
    lastFailure: { attempt: 1, reason: expect.stringMatching(/^Public Page receipt is unavailable: \/\S+ answered 410$/) } });
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().publicSourceVersion).toBeUndefined();
  await recover({ now: () => Date.now() + 120_000 });
  expect((await queueRef().get()).data().status).toBe("success");
});
it("reads a removed Page again after a 503, and finishes at the first check", async () => {
  await seed(false);
  const site = fetchPublic(worker());
  let slow = state.ownedPaths.length;
  await recover({ fetchPublic: async (url, options) => slow-- > 0 ? new Response(null, { status: 503 }) : site(url, options) });
  expect((await queueRef().get()).data()).toMatchObject({ status: "success", attempts: 1 });
});
it.each(["deploying", "mismatch", "missing claim", "timeout"])("a confirmed Page withdrawal cannot resurface during %s", async reason => {
  await seed(false);
  await recover();
  expect((await queueRef().get()).data().status).toBe("success");
  if (reason === "deploying") await firestore.doc("system/publicDeployment").update({ state: "deploying" });
  if (reason === "mismatch") await firestore.doc(ownership.PAGE_CAPABILITY_PATH).update({ rendererSha: "b".repeat(40) });
  if (reason === "missing claim") await ownership.pageRouteRef(firestore, state.ownedPaths[1]).delete();
  const instance = worker(reason === "timeout" ? { getDecision: async () => { throw new Error("RPC deadline"); } } : {});
  for (const path of state.ownedPaths) for (const method of ["GET", "HEAD"]) {
    expect(await absence.readPublicAbsence({ firestore, path })).toBe(true);
    const response = await instance.fetch(new Request(`${target.origin}${path}`, { method }));
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe(method === "HEAD" ? "" : "Page unavailable");
  }
});
it("serves a newer Page republish without deleting the durable withdrawal and never says gone in a later outage", async () => {
  await seed(false);
  const marker = { pageId, operationId, sourceVersion: 7, revision: 2, ownedPaths: state.ownedPaths, verifiedAt: 1234 };
  const published = { ...document.published, sourceVersion: 9 };
  await ownerRef().update({ visible: true, generation: 3, operationId: "B".repeat(20), sourceVersion: 9,
    snapshotDigest: ownership.digest(published) });
  await firestore.doc(`cmsPages/${pageId}`).update({ publiclyVisible: true, published, version: 10 });
  const instance = worker({ readWithdrawal: async () => marker });
  expect(await absence.readPublicAbsence({ firestore, path: "/proof-page/" })).toBe(false);
  expect((await instance.fetch(new Request(`${target.origin}/proof-page/`))).status).toBe(200);
  expect((await instance.fetch(new Request(`${target.origin}/old-proof/`))).status).toBe(308);
  await firestore.doc("system/publicDeployment").update({ state: "deploying" });
  expect((await instance.fetch(new Request(`${target.origin}/proof-page/`))).status).toBe(503);
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().title).toBe("Private later draft");
});
it("bounds failed attempts, and an authorized retry resumes only the exact original operation", async () => {
  for (let attempt = 0; attempt < 4; attempt++) await recover({ now: () => Date.now() + attempt * 600_000,
    proofWaitMs: 500, fetchPublic: async () => new Response(null, { status: 503 }) });
  expect((await queueRef().get()).data()).toMatchObject({ status: "failed", attempts: 4, nextAttemptAt: null });
  const request = { firestore, actor, retry: true, baseVersion: 8, changes: [{ collection: "cmsPages", id: pageId, sourceVersion: 7 }] };
  await expect(recovery.existingNoBuildPagePublication({ ...request, baseVersion: 7 })).rejects.toThrow("Publication changed");
  await expect(recovery.existingNoBuildPagePublication({ ...request, actor: { principal: { grants: [{ role: "contributor" }] } } })).rejects.toThrow("access");
  expect(await recovery.existingNoBuildPagePublication(request)).toMatchObject({ queueId: operationId, transport: "page-no-build-v1" });
  await recover();
  expect((await queueRef().get()).data().status).toBe("success");
  expect((await firestore.collection("cmsPublishQueue").get()).size).toBe(1);
});
it("keeps an expired final claim pending while a release holds its lease", async () => {
  await queueRef().update({ attempts: 4, claim: "expired-claim", nextAttemptAt: 0 });
  await firestore.doc("system/publicDeployment").update({ state: "deploying" });
  await recover();
  expect((await queueRef().get()).data()).toMatchObject({ status: "pending", attempts: 3, claim: null });
  await firestore.doc("system/publicDeployment").update({ state: "idle" });
  await recover({ now: () => Date.now() + 120_000 });
  expect((await queueRef().get()).data().status).toBe("success");
});
it("routes accepted Page events through the existing independent confirmation trigger", async () => {
  const handler = confirmation.createNoBuildPostConfirmationHandler({ firestore, readback: () => ({ target, headers }), fetchPublic: fetchPublic(worker()) });
  await handler({ params: { queueId: operationId }, data: { after: { data: () => ({ transport: "page-no-build-v1", status: "pending", nextAttemptAt: 0 }) } } });
  expect((await queueRef().get()).data().status).toBe("success");
});
it("fails closed on a missing retained claim and releases only authoritative unowned paths to Assets", async () => {
  await ownership.pageRouteRef(firestore, "/old-proof/").delete();
  const instance = worker();
  expect(await (await instance.fetch(new Request(`${target.origin}/old-proof/`))).text()).toBe("Static active Page fixture");
  expect(await instance.fetch(new Request(`${target.origin}/unowned-page/`))).toBeNull();
});
it("a corrupt Page owner or queue cannot starve another accepted Page's minute recovery", async () => {
  await firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/contact`).set({ schemaVersion: 9, pageId: "contact", operationId: "C".repeat(20) });
  await recovery.recoverNoBuildPageDetail({ firestore, target, headers, fetchPublic: fetchPublic(worker()) });
  expect((await queueRef().get()).data().status).toBe("success");
});

async function seedHomeRefresh(custom = false) {
  const homeOperationId = "H".repeat(20), postOperationId = "P".repeat(20), postId = "withdrawn-post";
  const published = pageDocument("home").published;
  if (custom) Object.assign(published.metadata, { contentLinkMode: "custom", contentLinkUrl: "https://example.test/election-results" });
  const homeRefresh = { schemaVersion: 1, revision: 1, status: "pending", postId,
    sourceVersion: 4, sourceOperationId: postOperationId, taskPath: `cmsPublishQueue/${postOperationId}/homePageRefresh/home` };
  const homeState = { ...state, pageId: "home", path: "/", ownedPaths: ["/", "/_home-sources.json"], operationId: homeOperationId,
    sourceVersion: published.sourceVersion,
    snapshotDigest: ownership.digest(published), homeRefresh,
    ...(custom ? { contentRedirectUrl: "https://example.test/election-results" } : {}) };
  const batch = firestore.batch();
  batch.set(firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/home`), homeState);
  batch.set(firestore.doc("cmsPages/home"), { version: 8, title: "Private Home draft", publiclyVisible: true,
    status: "draft", published, publishBuildPending: true, publishBuildQueueId: homeOperationId });
  const { servingEnabled, runtime, homeRefresh: dirty, ...operation } = homeState;
  batch.set(firestore.doc(`cmsPublishQueue/${homeOperationId}`), { transport: "page-no-build-v1", status: "pending",
    noBuildPage: operation, backgroundRuntime: runtime, changes: [{ collection: "cmsPages", id: "home", sourceVersion: published.sourceVersion }],
    attempts: 0, nextAttemptAt: 0, claim: null });
  batch.set(firestore.doc("cmsBackgroundOutputs/home"), { schemaVersion: 1, owner: "page-no-build-v1", pageId: "home",
    ownerPath: `${ownership.PAGE_OWNER_COLLECTION}/home`, operationId: homeOperationId, retainedSource: null });
  for (const path of homeState.ownedPaths) batch.set(ownership.pageRouteRef(firestore, path), { schemaVersion: 1, pageId: "home", path });
  batch.set(firestore.doc(homeRefresh.taskPath), { schemaVersion: 1, owner: "page-no-build-v1", status: "pending", revision: 1,
    runtime,
    input: { homeOperationId, homeSourceVersion: published.sourceVersion, postId, sourceOperationId: postOperationId, sourceVersion: 4, visible: false } });
  batch.set(firestore.doc(`cmsPosts/${postId}`), { publiclyVisible: false, published: { sourceVersion: 4, metadata: { type: "post", slug: "withdrawn-post" }, blocks: [] } });
  batch.set(firestore.doc(`${postOwnership.OWNER_COLLECTION}/${postId}`), { schemaVersion: 1, postId, rendererSha: sha,
    servingEnabled: true, generation: 2, operationId: postOperationId, sourceVersion: 4, visible: false,
    slug: "withdrawn-post", ownedSlugs: ["withdrawn-post"], runtime: { owner: "cloudflare", release: sha } });
  batch.set(firestore.doc(`cmsPublishQueue/${postOperationId}`), { transport: "post-no-build-v1", status: "success",
    noBuildPost: { postId, operationId: postOperationId, sourceVersion: 4, visible: false } });
  await batch.commit();
  homeCodeFixture = await schedulePacketFixture({ firestore, rendererSha: sha, boundary: pageStorageBoundary,
    includeHomeSources: true, attachExternalInputs: false });
  const sources = homeCodeFixture.homeSources;
  const fetchAsset = async request => Response.json(request.url.endsWith("/_publication.json")
    ? { schemaVersion: 1, ...sources.publication } : sources);
  return { homeState, fetchAsset, postId, postOperationId };
}
it.each([["active", "a", 2, "b", 2], ["candidate", "b", 3, "b", 3], ["same-commit candidate", "a", 3, "a", 2]])("serves every published Page to the %s renderer while a release holds its lease", async (_name, letter, generation, candidateLetter, pageGeneration) => {
  const rendererSha = letter.repeat(40), candidateSha = candidateLetter.repeat(40);
  await seedHomeRefresh();
  scheduleFixture = await schedulePacketFixture({ firestore, rendererSha, generation, boundary: pageStorageBoundary, includeHomeSources: true });
  const image = { source: "upload", lifecycle: "active", kind: "image", url: "https://media.njpbs.org/cms-media/page-image/fixture.webp",
    altText: "Page image fixture", mimeType: "image/webp", width: 640, height: 360 };
  await firestore.doc("media_assets/page-image").set(image);
  await firestore.doc("media_assets_public/page-image").set(JSON.parse(JSON.stringify(require("../../functions/lib/media-contract.js").mediaProjection(image))));
  for (const id of ["about", "contact"]) await firestore.doc(`cmsPages/${id}`).set(pageDocument(id));
  // Only the candidate's own record names its capability before settlement.
  await firestore.doc(ownership.PAGE_CAPABILITY_PATH).set({ schemaVersion: 1, rendererSha: sha, servingEnabled: true, generation: 2 });
  await firestore.doc("system/publicDeployment/buildBatches/release/candidates/worker").set({ commitSha: candidateSha, generation: 3,
    workerVersionId: "candidate-version", noBuildPage: { schemaVersion: 1, rendererSha: candidateSha, enabled: true, authoritative: true } });
  await firestore.doc("system/publicDeployment").update({ mediaLifecycleReady: true, state: "deploying", leaseToken: "lease-fixture",
    leaseAcquiredAt: Timestamp.now(), lastReservedGeneration: 3, newestEligibleGeneration: 3, newestEligibleBuildBatchId: "release",
    candidateGeneration: 3, candidateBuildBatchId: "release", candidateCommitSha: candidateSha,
    predecessorGeneration: 2, predecessorDeploymentId: "fixture", predecessorCommitSha: sha });
  const title = content => `<!doctype html><html><body>${content.pages[0]?.title ?? content.target.pagePath}</body></html>`;
  const instance = worker({ rendererSha, pageHtml: title, contextHtml: title });
  const served = {};
  for (const path of ["/proof-page/", "/about/", "/contact/", "/schedule/", "/live/", "/"]) {
    const response = await instance.fetch(new Request(`${target.origin}${path}`));
    served[path] = [response.status, response.headers.get("x-njpbs-content-source"), response.headers.get("x-njpbs-code-generation")];
    if (["/about/", "/contact/"].includes(path)) expect(await response.text()).toContain("Published Page & context");
  }
  // Only Schedule and Live have a CODE receipt that separates two releases of one commit.
  const context = [200, "cms-page-context", String(pageGeneration)], owned = [200, "cms-page-no-build", String(pageGeneration)];
  const schedule = [200, "cms-page-context", String(generation)];
  expect(served).toEqual({ "/proof-page/": owned, "/": owned,
    "/about/": context, "/contact/": context, "/schedule/": schedule, "/live/": schedule });
  // A lease does not stop confirmation for the active commit; a candidate commit waits for settle.
  await recover({ fetchPublic: fetchPublic(instance) });
  expect((await queueRef().get()).data()).toMatchObject(rendererSha === sha ? { status: "success" }
    : { status: "pending", attempts: 0, claim: null }); // The candidate's read spends no attempt.
});
it.each(["Page", "Home"])("exhausts an interrupted final %s confirmation through minute recovery", async family => {
  const home = family === "Home" ? await seedHomeRefresh() : null;
  const ref = home ? firestore.doc(home.homeState.homeRefresh.taskPath) : queueRef();
  await ref.update({ attempts: 3, nextAttemptAt: 0 });
  const fetchPublic = vi.fn(async () => { throw new Error("No IO after crash"); });
  const options = { firestore: interruptConfirmation(firestore, ref), target, headers, fetchPublic, now: () => 1_000 };
  await expect(home ? recovery.recoverNoBuildHomeRefresh(options) : recover(options))
    .rejects.toThrow("Process lost after final confirmation claim");
  expect((await ref.get()).data()).toMatchObject({ status: "pending", attempts: 4, claim: expect.any(String), nextAttemptAt: 61_000 });
  const claimed = (await ref.get()).data();
  await recovery.recoverNoBuildPageDetail({ firestore, target, headers, fetchPublic, proofWaitMs: 500, now: () => 60_999 });
  expect((await ref.get()).data()).toEqual(claimed);
  const sourceField = home ? "input.sourceVersion" : "noBuildPage.sourceVersion";
  await ref.update({ [sourceField]: 99 });
  const mismatched = (await ref.get()).data();
  await recovery.recoverNoBuildPageDetail({ firestore, target, headers, fetchPublic, proofWaitMs: 500, now: () => 61_000 });
  expect((await ref.get()).data()).toEqual(mismatched);
  await ref.update({ [sourceField]: home ? 4 : 7 });
  await recovery.recoverNoBuildPageDetail({ firestore, target, headers, fetchPublic, proofWaitMs: 500, now: () => 61_000 });
  expect((await ref.get()).data()).toMatchObject({ status: "failed", attempts: 4, claim: null, nextAttemptAt: null });
  if (home) expect((await firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/home`).get()).data().homeRefresh.status).toBe("pending");
  else expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().publishBuildPending).toBe(true);
  // The Home sweep also checks its independently owned public catalog.
  if (!home) expect(fetchPublic).not.toHaveBeenCalled();
  const failed = (await ref.get()).data();
  await recovery.recoverNoBuildPageDetail({ firestore, target, headers, fetchPublic, proofWaitMs: 500, now: () => 121_000 });
  expect((await ref.get()).data()).toEqual(failed);
  if (home) {
    await homeConfirmation.retryNoBuildHomePostRefresh({ firestore, postId: home.postId,
      sourceOperationId: home.postOperationId, sourceVersion: 4 });
    expect((await ref.get()).data()).toMatchObject({ status: "pending", attempts: 0, claim: null, nextAttemptAt: 0 });
    await recovery.recoverNoBuildHomeRefresh({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request,
      fetchPublic: (url, options) => worker({ fetchAsset: home.fetchAsset }).fetch(new Request(url, options)) });
    expect((await ref.get()).data()).toMatchObject({ status: "verified", attempts: 1, claim: null });
  } else {
    expect((await checkAgain({ ...NO_PROOF_WAIT, fetchPublic })).body.outcome).toBe("failed");
    await recovery.existingNoBuildPagePublication({ firestore, actor, retry: true, baseVersion: 8,
      changes: [{ collection: "cmsPages", id: pageId, sourceVersion: 7 }] });
    expect((await ref.get()).data()).toMatchObject({ status: "pending", attempts: 0, claim: null, nextAttemptAt: 0 });
    await recover();
    expect((await ref.get()).data()).toMatchObject({ status: "success", attempts: 1, claim: null });
  }
});
it("starts the Home check with the Post that changed Home, and waits for the right Home", async () => {
  const home = await seedHomeRefresh();
  const homeWorker = worker({ fetchAsset: home.fetchAsset });
  await recovery.recoverNoBuildPageDetail({ firestore, operationId: home.homeState.operationId, target, headers,
    currentCodeRequest: homeCodeFixture.request, fetchPublic: fetchPublic(homeWorker) });
  const task = firestore.doc(home.homeState.homeRefresh.taskPath);
  let slow = 2;
  const handler = confirmation.createNoBuildPostConfirmationHandler({ firestore,
    config: () => ({ zoneId: "f".repeat(32), token: "fixture-purge-token" }), fetchPurge: async () => Response.json({ success: true }),
    readback: () => ({ target, headers }), currentCodeRequest: homeCodeFixture.request,
    fetchPublic: async (url, options) => new URL(url).pathname === "/" && slow-- > 0
      ? new Response(null, { status: 503 }) : homeWorker.fetch(new Request(url, options)) });
  await handler({ params: { queueId: home.postOperationId }, data: { after: { data: () => ({
    transport: "post-no-build-v1", status: "pending", nextAttemptAt: 0 }) } } });
  expect((await task.get()).data()).toMatchObject({ status: "verified", attempts: 1, claim: null });
  expect(slow).toBeLessThan(0);
});
it("proves the first Home root/catalog from sealed Assets and settles only the exact Post refresh", async () => {
  const home = await seedHomeRefresh();
  const fetch = fetchPublic(worker({ fetchAsset: home.fetchAsset }));
  await recovery.recoverNoBuildPageDetail({ firestore, operationId: home.homeState.operationId, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: fetch });
  expect((await firestore.doc(`cmsPublishQueue/${home.homeState.operationId}`).get()).data().status).toBe("success");
  const catalog = (await firestore.doc(`cmsHomeSourceCatalogs/${home.homeState.operationId}`).get()).data();
  expect(catalog.page).toMatchObject({ operationId: home.homeState.operationId, contextRevision: 3, homeRefreshRevision: 1 });
  expect((await firestore.doc(`cmsPublishQueue/${home.homeState.operationId}`).get()).data().publicReceipt.homeCatalog).toBeUndefined();
  await recovery.recoverNoBuildHomeRefresh({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: fetch });
  const task = (await firestore.doc(home.homeState.homeRefresh.taskPath).get()).data();
  expect(task).toMatchObject({ status: "verified", attempts: 1, claim: null, publicReceipt: {
    homeRefreshRevision: 1, routes: [{ path: "/", status: 200 }, { path: "/_home-sources.json", status: 200 }] } });
  expect(await homeConfirmation.readConfirmedHomePostRefresh({ firestore, postId: home.postId,
    sourceOperationId: home.postOperationId, sourceVersion: 4 })).toMatchObject({ confirmed: true, revision: 1 });
  await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 4 });
  expect(await homeConfirmation.readConfirmedHomePostRefresh({ firestore, postId: home.postId,
    sourceOperationId: home.postOperationId, sourceVersion: 4 })).toMatchObject({ confirmed: false });
});
it.each(["matching", "destination", "root status", "catalog digest"])("binds linked Home withdrawal and refresh proofs: %s", async fault => {
  const home = await seedHomeRefresh(true);
  const fetch = fetchPublic(worker({ fetchAsset: home.fetchAsset }));
  await recovery.recoverNoBuildPageDetail({ firestore, operationId: home.homeState.operationId, target, headers,
    currentCodeRequest: homeCodeFixture.request, fetchPublic: fetch });
  await recovery.recoverNoBuildHomeRefresh({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: fetch });
  const homeQueue = firestore.doc(`cmsPublishQueue/${home.homeState.operationId}`);
  const refreshTask = firestore.doc(home.homeState.homeRefresh.taskPath);
  for (const ref of [homeQueue, refreshTask]) {
    const stored = (await ref.get()).data();
    expect(stored.publicReceipt.routes).toMatchObject([
      { path: "/", status: 302, htmlDigest: null, location: "https://example.test/election-results" },
      { path: "/_home-sources.json", status: 200, htmlDigest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]);
    if (fault === "destination") stored.publicReceipt.routes[0].location = "https://example.test/wrong";
    if (fault === "root status") Object.assign(stored.publicReceipt.routes[0], { status: 200, htmlDigest: "e".repeat(64) });
    if (fault === "catalog digest") stored.publicReceipt.routes[1].htmlDigest = null;
    if (fault !== "matching") await ref.update({ publicReceipt: stored.publicReceipt });
  }
  expect(await homeConfirmation.readConfirmedHomePostRefresh({ firestore, postId: home.postId,
    sourceOperationId: home.postOperationId, sourceVersion: 4 })).toMatchObject({ confirmed: fault === "matching" });
  const proof = await firestore.runTransaction(transaction => homeWithdrawal.readPageHomeWithdrawal({ firestore, transaction,
    accepted: { state: { postId: home.postId, operationId: home.postOperationId, sourceVersion: 4 },
      queue: {}, queueRef: firestore.doc(`cmsPublishQueue/${home.postOperationId}`) } }));
  expect(proof.proof).toEqual(fault === "matching" ? { digest: expect.stringMatching(/^[a-f0-9]{64}$/), withdrawalRevision: 0 } : null);
});
// A cold public read (#1097) is bounded only by the wake deadline. Proving that once took a real
// 10.5-second wait. Instead, run the call on a clock that moves with real time and jump it
// 10.5 seconds while the read is held, so every guard armed by the code under test, including
// AbortSignal.timeout, fires as it would after that wait (#1081).
async function withColdReads(work) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], shouldAdvanceTime: true });
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return controller.signal;
  });
  try {
    return await work(() => vi.advanceTimersByTimeAsync(10_500));
  } finally { timeout.mockRestore(); vi.useRealTimers(); }
}
it("waits past 10 seconds for a cold Home read when it repairs the Home catalog (#1097)", async () => {
  const home = await seedHomeRefresh();
  const read = fetchPublic(worker({ fetchAsset: home.fetchAsset }));
  await recovery.recoverNoBuildPageDetail({ firestore, operationId: home.homeState.operationId, target, headers,
    currentCodeRequest: homeCodeFixture.request, fetchPublic: read });
  await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 4 });
  let first = true;
  // A purged Home renders cold; its first read used to exceed the 10-second read limit.
  await withColdReads(async elapse => {
    const cold = async (url, options) => {
      if (first) { first = false; await elapse(); options?.signal?.throwIfAborted(); }
      return read(url, options);
    };
    await recovery.recoverNoBuildHomeCatalog({ firestore, target, headers, fetchPublic: cold });
  });
  expect(first).toBe(false);
  expect((await firestore.doc(`cmsHomeSourceCatalogs/${home.homeState.operationId}`).get()).data().page.contextRevision).toBe(4);
});
it("keeps the transferred Home catalog seal stable across request clocks and admits its proved selection receipt", async () => {
  const home = await seedHomeRefresh();
  const read = now => worker({ fetchAsset: home.fetchAsset, now: () => new Date(now) }).fetch(new Request(`${target.origin}/_home-sources.json`));
  const first = await (await read("2026-10-12T12:00:00.000Z")).json();
  const second = await (await read("2026-10-12T13:00:00.000Z")).json();
  expect(second.editorial).toEqual(first.editorial);
  await recovery.recoverNoBuildPageDetail({ firestore, operationId: home.homeState.operationId, target, headers, currentCodeRequest: homeCodeFixture.request,
    fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })) });
  const row = (await firestore.doc(`cmsHomeSourceCatalogs/${home.homeState.operationId}`).get()).data();
  expect(row.receipt).toEqual(first.editorial.receipt);
  const block = { id: "selected", type: "content_shelf", section: "home-posts",
    data: { source: "station_posts", moreHref: "/posts/", itemLimit: 4, selectedIds: [], selectionReceipt: row.receipt } };
  await firestore.runTransaction(transaction => homeSelection.verifyHomeSelections({ firestore, transaction, blocks: [block] }));
  await expect(firestore.runTransaction(transaction => homeSelection.verifyHomeSelections({ firestore, transaction,
    blocks: [{ ...block, data: { ...block.data, selectedIds: ["unpublished-card"] } }] }))).rejects.toThrow();
  await recovery.recoverNoBuildHomeRefresh({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })) });
  const homeQueue = (await firestore.doc(`cmsPublishQueue/${home.homeState.operationId}`).get()).data();
  await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 4 });
  const handler = confirmation.createNoBuildPostConfirmationHandler({ firestore, readback: () => ({ target, headers }),
    fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })) });
  await handler({ data: { after: { data: () => ({ transport: "public-context-no-build-v1", status: "pending" }) } } });
  expect((await firestore.doc(`cmsHomeSourceCatalogs/${home.homeState.operationId}`).get()).data().page.contextRevision).toBe(4);
  expect((await firestore.doc(`cmsPublishQueue/${home.homeState.operationId}`).get()).data()).toEqual(homeQueue);
  await queueRef().update({ status: "success" });
  await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 5 });
  await recovery.recoverNoBuildPageDetail({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })) });
  expect((await firestore.doc(`cmsHomeSourceCatalogs/${home.homeState.operationId}`).get()).data().page.contextRevision).toBe(5);
  expect((await firestore.doc(`cmsPublishQueue/${home.homeState.operationId}`).get()).data()).toEqual(homeQueue);
});
it("a lost Home response retains the task and an exact retry cannot clear an uncertain claim", async () => {
  const home = await seedHomeRefresh();
  await recovery.recoverNoBuildHomeRefresh({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request, ...NO_PROOF_WAIT,
    fetchPublic: async () => { throw new Error("Lost Home response"); } });
  const taskRef = firestore.doc(home.homeState.homeRefresh.taskPath);
  expect((await taskRef.get()).data()).toMatchObject({ status: "pending", attempts: 1, claim: null });
  await taskRef.update({ status: "failed", attempts: 4, nextAttemptAt: null, claim: "uncertain" });
  const retry = { firestore, postId: home.postId, sourceOperationId: home.postOperationId, sourceVersion: 4 };
  await homeConfirmation.retryNoBuildHomePostRefresh(retry);
  expect((await taskRef.get()).data().claim).toBe("uncertain");
  await taskRef.update({ claim: null });
  await homeConfirmation.retryNoBuildHomePostRefresh(retry);
  expect((await taskRef.get()).data()).toMatchObject({ status: "pending", attempts: 0, nextAttemptAt: 0 });
  await recovery.recoverNoBuildHomeRefresh({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })) });
  expect((await taskRef.get()).data().status).toBe("verified");
});
it("the authorized Post retry resumes a failed Home refresh without replacing either operation", async () => {
  const home = await seedHomeRefresh();
  const postRef = firestore.doc(`cmsPosts/${home.postId}`);
  const postQueueRef = firestore.doc(`cmsPublishQueue/${home.postOperationId}`);
  const taskRef = firestore.doc(home.homeState.homeRefresh.taskPath);
  await postRef.update({ publiclyVisible: true, section: "about", version: 8 });
  await firestore.doc(`${postOwnership.OWNER_COLLECTION}/${home.postId}`).update({ visible: true });
  await postQueueRef.update({ "noBuildPost.visible": true, status: "failed", attempts: 4, nextAttemptAt: null });
  await taskRef.update({ "input.visible": true, status: "failed", attempts: 4, nextAttemptAt: null, claim: "uncertain" });
  const before = (await firestore.collection("cmsPublishQueue").get()).size;
  async function retry(principal = actor, sourceVersion = 4) {
    const handler = publishEndpoint.createCmsPublishHandler({ firestore, requirePrincipalFn: async () => principal,
      log: { info() {}, warn() {}, error() {} } });
    const response = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ method: "POST", body: { retry: true, baseVersion: 8,
      changes: [{ collection: "cmsPosts", id: home.postId, sourceVersion }] } }, response);
    return response;
  }
  expect((await retry({ uid: "other", principal: { grants: [{ role: "contributor", sections: ["about"] }] } })).code).toBe(403);
  expect((await taskRef.get()).data()).toMatchObject({ status: "failed", attempts: 4, claim: "uncertain" });
  expect((await retry(actor, 5)).code).toBe(409);
  expect((await taskRef.get()).data()).toMatchObject({ status: "failed", attempts: 4, claim: "uncertain" });
  expect((await retry()).code).toBe(200);
  expect((await taskRef.get()).data()).toMatchObject({ status: "failed", attempts: 4, claim: "uncertain" });
  await postQueueRef.update({ status: "failed", attempts: 4, nextAttemptAt: null });
  await taskRef.update({ claim: null });
  const response = await retry();
  expect(response.code).toBe(200);
  expect(response.body).toMatchObject({ queueId: home.postOperationId, transport: "post-no-build-v1" });
  expect((await taskRef.get()).data()).toMatchObject({ status: "pending", attempts: 0, nextAttemptAt: 0, claim: null });
  expect((await postQueueRef.get()).data()).toMatchObject({ status: "pending", attempts: 0, nextAttemptAt: 0 });
  expect((await firestore.collection("cmsPublishQueue").get()).size).toBe(before);
  expect((await firestore.doc("cmsPages/home").get()).data().title).toBe("Private Home draft");
});
it.each(["shared edit", "newer Home refresh", "Home source", "Post source"])("saves no Home result when a source changes after the check read it: %s", async change => {
  const home = await seedHomeRefresh();
  const edit = {
    "shared edit": () => firestore.doc("system/publicDeployment/contexts/public").update({ revision: FieldValue.increment(1) }),
    "newer Home refresh": () => ownerHome().update({ "homeRefresh.revision": 2 }),
    "Home source": () => firestore.doc("cmsPages/home").update({ "published.sourceVersion": FieldValue.increment(1) }),
    "Post source": () => firestore.doc(`cmsPosts/${home.postId}`).update({ "published.sourceVersion": 5 }),
  }[change];
  const ownerHome = () => firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/home`);
  let writes = 0;
  const during = new Proxy(firestore, { get(client, key) {
    const value = Reflect.get(client, key);
    if (key !== "runTransaction") return typeof value === "function" ? value.bind(client) : value;
    return async (work, options) => {
      // The first transaction that can write claims the check. The second one saves its result.
      if (!options?.readOnly && ++writes === 2) await edit();
      return client.runTransaction(work, options);
    };
  } });
  await recovery.recoverNoBuildHomeRefresh({ firestore: during, target, headers, currentCodeRequest: homeCodeFixture.request,
    fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })) });
  expect((await firestore.doc(home.homeState.homeRefresh.taskPath).get()).data()).toMatchObject({ status: "pending", claim: null, attempts: 1 });
  expect((await ownerHome().get()).data().homeRefresh.status).toBe("pending");
  expect((await firestore.doc(`cmsHomeSourceCatalogs/${home.homeState.operationId}`).get()).exists).toBe(false);
});
it.each(["exact", "github", "github-foreign", "not-success", "changed-member", "missing-member", "settled-subset",
  "mixed-case", "punctuation", "github-mixed-case", "github-punctuation", "unsorted", "duplicate"])("proves a grouped serializer Home refresh only against its complete settled Post set: %s", async variant => {
  const home = await seedHomeRefresh();
  const serializerId = "S".repeat(20);
  const sourceTransport = variant.startsWith("github") ? "github" : "serializer";
  const taskPath = `cmsPublishQueue/${serializerId}/homePageRefresh/home`;
  const ids = variant.endsWith("mixed-case") ? ["Bx", "ax"] : variant.endsWith("punctuation") ? ["0x", "_x"] :
    variant === "unsorted" ? ["ax", "Bx"] : variant === "duplicate" ? ["post-a", "post-a"] : ["post-a", "post-b"];
  const changes = ids.map(postId => ({ postId, sourceVersion: 4, visible: false }));
  const batch = firestore.batch();
  for (const change of changes) batch.set(firestore.doc(`cmsPosts/${change.postId}`), {
    publiclyVisible: false, status: "draft", published: { sourceVersion: 4, blocks: [], metadata: { type: "post", slug: `grouped-post-${changes.indexOf(change)}` } },
    publicSourceVersion: null, publishBuildPending: false, publishBuildQueueId: null,
    publishBuildSettlement: { status: "success", sourceVersion: 4, operation: "withdraw" } });
  batch.set(firestore.doc(`cmsPublishQueue/${serializerId}`), { transport: sourceTransport, status: variant === "not-success" ? "public_unconfirmed" : "success",
    ...(sourceTransport === "github" ? { transport: "github", runtime: { owner: variant === "github-foreign" ? "node-compute" : "cloudflare", release: sha } } : {}),
    changes: changes.map(change => ({ collection: "cmsPosts", id: change.postId, sourceVersion: 4, operation: "withdraw" })) });
  batch.set(firestore.doc(taskPath), { schemaVersion: 1, owner: "page-no-build-v1", status: "pending", revision: 2,
    input: { sourceTransport, sourceOperationId: serializerId,
      postChanges: ["missing-member", "settled-subset"].includes(variant) ? changes.slice(0, 1) : changes,
      homeOperationId: home.homeState.operationId, homeSourceVersion: home.homeState.sourceVersion } });
  batch.update(firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/home`), { homeRefresh: {
    schemaVersion: 1, revision: 2, status: "pending", sourceOperationId: serializerId, sourceTransport,
    postChanges: variant === "settled-subset" ? changes.slice(0, 1) : changes, taskPath } });
  await batch.commit();
  if (variant === "changed-member") await firestore.doc("cmsPosts/post-b").update({ "published.sourceVersion": 5 });
  if (variant === "settled-subset") await firestore.doc("cmsPosts/post-b").update({ publishBuildPending: true, publishBuildQueueId: "new-owner", publishBuildSettlement: { status: "failed", sourceVersion: 4, operation: "withdraw" } });
  const proof = recovery.recoverNoBuildHomeRefresh({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })) });
  if (["missing-member", "unsorted", "duplicate"].includes(variant)) await expect(proof).rejects.toThrow();
  else await proof;
  const confirmed = ["exact", "github", "settled-subset", "mixed-case", "punctuation", "github-mixed-case", "github-punctuation"].includes(variant);
  expect((await firestore.doc(taskPath).get()).data().status).toBe(confirmed ? "verified" : "pending");
  if (confirmed) {
    expect(await homeConfirmation.readConfirmedHomePostRefresh({ firestore, postId: home.postId,
      sourceOperationId: home.postOperationId, sourceVersion: 4 })).toMatchObject({ confirmed: true, revision: 2 });
    expect((await firestore.doc(`cmsPublishQueue/${serializerId}`).get()).data().status).toBe("success");
  }
});
it("uses a later complete Home publication when its inherited verified refresh belongs to the previous owner", async () => {
  const home = await seedHomeRefresh();
  const publicFetch = fetchPublic(worker({ fetchAsset: home.fetchAsset }));
  await recovery.recoverNoBuildHomeRefresh({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: publicFetch });
  const taskBefore = (await firestore.doc(home.homeState.homeRefresh.taskPath).get()).data();
  const ref = firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/home`);
  const old = (await ref.get()).data();
  const newOperationId = "R".repeat(20);
  const source = (await firestore.doc("cmsPages/home").get()).data();
  source.version = 9; source.published.sourceVersion = 8;
  const next = { ...old, operationId: newOperationId, sourceVersion: 8, snapshotDigest: ownership.digest(source.published),
    contextRevision: 4, contextDigest: context.publicContextDigest(4) };
  await ref.set(next);
  await firestore.doc("cmsBackgroundOutputs/home").update({ operationId: newOperationId });
  await firestore.doc("cmsPages/home").set({ ...source, publishBuildQueueId: newOperationId, publishBuildPending: true });
  await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 4 });
  const { homeRefresh, runtime, servingEnabled, ...operation } = next;
  await firestore.doc(`cmsPublishQueue/${newOperationId}`).set({ status: "pending", transport: "page-no-build-v1",
    noBuildPage: operation, backgroundRuntime: runtime, attempts: 0, nextAttemptAt: 0,
    changes: [{ collection: "cmsPages", id: "home", sourceVersion: 8 }] });
  const read = () => homeConfirmation.readConfirmedHomePostRefresh({ firestore, postId: home.postId,
    sourceOperationId: home.postOperationId, sourceVersion: 4 });
  expect(await read()).toMatchObject({ confirmed: false });
  await homeConfirmation.retryNoBuildHomePostRefresh({ firestore, postId: home.postId,
    sourceOperationId: home.postOperationId, sourceVersion: 4 });
  expect((await firestore.doc(home.homeState.homeRefresh.taskPath).get()).data()).toEqual(taskBefore);
  await recovery.recoverNoBuildPageDetail({ firestore, operationId: newOperationId, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: publicFetch });
  expect(await read()).toMatchObject({ confirmed: true, revision: 1 });
  expect((await firestore.doc(home.homeState.homeRefresh.taskPath).get()).data()).toEqual(taskBefore);
});
it("lets a later complete Home refresh prove an earlier bulk removal without relabeling its source", async () => {
  const home = await seedHomeRefresh();
  const secondPostId = "second-withdrawn", secondOperationId = "B".repeat(20);
  const currentRef = firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/home`);
  const nextSignal = { ...home.homeState.homeRefresh, revision: 2, sourceOperationId: secondOperationId,
    postId: secondPostId, taskPath: `cmsPublishQueue/${secondOperationId}/homePageRefresh/home` };
  await currentRef.update({ homeRefresh: nextSignal });
  await firestore.doc(nextSignal.taskPath).set({ schemaVersion: 1, owner: "page-no-build-v1", status: "pending", revision: 2,
    input: { homeOperationId: home.homeState.operationId, homeSourceVersion: home.homeState.sourceVersion,
      sourceOperationId: secondOperationId, postId: secondPostId, sourceVersion: 4, visible: false } });
  const post = (await firestore.doc(`cmsPosts/${home.postId}`).get()).data();
  const owner = (await firestore.doc(`${postOwnership.OWNER_COLLECTION}/${home.postId}`).get()).data();
  await firestore.doc(`cmsPosts/${secondPostId}`).set(post);
  await firestore.doc(`${postOwnership.OWNER_COLLECTION}/${secondPostId}`).set({ ...owner, postId: secondPostId, operationId: secondOperationId });
  await firestore.doc(`cmsPublishQueue/${secondOperationId}`).set({ transport: "post-no-build-v1", status: "success",
    noBuildPost: { postId: secondPostId, operationId: secondOperationId, sourceVersion: 4, visible: false } });
  const read = () => homeConfirmation.readConfirmedHomePostRefresh({ firestore, postId: home.postId,
    sourceOperationId: home.postOperationId, sourceVersion: 4 });
  expect(await read()).toMatchObject({ confirmed: false, status: "pending", revision: 2 });
  await recovery.recoverNoBuildHomeRefresh({ firestore, target, headers, currentCodeRequest: homeCodeFixture.request, fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })) });
  expect(await read()).toMatchObject({ confirmed: true, revision: 2 });
  expect((await firestore.doc(home.homeState.homeRefresh.taskPath).get()).data().status).toBe("pending");
  expect((await firestore.doc(`cmsPublishQueue/${home.postOperationId}`).get()).data().noBuildPost.operationId).toBe(home.postOperationId);
});
it("serves unowned committed frames and Home catalog with context authority, without editorial receipts", async () => {
  const sources = retainedHomeSources(sha);
  sources.publication.generation = 2; sources.editorial.receipt.generation = 2;
  const instance = worker({ fetchAsset: async request => Response.json(request.url.endsWith("/_publication.json")
    ? { schemaVersion: 1, ...sources.publication } : sources) });
  const baseline = homeSelection.sealHomeCatalog(sources.editorial.catalog, sources.publication);
  await firestore.doc(`cmsHomeSourceCatalogs/${sources.publication.buildBatchId}`).set(baseline);
  for (const path of ["/contact/", "/donate/", "/"]) {
    const reply = await serving.readNoBuildPageDecision({ firestore, path, rendererSha: sha });
    expect(reply.contextReceipt).toMatchObject({ source: "site", rendererSha: sha, contextRevision: 3 });
    expect(reply.receipt).toBeUndefined();
    const response = await instance.fetch(new Request(`${target.origin}${path}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-njpbs-publication-operation")).toBeNull();
    expect(response.headers.get("x-njpbs-source-version")).toBeNull();
    const receipt = await settingsConfirmation.readContextReceipt({ path, decision: {
      kind: reply.kind, receipt: reply.contextReceipt }, target, headers,
      fetchPublic: fetchPublic(instance) });
    expect(receipt.bodyDigest).toMatch(/^[a-f0-9]{64}$/);
  }
  const catalogResponse = await instance.fetch(new Request(`${target.origin}/_home-sources.json`));
  expect(catalogResponse.headers.get("x-njpbs-content-source")).toBe("assets");
  expect((await catalogResponse.json()).editorial).toEqual(baseline);
  expect((await firestore.doc(`cmsHomeSourceCatalogs/${sources.publication.buildBatchId}`).get()).data()).toEqual(baseline);
  const alias = await instance.fetch(new Request(`${target.origin}/public-meetings/`));
  expect(alias.status).toBe(308); expect(alias.headers.get("location")).toBe("/meeting-notices/");
  for (const path of ["/schedule/", "/live/"]) {
    const fallback = await instance.fetch(new Request(`${target.origin}${path}`));
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("x-njpbs-content-source")).toBe("assets");
    expect(fallback.headers.get("x-njpbs-publication-operation")).toBeNull();
  }
  const reply = await serving.readNoBuildPageDecision({ firestore, path: "/contact/", rendererSha: sha });
  await expect(settingsConfirmation.readContextReceipt({ path: "/contact/", decision: { kind: reply.kind, receipt: reply.contextReceipt },
    target, headers, fetchPublic: async () => new Response("<!doctype html><html></html>", { headers: {
      "x-njpbs-content-source": "cms-page-context", "x-njpbs-renderer-sha": sha,
      "x-njpbs-context-sha256": reply.contextReceipt.contextDigest, "x-njpbs-public-context-revision": "2" } }) })).rejects.toThrow();
});
it("keeps both settings Page/Home consumers pending while fallback or Schedule coverage is incomplete", async () => {
  const settingsOperationId = "S".repeat(20);
  await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).set({ transport: "public-context-no-build-v1", status: "pending",
    settingsPublication: { id: "site-navigation", sourceVersion: 1, operationId: settingsOperationId } });
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId, target, headers,
    fetchPublic: async () => { throw new Error("Incomplete families must stay pending before proof"); } });
  expect(result).toMatchObject({ confirmed: false });
  expect(result.missingPages).toContain("schedule");
  expect(result.missingPages).toContain("staff");
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts).toBeUndefined();
});

async function seedAggregateChild({ revision = 4, successor = "N".repeat(20) } = {}) {
  const original = "O".repeat(20), rendererSha = "b".repeat(40);
  const contextDigest = context.publicContextDigest(revision);
  const runtime = { owner: "cloudflare", release: rendererSha };
  await ownerRef().update({ contextQueueId: original });
  await queueRef().update({ "noBuildPage.contextQueueId": original, contextPublication: {
    queueId: original, contextRevision: 3, contextDigest: state.contextDigest, outputs: aggregateConfirmation.FAMILIES } });
  await firestore.doc(`cmsPublishQueue/${original}`).set({ transport: "public-context-no-build-v1", status: "cancelled", runtime: state.runtime });
  await firestore.doc("system/publicDeployment").update({ activeCommitSha: rendererSha });
  await firestore.doc(ownership.PAGE_CAPABILITY_PATH).update({ rendererSha, generation: 3 });
  await firestore.doc("system/publicDeployment/contexts/public").update({ revision });
  const identity = { schemaVersion: 1, operationId: successor, contextRevision: revision, contextDigest, runtime, reason: "context" };
  await firestore.doc("system/publicDeployment/aggregateContexts/current").set(identity);
  const outputs = {};
  for (const family of aggregateConfirmation.FAMILIES) {
    const taskPath = `cmsPublishQueue/${successor}/backgroundOutputs/${family}`;
    const receipt = { rendererSha, contextDigest, verifiedAt: 123456, revision: 2, digest: "d".repeat(64), routeSetDigest: "e".repeat(64), runtime };
    outputs[family] = { ...receipt, contextRevision: revision, taskPath };
    await firestore.doc(`cmsBackgroundOutputs/${family}`).set({ schemaVersion: 1, owner: "post-background-v1", output: family,
      runtime, status: "verified", contextDigest, revision: 2, taskPath, receipt });
    await firestore.doc(taskPath).set({ schemaVersion: 1, owner: "post-background-v1", output: family, runtime,
      status: "verified", revision: 2, claim: null, receipt });
  }
  await firestore.doc(`cmsPublishQueue/${successor}`).set({ transport: "public-context-no-build-v1", runtime,
    publicContext: identity, status: "success", aggregateReceipt: { runtime, contextRevision: revision, contextDigest, outputs } });
  return { original, successor, rendererSha };
}
it("completes a served Page on its first check while the paired aggregate job is still pending", async () => {
  const child = await seedAggregateChild();
  const ref = firestore.doc(`cmsPublishQueue/${child.successor}`);
  await ref.update({ status: "pending", aggregateReceipt: null });
  for (const family of aggregateConfirmation.FAMILIES) {
    await firestore.doc(`cmsBackgroundOutputs/${family}`).update({ status: "pending", receipt: null });
    await firestore.doc(`cmsPublishQueue/${child.successor}/backgroundOutputs/${family}`).update({ status: "pending", receipt: null });
  }
  await recover({ fetchPublic: fetchPublic(worker({ rendererSha: child.rendererSha })) });
  const queue = (await queueRef().get()).data();
  expect(queue).toMatchObject({ status: "success", attempts: 1, claim: null, nextAttemptAt: null,
    noBuildPage: { contextQueueId: child.original }, publicReceipt: { rendererSha: child.rendererSha, contextDigest: context.publicContextDigest(4) } });
  expect(queue.publicAggregateReceipt).toBeUndefined();
  expect(queue.awaitingAggregateProof).toBeUndefined();
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data()).toMatchObject({ publicSourceVersion: 7, publishBuildPending: false });
  // The context job keeps its own pending work, settlement and retry budget.
  expect((await ref.get()).data()).toMatchObject({ status: "pending", aggregateReceipt: null });
  expect((await firestore.doc(`cmsPublishQueue/${child.successor}/backgroundOutputs/search`).get()).data().status).toBe("pending");
});
it("completes a served Page when the public context has advanced past the accepted aggregate revision", async () => {
  const child = await seedAggregateChild();
  await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 5 });
  await recover({ fetchPublic: fetchPublic(worker({ rendererSha: child.rendererSha })) });
  expect((await queueRef().get()).data()).toMatchObject({ status: "success", attempts: 1,
    noBuildPage: { contextQueueId: child.original }, publicReceipt: { contextDigest: context.publicContextDigest(5) } });
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().publicSourceVersion).toBe(7);
});
it("confirms against a later compatible aggregate context while preserving the original cancelled child", async () => {
  const child = await seedAggregateChild();
  await recover({ fetchPublic: fetchPublic(worker({ rendererSha: child.rendererSha })) });
  const queue = (await queueRef().get()).data();
  expect(queue).toMatchObject({ status: "success", noBuildPage: { contextQueueId: child.original }, backgroundRuntime: { release: sha } });
  expect(queue.publicAggregateReceipt).toBeUndefined();
  expect((await firestore.doc(`cmsPublishQueue/${child.original}`).get()).data().status).toBe("cancelled");
});
it("retries the current failed aggregate child atomically while retaining the cancelled original and Page operation", async () => {
  const child = await seedAggregateChild();
  await queueRef().update({ status: "failed", attempts: 4, nextAttemptAt: null });
  await firestore.doc(`cmsPublishQueue/${child.successor}`).update({ status: "failed", aggregateReceipt: null });
  for (const family of aggregateConfirmation.FAMILIES) {
    await firestore.doc(`cmsBackgroundOutputs/${family}`).update({ contextOnly: true, status: "pending" });
    await firestore.doc(`cmsPublishQueue/${child.successor}/backgroundOutputs/${family}`).update({ status: "failed", attempts: 4 });
  }
  await firestore.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "paused", commitSha: child.rendererSha,
    serializerId: target.serializerId });
  const request = { firestore, actor, retry: true, baseVersion: 8, changes: [{ collection: "cmsPages", id: pageId, sourceVersion: 7 }] };
  await expect(recovery.existingNoBuildPagePublication(request)).rejects.toThrow("paused");
  expect((await queueRef().get()).data().status).toBe("failed");
  await firestore.doc("system/cmsPublicationRuntime").update({ phase: "ready" });
  expect(await recovery.existingNoBuildPagePublication(request)).toMatchObject({ queueId: operationId });
  expect((await queueRef().get()).data()).toMatchObject({ status: "pending", attempts: 0, backgroundRuntime: { release: sha } });
  expect((await firestore.doc(`cmsPublishQueue/${child.original}`).get()).data().status).toBe("cancelled");
  expect((await firestore.doc(`cmsPublishQueue/${child.successor}`).get()).data().status).toBe("pending");
  expect((await firestore.doc(`cmsPublishQueue/${child.successor}/backgroundOutputs/search`).get()).data())
    .toMatchObject({ status: "pending", attempts: 0, claim: null });
});

async function seedFullPageCoverage({ includeHomeSources = false, dataHubPublic = false } = {}) {
  const { PUBLIC_PAGE_DEFINITIONS } = await import("../../functions/lib/public-page-contract.js");
  const { DEFAULT_PUBLIC_SITE_CHROME_SETTINGS } = await import("../../packages/content-core/src/cms-settings");
  const settingsContract = (await import("../../functions/lib/cms-settings-contract.js")).default;
  const settingsOwner = (await import("../../functions/lib/settings-publication.js")).default;
  const { createHash } = await import("node:crypto");
  const home = await seedHomeRefresh();
  scheduleFixture = await schedulePacketFixture({ firestore, rendererSha: sha, boundary: pageStorageBoundary, includeHomeSources });
  const batch = firestore.batch();
  if (dataHubPublic) batch.update(firestore.doc(ownership.PAGE_CAPABILITY_PATH),{dataHubReportingVersion:1});
  // Schedule/Live stay unowned and exercise their actual qualified packet
  // frames; retained invisible owners keep all other withdrawal proofs.
  for (const [id, definition] of Object.entries(PUBLIC_PAGE_DEFINITIONS)) {
    if (["home", "schedule", "live"].includes(id) || id === "data-hub" && !dataHubPublic) continue;
    const row = pageDocument(id); row.publiclyVisible = false;
    const current = { ...state, pageId: id, operationId: ownership.digest(id).slice(0, 20),
      sourceVersion: row.published.sourceVersion, snapshotDigest: ownership.digest(row.published),
      path: definition.path, ownedPaths: [definition.path, ...(definition.aliases ?? [])], visible: false };
    current.durableWithdrawal = { schemaVersion: 1, pageId: id, operationId: current.operationId,
      sourceVersion: current.sourceVersion, revision: current.generation, ownedPaths: current.ownedPaths,
      snapshotDigest: current.snapshotDigest, contextRevision: 3 };
    batch.set(firestore.doc(`cmsPages/${id}`), row);
    batch.set(firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/${id}`), current);
    for (const path of current.ownedPaths) batch.set(ownership.pageRouteRef(firestore, path), { schemaVersion: 1, pageId: id, path });
  }
  const id = "public-site-chrome";
  const published = settingsContract.createCmsSettingsPublishedSnapshot({ schema: settingsContract.currentCmsSettingsSchemaFor(id),
    values: DEFAULT_PUBLIC_SITE_CHROME_SETTINGS, sourceVersion: 1, publishedAt: "2026-10-12T10:00:00.000Z" });
  const settingsDocument = { version: 2, schemaVersion: 1, values: { ...DEFAULT_PUBLIC_SITE_CHROME_SETTINGS,
    newsletterLabel: "Private later draft" }, published };
  batch.set(firestore.doc(`cmsSettings/${id}`), settingsDocument);
  const settingsOperationId = settingsOwner.settingsOperationId(id, 1);
  const identity = { id, sourceVersion: 1, operationId: settingsOperationId, originalOperationId: settingsOperationId,
    rendererSha: sha, contextRevision: 3, contextDigest: state.contextDigest,
    snapshotDigest: createHash("sha256").update(JSON.stringify(published)).digest("hex"), requiredConsumers: settingsOwner.REQUIRED_CONSUMERS };
  batch.set(firestore.doc(`cmsPublishQueue/${settingsOperationId}`), { transport: "public-context-no-build-v1", status: "pending",
    runtime: state.runtime, publicContext: { operationId: settingsOperationId, contextRevision: 3, contextDigest: state.contextDigest },
    settingsPublication: identity });
  await batch.commit();
  return { home, id, settingsOperationId, settingsDocument };
}

async function seedSettingsPosts(count = 2) {
  const batch = firestore.batch();
  batch.set(firestore.doc(postOwnership.CAPABILITY_PATH), { schemaVersion: 2, rendererSha: sha, servingEnabled: true, generation: 2 });
  for (let index = 0; index < count; index++) {
    const postId = `settings-post-${index}`, slug = `settings-story-${index}`;
    const working = { type: "post", version: 1, title: `Published story ${index}`, slug, locale: "en-US",
      previousSlugs: [`old-settings-story-${index}`], blocks: [], credits: [], tags: [], categories: [], date: "2026-10-12" };
    const published = snapshots.createPublishedSnapshot({ collection: "cmsPosts", document: working,
      publishedAt: "2026-10-12T10:00:00.000Z", publishedBy: "fixture" });
    batch.set(firestore.doc(`cmsPosts/${postId}`), { ...working, title: "Private later draft", version: 2,
      status: "draft", publiclyVisible: true, published });
    batch.set(firestore.doc(`${postOwnership.OWNER_COLLECTION}/${postId}`), { schemaVersion: 1, postId,
      rendererSha: sha, servingEnabled: true, generation: 2, operationId: String(index + 1).padStart(20, "0"),
      sourceVersion: 1, visible: true, slug, ownedSlugs: [slug, ...working.previousSlugs] });
  }
  // #3452's two extra published cmsPosts are Programs, not Post detail pages.
  batch.set(firestore.doc("cmsPosts/program-fixture"), { status: "published", publiclyVisible: true,
    published: { metadata: { type: "program", slug: "state-of-the-arts" }, sourceVersion: 1 } });
  await batch.commit();
}

function settingsPublicFetch(home) {
  const pageWorker = worker({ fetchAsset: home.fetchAsset });
  const postWorker = createNoBuildPostWorker({ target, rendererSha: sha,
    // Cache.put consumes its input body; dropping a tee branch makes cancellation hang.
    cache: { async match() {}, async put(_request, response) { await response.arrayBuffer(); } }, fetchAsset: home.fetchAsset,
    getDecision: path => postPublication.readNoBuildPostDecision({ firestore, path, rendererSha: sha }),
    render: async content => `<!doctype html><html><body>${content.posts[0].title}</body></html>` });
  return (url, options) => (new URL(url).pathname.startsWith("/posts/") ? postWorker : pageWorker).fetch(new Request(url, options));
}

it.each(["owner", "context"].flatMap(lane => [false, true].map(stale => ({ lane, stale }))))(
  "retries a pending Page after a settings change and refuses stale settings (%j)", async ({ lane, stale }) => {
  const { home, id, settingsOperationId, settingsDocument } = await seedFullPageCoverage();
  const settingsOwner = require("../../functions/lib/settings-publication.js");
  const settingsContract = require("../../functions/lib/cms-settings-contract.js");
  if (lane === "context") {
    await ownerRef().delete();
    for (const path of state.ownedPaths) await ownership.pageRouteRef(firestore, path).delete();
  }
  const pageHtml = content => `<!doctype html><html><body>${content.settings.find(setting => setting.settingId === id).newsletterLabel}</body></html>`;
  const oldResponse = await worker({ pageHtml, contextHtml: pageHtml }).fetch(new Request(`${target.origin}/proof-page/`));
  const oldHtml = await oldResponse.clone().text();
  const published = settingsContract.createCmsSettingsPublishedSnapshot({ schema: settingsContract.currentCmsSettingsSchemaFor(id),
    values: { ...settingsDocument.published.values, newsletterLabel: "Current newsletter label" }, sourceVersion: 2,
    publishedAt: "2026-11-08T21:39:00.000Z" });
  const nextOperationId = settingsOwner.settingsOperationId(id, 2);
  const previousQueue = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data();
  const nextIdentity = { ...previousQueue.settingsPublication, sourceVersion: 2, operationId: nextOperationId,
    originalOperationId: nextOperationId, snapshotDigest: require("node:crypto").createHash("sha256").update(JSON.stringify(published)).digest("hex"),
    contextRevision: 4, contextDigest: context.publicContextDigest(4) };
  await firestore.doc(`cmsSettings/${id}`).set({ ...settingsDocument, version: 3, published });
  await firestore.doc(context.PUBLIC_CONTEXT_PATH).update({ revision: 4 });
  await firestore.doc(`cmsPublishQueue/${nextOperationId}`).set({ ...previousQueue, settingsPublication: nextIdentity,
    publicContext: { operationId: nextOperationId, contextRevision: 4, contextDigest: nextIdentity.contextDigest } });
  let decisions = 0;
  const page = worker({ pageHtml, contextHtml: pageHtml, fetchAsset: home.fetchAsset,
    // The R2 boundary shape is recorded in #4988 and public-content-last-good.ts.
    lastGood: { async read() { return new Response(oldHtml, { headers: {
      "cache-control": "no-store", "content-type": "text/html; charset=utf-8",
      "x-njpbs-content-source": "r2-last-good", "x-njpbs-publication-refresh": "pending", "retry-after": "1" } }); } },
    getDecision: async path => {
      if (decisions++ === 0) throw new Error("Page request budget exhausted");
      return serving.readNoBuildPageDecision({ firestore, path, rendererSha: sha });
    } });
  const otherPages = settingsPublicFetch(home), responses = [];
  const proof = settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: nextOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      if (new URL(url).pathname !== "/proof-page/") return otherPages(url, options);
      const response = stale && responses.length ? oldResponse.clone() : await page.fetch(new Request(url, options));
      responses.push({ source: response.headers.get("x-njpbs-content-source"),
        context: response.headers.get("x-njpbs-context-sha256"), html: await response.clone().text() });
      return response;
    } });
  expect(await proof).toEqual(stale ? { confirmed: false, missingPages: [pageId] } : { confirmed: true });
  expect(responses).toHaveLength(2);
  expect(responses[0]).toEqual({ source: "r2-last-good", context: null, html: oldHtml });
  expect(responses[1].source).toBe(lane === "owner" ? "cms-page-no-build" : "cms-page-context");
  expect(responses[1].context).toBe(context.publicContextDigest(stale ? 3 : 4));
  expect(responses[1].html.includes("Current newsletter label")).toBe(!stale);
  const queue = (await firestore.doc(`cmsPublishQueue/${nextOperationId}`).get()).data();
  if (stale) expect(queue.consumerReceipts).toBeUndefined();
  else expect(queue.consumerReceipts.pages).toMatchObject({ contextRevision: 4, contextDigest: nextIdentity.contextDigest });
});

// The database reads of one check, without those of the public site that answers it. A query costs one read for each row.
async function countTransactionReads(run) {
  const { Transaction } = await import("firebase-admin/firestore");
  const publicSite = new (require("node:async_hooks").AsyncLocalStorage)();
  let reads = 0;
  const { get, getAll } = Transaction.prototype;
  Transaction.prototype.get = async function (...args) {
    const result = await get.apply(this, args);
    if (!publicSite.getStore()) reads += result.docs ? Math.max(1, result.docs.length) : 1;
    return result;
  };
  Transaction.prototype.getAll = async function (...args) {
    const result = await getAll.apply(this, args);
    if (!publicSite.getStore()) reads += result.length;
    return result;
  };
  try {
    return { result: await run(answer => publicSite.run(true, answer)), reads };
  } finally {
    Object.assign(Transaction.prototype, { get, getAll });
  }
}

it.each([
  { id: "public-site-chrome", pages: "every", posts: ["settings-story-0", "settings-story-1"], maxReads: 350 },
  { id: "public-homepage-banner", bannerOnEveryPage: true, pages: "every", posts: ["settings-story-0", "settings-story-1"], maxReads: 350 },
  { id: "public-homepage-banner", bannerOnEveryPage: false, pages: "home", posts: [], maxReads: 110 },
  { id: "story-ctas", pages: "home", posts: ["settings-story-0"], maxReads: 160 },
  { id: "coverage-labels", pages: "home", posts: ["settings-story-1"], maxReads: 160 },
  { id: "public-underwriting", pages: "home", posts: ["settings-story-0", "settings-story-1"], maxReads: 160 },
])("reads only the Pages and Posts that show $id (every Page: $bannerOnEveryPage)", async ({ id, bannerOnEveryPage, pages, posts, maxReads }) => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts(2);
  await firestore.doc("cmsPosts/settings-post-1").update({ "published.metadata.disableStoryCtas": true,
    "published.metadata.coverageLabelId": "climate" });
  const settingsOwner = require("../../functions/lib/settings-publication.js");
  const settingsContract = require("../../functions/lib/cms-settings-contract.js");
  const { DEFAULT_PUBLIC_HOMEPAGE_BANNER_SETTINGS, separateHomepageBannerContent } = await import("../../packages/content-core/src/cms-settings");
  const queueRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}`), queue = (await queueRef.get()).data();
  let operationId = settingsOperationId;
  if (id !== "public-site-chrome") {
    const values = { "public-homepage-banner": separateHomepageBannerContent(DEFAULT_PUBLIC_HOMEPAGE_BANNER_SETTINGS),
      "story-ctas": { rules: [] }, "coverage-labels": { labels: [] }, "public-underwriting": { label: "Support provided by", items: [] } }[id];
    const schema = settingsContract.currentCmsSettingsSchemaFor(id);
    const published = settingsContract.createCmsSettingsPublishedSnapshot({ schema, values, sourceVersion: 1, publishedAt: "2026-10-12T10:00:00.000Z" });
    await firestore.doc(`cmsSettings/${id}`).set({ version: 1, schemaVersion: schema.schemaVersion, values, published });
    operationId = settingsOwner.settingsOperationId(id, 1);
    await queueRef.delete();
    await firestore.doc(`cmsPublishQueue/${operationId}`).set({ ...queue, publicContext: { ...queue.publicContext, operationId },
      settingsPublication: { ...queue.settingsPublication, id, operationId, originalOperationId: operationId,
        snapshotDigest: require("node:crypto").createHash("sha256").update(JSON.stringify(published)).digest("hex"),
        ...(bannerOnEveryPage === undefined ? {} : { bannerOnEveryPage }) } });
  }
  const publicFetch = settingsPublicFetch(home), paths = new Set();
  const { result, reads } = await countTransactionReads(asPublicSite => settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId, target, headers,
    currentCodeRequest: scheduleFixture.request, fetchPublic: (url, options) => {
      paths.add(new URL(url).pathname);
      return asPublicSite(() => publicFetch(url, options));
    } }));
  expect(result).toEqual({ confirmed: true });
  expect([...paths].filter(path => path.startsWith("/posts/")).sort()).toEqual(posts.map(slug => `/posts/${slug}/`));
  const otherPages = [...paths].filter(path => !path.startsWith("/posts/") && !["/", "/_home-sources.json"].includes(path));
  if (pages === "home") expect(otherPages).toEqual([]);
  else expect(otherPages).toEqual(expect.arrayContaining(["/about/", "/schedule/", "/live/"]));
  expect(paths.has("/")).toBe(true);
  expect(reads).toBeLessThan(maxReads);
  const receipts = (await firestore.doc(`cmsPublishQueue/${operationId}`).get()).data().consumerReceipts;
  expect(Object.keys(receipts).sort()).toEqual(["home", "pages", "posts"]);
});

it.each([
  [{ coverageLabelId: "climate" }, true],
  [{ liveBlog: { branding: "nj-decides-2026" } }, true],
  [{ liveBlog: {} }, false],
  [{}, false],
])("checks a Post with %j after a coverage label publish: %s", (metadata, expected) => {
  const { settingsProofScope } = require("../../functions/lib/settings-proof-scope.js");
  expect(settingsProofScope({ settingsPublication: { id: "coverage-labels" } }).showsPost(metadata)).toBe(expected);
});

it.each(["context", "provider-refresh"])("confirms every settings alias behind an anonymous %s follow-up", async reason => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts(2);
  const settingsOwner = require("../../functions/lib/settings-publication.js");
  const settingsContract = require("../../functions/lib/cms-settings-contract.js");
  const { DEFAULT_PUBLIC_HOMEPAGE_BANNER_SETTINGS, separateHomepageBannerContent } = await import("../../packages/content-core/src/cms-settings");
  const firstIdentity = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().settingsPublication;
  const id = "public-homepage-banner", bannerId = settingsOwner.settingsOperationId(id, 1);
  const schema = settingsContract.currentCmsSettingsSchemaFor(id);
  const values = separateHomepageBannerContent(DEFAULT_PUBLIC_HOMEPAGE_BANNER_SETTINGS);
  const published = settingsContract.createCmsSettingsPublishedSnapshot({ schema, values, sourceVersion: 1, publishedAt: "2026-10-12T10:00:00.000Z" });
  await firestore.doc(`cmsSettings/${id}`).set({ version: 1, schemaVersion: schema.schemaVersion, values, published });
  const identities = [firstIdentity, { ...firstIdentity, id, operationId: bannerId, originalOperationId: bannerId,
    snapshotDigest: require("node:crypto").createHash("sha256").update(JSON.stringify(published)).digest("hex") }];
  await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).delete();
  const frozenId = "F".repeat(20), anonymousId = "M".repeat(20), runtime = state.runtime;
  const enqueue = async (operationId, revision, reason, identity, activateQueued = false) => firestore.runTransaction(async transaction => {
    const accepted = await publicContext.enqueuePublicContextInTransaction({ firestore, transaction,
      operationId, runtime, reason, contextRevision: revision, activateQueued });
    accepted.write();
    if (identity) transaction.set(firestore.doc(`cmsPublishQueue/${operationId}`), { settingsPublication: identity }, { merge: true });
    transaction.update(firestore.doc(context.PUBLIC_CONTEXT_PATH), { revision });
  });
  await firestore.doc(context.PUBLIC_CONTEXT_PATH).update({ revision: 2 });
  await enqueue(frozenId, 2, "context");
  await firestore.doc(`cmsPublishQueue/${frozenId}/backgroundPreparation/${context.publicContextDigest(2)}`).set({
    runtime, contextDigest: context.publicContextDigest(2), status: "building",
    frozenContext: { revision: 2, withdrawalRevision: 0, homeRevision: 0 } });
  await enqueue(anonymousId, 3, reason);
  for (const identity of identities) await enqueue(identity.operationId, 3, "settings", identity);
  await firestore.doc(`cmsPublishQueue/${frozenId}`).update({ status: "success" });
  await enqueue(anonymousId, 3, reason, undefined, true);
  const batch = firestore.batch();
  for (const output of publicContext.OUTPUTS) {
    const ref = firestore.doc(`cmsBackgroundOutputs/${output}`), outputState = (await ref.get()).data();
    const receipt = { rendererSha: sha, revision: outputState.revision, contextDigest: context.publicContextDigest(3),
      verifiedAt: Date.now(), digest: "d".repeat(64), routeSetDigest: "e".repeat(64) };
    batch.update(ref, { status: "verified", receipt });
    batch.update(firestore.doc(outputState.taskPath), { status: "verified", receipt });
  }
  await batch.commit();
  expect(await publicContext.settlePublicContext({ firestore, operationId: anonymousId, runtime })).toBe(true);
  await recovery.recoverNoBuildPageDetail({ firestore, target, headers, currentCodeRequest: scheduleFixture.request,
    fetchPublic: settingsPublicFetch(home) });
  for (const identity of identities) {
    const queue = (await firestore.doc(`cmsPublishQueue/${identity.operationId}`).get()).data();
    expect(settingsOwner.settingsPublicationReceipt(queue)).toMatchObject({ status: "success", missingConsumers: [] });
  }
  expect((await firestore.doc(publicContext.CURRENT_PATH).get()).data().operationIds).toEqual([anonymousId]);
});

it("refuses repeated stale Page sweeps after a release before CODE or public reads", async () => {
  const { settingsOperationId } = await seedFullPageCoverage();
  await firestore.doc("system/publicDeployment").update({ activeCommitSha: "f".repeat(40) });
  const before = scheduleFixture.codeRequests();
  const fetchPublic = vi.fn(() => { throw new Error("A stale proof must not fetch a public route"); });
  for (let wake = 0; wake < 12; wake++) {
    expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
      target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic })).toEqual({ confirmed: false });
  }
  expect(fetchPublic).not.toHaveBeenCalled();
  expect(scheduleFixture.codeRequests()).toBe(before);
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts).toBeUndefined();
});

it("waits past 10 seconds for a cold Schedule Page read in the page-consumers proof (#1097)", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const read = settingsPublicFetch(home);
  let first = true, elapsed = Promise.resolve();
  const others = new Set();
  // After a release the schedule Pages render cold; their first read used to exceed the 10-second limit.
  await withColdReads(async elapse => {
    const cold = async (url, options) => {
      if (first && new URL(url).pathname === "/schedule/") {
        first = false;
        // The clock moves for this read only: the open ones end first, and the next ones start after it.
        elapsed = Promise.allSettled([...others]).then(elapse);
        await elapsed;
        options?.signal?.throwIfAborted();
        return read(url, options);
      }
      await elapsed;
      const other = read(url, options);
      others.add(other);
      return other;
    };
    expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId, target, headers,
      log: { warn: vi.fn(), error: vi.fn() }, currentCodeRequest: scheduleFixture.request, fetchPublic: cold })).toEqual({ confirmed: true });
  });
  expect(first).toBe(false);
});

async function confirmWhenWakeEndsRead(settingsOperationId, read, log, endsWithWake = path => path === "/schedule/") {
  const started = Promise.withResolvers();
  const now = Date.now();
  const wakeBudget = 31_000;
  const setTimer = globalThis.setTimeout;
  let expireRead;
  const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) => {
    const timer = setTimer(callback, delay, ...args);
    if (delay === wakeBudget) expireRead = () => { clearTimeout(timer); callback(...args); };
    return timer;
  });
  try {
    const result = settingsConfirmation.confirmNoBuildPageSettings({
      firestore, operationId: settingsOperationId, target, headers, log, now: () => now,
      deadline: now + wakeBudget, currentCodeRequest: scheduleFixture.request,
      fetchPublic(url, options) {
        if (!endsWithWake(new URL(url).pathname)) return read(url, options);
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
          started.resolve(expireRead);
        });
      },
    });
    // Fire the pending read's guard with the wall clock still unchanged.
    const expire = await Promise.race([started.promise, result.then(() => { throw new Error("The wake-ended read did not start"); })]);
    expire();
    return await result;
  } finally { timers.mockRestore(); }
}

it("leaves the page-consumers proof pending when the wake deadline ends a Page read (#1208)", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const read = settingsPublicFetch(home);
  const log = { warn: vi.fn(), error: vi.fn() };
  expect(await confirmWhenWakeEndsRead(settingsOperationId, read, log)).toEqual({ confirmed: false });
  const proof = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}/confirmation/page-consumers`).get()).data();
  expect(proof).toMatchObject({ status: "waiting", attempts: 0, claim: null });
  expect(proof.failureReason).toBeUndefined();
  expect(log.warn).not.toHaveBeenCalledWith("Page consumer confirmation is unavailable", expect.anything());
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId, target, headers, log,
    currentCodeRequest: scheduleFixture.request, fetchPublic: read })).toEqual({ confirmed: true });
});

it("spends no page-consumers attempt when the wake deadline cuts any one step of the proof (#2116)", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const proofRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}/confirmation/page-consumers`);
  const log = { warn: vi.fn(), error: vi.fn() };
  const now = Date.now(), wakeBudget = 31_000, setTimer = globalThis.setTimeout;
  let cut = 0, confirmed = false;
  // Every step of the proof arms one guard with the wake's remaining budget. Cut the first guard, then the second,
  // and so on, until a run has no further guard to cut.
  while (!confirmed) {
    let guards = 0;
    const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) =>
      setTimer(callback, delay === wakeBudget && guards++ === cut ? 0 : delay, ...args));
    try {
      ({ confirmed } = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
        target, headers, log, now: () => now, deadline: now + wakeBudget, currentCodeRequest: scheduleFixture.request,
        fetchPublic: settingsPublicFetch(home) }));
    } finally { timers.mockRestore(); }
    if (!confirmed) {
      expect((await proofRef.get()).data(), `guard ${cut}`).toMatchObject({ status: "waiting", attempts: 0, claim: null });
      await proofRef.update({ nextAttemptAt: null, budgetEnds: 0 });
    }
    cut++;
  }
  expect(cut).toBeGreaterThan(5);
  expect(log.warn).not.toHaveBeenCalled();
});

it("waits longer after each run without time left and sends one alert until a staff retry (#2116)", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const queueRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const proofRef = queueRef.collection("confirmation").doc("page-consumers");
  await queueRef.update({ consumerConfirmationPendingAt: FieldValue.serverTimestamp() });
  const log = { warn: vi.fn(), error: vi.fn() }, send = vi.fn(async () => {});
  let time = Date.now(), reads = 0;
  const wakeBudget = 31_000, setTimer = globalThis.setTimeout;
  const run = async (endsEarly) => {
    const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) =>
      setTimer(callback, endsEarly && delay === wakeBudget ? 0 : delay, ...args));
    try {
      return await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId, target, headers, log,
        now: () => time, deadline: time + wakeBudget, currentCodeRequest: scheduleFixture.request,
        fetchPublic: (...args) => { reads++; return settingsPublicFetch(home)(...args); } });
    } finally { timers.mockRestore(); }
  };
  const alert = () => alerts.checkConsumerProofAlerts({ firestore, send, now: () => time, log });
  for (const [index, minutes] of [0, 2, 4, 8, 16, 30, 30].entries()) {
    expect(await run(true)).toEqual({ confirmed: false });
    const proof = (await proofRef.get()).data();
    expect(proof).toMatchObject({ status: "waiting", attempts: 0, budgetEnds: index + 1,
      nextAttemptAt: minutes ? time + minutes * 60_000 : null });
    await alert();
    await alert();
    expect(send).toHaveBeenCalledTimes(index < 3 ? 0 : 1);
    if (minutes) {
      // Not due yet: the run stops before any read.
      const before = reads;
      expect(await run(false)).toEqual({ confirmed: false });
      expect(reads).toBe(before);
    }
    time += minutes * 60_000 + 1;
  }
  expect(send.mock.calls[0][0]).toContain(settingsOperationId);
  // A staff retry is a new proof: it starts at once.
  await run(true);
  await queueRef.update({ settingsRetryAt: FieldValue.serverTimestamp() });
  expect(await run(false)).toEqual({ confirmed: true });
});

it("still fails the page-consumers attempt when a Page fails beside a read the wake deadline cut (#1208)", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const read = settingsPublicFetch(home);
  const log = { warn: vi.fn(), error: vi.fn() };
  const mixed = (url, options) => new URL(url).pathname === "/live/"
    ? Promise.resolve(new Response("Unavailable", { status: 503 })) : read(url, options);
  expect(await confirmWhenWakeEndsRead(settingsOperationId, mixed, log)).toMatchObject({ confirmed: false });
  const proof = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}/confirmation/page-consumers`).get()).data();
  expect(proof).toMatchObject({ status: "failed", attempts: 1, failureReason: { code: "page_readback_failed" } });
  expect(log.warn).toHaveBeenCalledWith("Page consumer confirmation is unavailable", expect.objectContaining({
    missingPages: expect.arrayContaining(["live", "schedule"]) }));
});

it("spends no attempt and names no Page when the shared context moves during the proof (#2116)", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const log = { warn: vi.fn(), error: vi.fn() };
  const contextRef = firestore.doc(context.PUBLIC_CONTEXT_PATH);
  const proofRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}/confirmation/page-consumers`);
  const options = { firestore, operationId: settingsOperationId, target, headers, log, fetchPublic: settingsPublicFetch(home) };
  // The schedule source refuses the first run. A Page that answers for the earlier context refuses the second one.
  const move = () => contextRef.update({ revision: FieldValue.increment(1) });
  const runs = [
    { currentCodeRequest: async (...args) => { await move(); return scheduleFixture.request(...args); } },
    { currentCodeRequest: scheduleFixture.request, fetchPublic: async () => { await move(); return new Response("Old", { status: 200 }); } },
  ];
  for (const [index, run] of runs.entries()) {
    expect(await settingsConfirmation.confirmNoBuildPageSettings({ ...options, ...run })).toEqual({ confirmed: false });
    expect((await proofRef.get()).data()).toMatchObject({ status: "waiting", attempts: 0, budgetEnds: index + 1 });
    await proofRef.update({ nextAttemptAt: null });
  }
  expect(log.warn).not.toHaveBeenCalled();
});

it("reports the line that refused the schedule source, also when the shared state cannot be read again (#2116)", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const log = { warn: vi.fn(), error: vi.fn() };
  const getAll = firestore.getAll.bind(firestore);
  let failures = 0;
  const again = vi.spyOn(firestore, "getAll").mockImplementation(async (...refs) => {
    if (refs.map(({ path }) => path).join() !== `system/publicDeployment,${context.PUBLIC_CONTEXT_PATH}`) return getAll(...refs);
    failures++;
    throw new Error("Database read failed");
  });
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId, target, headers, log,
    currentCodeRequest: async () => Response.json({}), fetchPublic: settingsPublicFetch(home) }))
    .toMatchObject({ confirmed: false, missingPages: ["live", "schedule"] });
  const proof = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}/confirmation/page-consumers`).get()).data();
  expect(proof).toMatchObject({ status: "failed", attempts: 1, failureReason: { code: "page_readback_failed" } });
  again.mockRestore();
  expect(failures).toBe(1);
  const [, entry] = log.warn.mock.calls.find(([message]) => message === "Page consumer confirmation is unavailable");
  expect(entry.failures.map(({ pageId }) => pageId)).toEqual(["schedule", "live"]);
  const [file, line] = entry.failures[0].causes[0].source.split(":");
  const refused = readFileSync(new URL(`../../functions/${file}`, import.meta.url), "utf8").split("\n")[line - 1];
  expect(refused).toMatch(/\b(?:refuse|fail)\(/);
});

it("shares a durable Page proof lease, backs off four failures and stops until staff retry", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const queueRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const proofRef = queueRef.collection("confirmation").doc("page-consumers");
  const log = { warn: vi.fn(), error: vi.fn() };
  let offset = 0, calls = 0, release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const options = { firestore, operationId: settingsOperationId, target, headers, log,
    currentCodeRequest: scheduleFixture.request, now: () => Date.now() + offset,
    fetchPublic: async () => { calls++; entered(); await held; return new Response("Unavailable", { status: 503 }); } };
  const first = settingsConfirmation.confirmNoBuildPageSettings(options);
  await started;
  const inFlight = calls;
  expect(await settingsConfirmation.confirmNoBuildPageSettings(options)).toEqual({ confirmed: false });
  expect(calls).toBe(inFlight);
  release();
  expect((await first).confirmed).toBe(false);
  for (let attempt = 1; attempt <= 4; attempt++) {
    const prior = (await proofRef.get()).data();
    expect(prior).toMatchObject({ attempts: attempt, status: "failed", claim: null });
    const before = calls;
    expect(await settingsConfirmation.confirmNoBuildPageSettings(options)).toEqual({ confirmed: false });
    expect(calls).toBe(before);
    if (attempt < 4) {
      expect(prior.nextAttemptAt - options.now()).toBeGreaterThan(60_000 * 2 ** (attempt - 1) - 5_000);
      offset += 60_000 * 2 ** (attempt - 1) + 1;
      expect((await settingsConfirmation.confirmNoBuildPageSettings(options)).confirmed).toBe(false);
    }
  }
  expect((await proofRef.get()).data().nextAttemptAt).toBeNull();
  const exhausted = calls;
  offset += 24 * 60 * 60_000;
  expect(await settingsConfirmation.confirmNoBuildPageSettings(options)).toEqual({ confirmed: false });
  expect(calls).toBe(exhausted);
  expect(log.error).toHaveBeenCalledTimes(1);
  expect((await queueRef.get()).data().consumerReceipts).toBeUndefined();
  await queueRef.update({ settingsRetryAt: Timestamp.now() });
  offset = 0;
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ ...options, fetchPublic: settingsPublicFetch(home) }))
    .toEqual({ confirmed: true });
  const verified = (await proofRef.get()).data();
  expect(verified).toMatchObject({ attempts: 1, status: "verified" });
  expect(verified.failureReason).toBeUndefined();
}, 45_000);

it("retains the delay after a crashed Page proof and fences its late receipt", async () => {
  const { settingsOperationId } = await seedFullPageCoverage();
  const ref = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const proofRef = ref.collection("confirmation").doc("page-consumers");
  const queue = (await ref.get()).data(), identity = queue.settingsPublication;
  let time = Date.now();
  const log = { warn: vi.fn(), error: vi.fn() };
  const claim = () => pageProof.claimPageConsumerProof({ firestore, operationId: settingsOperationId,
    identity, now: () => time, deadline: time + 45_000, log });
  const first = await claim();
  const stored = (await proofRef.get()).data();
  time = stored.leaseUntil + 1;
  expect(await claim()).toBeNull();
  time = stored.nextAttemptAt;
  const successor = await claim();
  expect(successor).not.toBeNull();
  await expect(firestore.runTransaction(transaction => first.assertCurrent(transaction, queue),
    { readOnly: true })).rejects.toThrow("Page consumer confirmation lease expired");
  await first.finish(false);
  await firestore.runTransaction(transaction => successor.assertCurrent(transaction, { settingsPublication: identity }), { readOnly: true });
  await successor.finish(false);
  expect((await proofRef.get()).data()).toMatchObject({ attempts: 2, status: "failed" });
  for (let attempt = 3; attempt <= 4; attempt++) {
    const prior = (await proofRef.get()).data();
    time = prior.nextAttemptAt;
    const crashed = await claim();
    expect(crashed).not.toBeNull();
    if (attempt === 3) await crashed.finish(false);
  }
  await proofRef.update({ openPosts: { ids: ["story"], count: 1 } });
  time = (await proofRef.get()).data().leaseUntil;
  expect(await claim()).toBeNull();
  expect(await claim()).toBeNull();
  expect(log.error).toHaveBeenCalledTimes(1);
  expect((await proofRef.get()).data()).toMatchObject({ attempts: 4, status: "failed", nextAttemptAt: null,
    failureReason: { code: "lease_expired" } });
  // Nothing checks the stories again, so staff get the retry back.
  expect((await proofRef.get()).data()).not.toHaveProperty("openPosts");

  // A later shared context still serves this publication; a new renderer does not.
  await firestore.doc(context.PUBLIC_CONTEXT_PATH).update({ revision: identity.contextRevision + 1 });
  expect(await claim()).toBeNull();
  expect((await proofRef.get()).data()).toMatchObject({ attempts: 4, status: "failed" });
  await firestore.doc("system/publicDeployment").update({ activeCommitSha: "f".repeat(40) });
  expect(await claim()).toBeNull();
  const stale = (await proofRef.get()).data();
  expect(stale).toMatchObject({ attempts: 4, status: "stale" });
  expect(stale.failureReason).toBeUndefined();
});

it("confirms settings after unrelated context jobs advanced the shared revision", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const ref = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const identity = (await ref.get()).data().settingsPublication;
  await firestore.doc(context.PUBLIC_CONTEXT_PATH).update({ revision: identity.contextRevision + 2 });
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: settingsPublicFetch(home) })).toEqual({ confirmed: true });
  const { consumerReceipts } = (await ref.get()).data();
  expect(consumerReceipts.pages).toMatchObject({ rendererSha: identity.rendererSha, contextRevision: identity.contextRevision,
    contextDigest: identity.contextDigest });
});

it("confirms a settled settings row that left the aggregate aliases, and ends the scan of one no proof can confirm", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const ref = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const identity = (await ref.get()).data().settingsPublication;
  const stranded = firestore.doc("cmsPublishQueue/strandedSettings0000");
  await ref.update({ status: "success", consumerConfirmationPendingAt: Timestamp.fromMillis(1) });
  await stranded.set({ transport: "public-context-no-build-v1", status: "success", consumerConfirmationPendingAt: Timestamp.fromMillis(2),
    settingsPublication: { ...identity, operationId: stranded.id, originalOperationId: stranded.id, rendererSha: "e".repeat(40) } });
  // The shared context moved on, so the aggregate alias list no longer names the settled row.
  await firestore.doc(context.PUBLIC_CONTEXT_PATH).update({ revision: identity.contextRevision + 1 });
  await settingsConfirmation.confirmPendingContextConsumers({ firestore, target, headers, currentCodeRequest: scheduleFixture.request,
    fetchPublic: settingsPublicFetch(home), deadline: Date.now() + 90_000 });
  const settled = (await ref.get()).data();
  expect(Object.keys(settled.consumerReceipts).sort()).toEqual(["home", "pages", "posts"]);
  expect(settled.consumerConfirmationPendingAt).toBeUndefined();
  const ended = (await stranded.get()).data();
  expect(ended.consumerReceipts).toBeUndefined();
  expect(ended.consumerConfirmationPendingAt).toBeUndefined();
}, 45_000);

it("ends the scan of a row whose receipts exist, and its rotation dispatches no trigger work", async () => {
  const { settingsOperationId } = await seedFullPageCoverage();
  const ref = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const identity = (await ref.get()).data().settingsPublication;
  const receipt = { rendererSha: identity.rendererSha, contextRevision: identity.contextRevision, contextDigest: identity.contextDigest,
    verifiedAt: Date.now() };
  // A staff retry set the marker again after the receipts were written.
  await ref.update({ status: "success", consumerReceipts: { pages: receipt, home: receipt, posts: receipt },
    settingsRetryAt: Timestamp.now(), consumerConfirmationPendingAt: Timestamp.fromMillis(1) });
  await settingsConfirmation.confirmPendingContextConsumers({ firestore, target, headers, deadline: Date.now() + 30_000,
    fetchPublic: () => { throw new Error("A receipted row needs no public read"); } });
  expect((await ref.get()).data().consumerConfirmationPendingAt).toBeUndefined();

  const before = (await ref.get()).data();
  const fetchPublic = vi.fn(() => { throw new Error("A marker move must not dispatch a public read"); });
  const handler = confirmation.createNoBuildPostConfirmationHandler({ firestore, readback: () => ({ target, headers }), fetchPublic });
  await handler({ params: { queueId: settingsOperationId }, data: {
    before: { data: () => ({ ...before, consumerConfirmationPendingAt: Timestamp.fromMillis(1) }) },
    after: { data: () => ({ ...before, consumerConfirmationPendingAt: Timestamp.fromMillis(2) }) } } });
  expect(fetchPublic).not.toHaveBeenCalled();
});

it("ends the scan of a replaced library card and surfaces a fault of the scan itself", async () => {
  const cards = require("../../functions/lib/no-build-library-card-publication.js");
  const card = firestore.doc("cmsPublishQueue/replacedLibraryCard0");
  await card.set({ transport: "public-context-no-build-v1", status: "success", consumerConfirmationPendingAt: Timestamp.fromMillis(1),
    libraryCardPublication: { operationId: card.id, originalOperationId: card.id, rendererSha: sha, contextRevision: 3,
      contextDigest: context.publicContextDigest(3) } });
  const replaced = vi.spyOn(cards, "readLibraryCardPublication")
    .mockRejectedValue(Object.assign(new Error("replaced"), { code: "library_card_publication_replaced" }));
  try {
    await settingsConfirmation.confirmPendingContextConsumers({ firestore, target, headers, deadline: Date.now() + 30_000 });
  } finally { replaced.mockRestore(); }
  expect((await card.get()).data().consumerConfirmationPendingAt).toBeUndefined();
  // A proof that fails before its claim is logged by the scan, which continues.
  await card.update({ consumerConfirmationPendingAt: Timestamp.fromMillis(1) });
  const warn = vi.fn();
  const proofDown = vi.spyOn(cards, "readLibraryCardPublication").mockRejectedValue(new Error("card read down"));
  try {
    await expect(settingsConfirmation.confirmPendingContextConsumers({ firestore, target, headers, log: { warn, error: vi.fn() },
      deadline: Date.now() + 30_000 })).rejects.toThrow("Settings consumer confirmation scan is unavailable");
  } finally { proofDown.mockRestore(); }
  expect(warn).toHaveBeenCalledWith("Settings consumer confirmation failed", expect.objectContaining({ operationId: card.id }));
  const down = { collection: () => ({ orderBy: () => ({ limit: () => ({ get: async () => { throw new Error("query down"); } }) }) }) };
  await expect(settingsConfirmation.confirmPendingContextConsumers({ firestore: down, target, headers, deadline: Date.now() + 30_000 }))
    .rejects.toThrow("query down");
});

it("leaves a proof that its wake's budget ended pending, with no attempt spent", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const proofRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}`).collection("confirmation").doc("page-consumers");
  const start = Date.now(), deadline = start + 45_000;
  let time = start;
  const publicFetch = settingsPublicFetch(home);
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId, target, headers,
    currentCodeRequest: scheduleFixture.request, now: () => time, deadline, log: { warn: vi.fn(), error: vi.fn() },
    fetchPublic: (url, options) => { time = deadline; return publicFetch(url, options); } })).toEqual({ confirmed: false });
  expect((await proofRef.get()).data()).toMatchObject({ status: "waiting", attempts: 0, nextAttemptAt: null });

  // A public read that failed counts, also when the deadline passed after it.
  expect((await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId, target, headers,
    currentCodeRequest: scheduleFixture.request, now: () => time, deadline: (time = Date.now()) + 45_000, log: { warn: vi.fn(), error: vi.fn() },
    fetchPublic: async () => { time += 46_000; return new Response("Unavailable", { status: 503 }); } })).confirmed).toBe(false);
  expect((await proofRef.get()).data()).toMatchObject({ status: "failed", attempts: 1 });

  // A Page failure followed by a Post read cut short at the deadline also counts.
  await seedSettingsPosts(1);
  await proofRef.update({ nextAttemptAt: 0 });
  const endsWithWake = vi.fn(path => path.startsWith("/posts/"));
  const mixedFetch = (url, options) => new URL(url).pathname === "/watch/"
    ? Promise.resolve(new Response("Unavailable", { status: 503 })) : publicFetch(url, options);
  expect(await confirmWhenWakeEndsRead(settingsOperationId, mixedFetch,
    { warn: vi.fn(), error: vi.fn() }, endsWithWake)).toMatchObject({ confirmed: false, missingPages: ["watch"] });
  expect(endsWithWake).toHaveBeenCalledWith(expect.stringMatching(/^\/posts\//));
  expect((await proofRef.get()).data()).toMatchObject({ status: "failed", attempts: 2, failureReason: { code: "page_readback_failed" } });
});

it("does not spend the Page proof budget on wakes with too little shared deadline left", async () => {
  const { settingsOperationId } = await seedFullPageCoverage();
  const ref = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const identity = (await ref.get()).data().settingsPublication;
  const time = Date.now(), log = { warn: vi.fn(), error: vi.fn() };
  for (let wake = 0; wake < 6; wake++) {
    expect(await pageProof.claimPageConsumerProof({ firestore, operationId: settingsOperationId,
      identity, now: () => time, deadline: time + 29_999, log })).toBeNull();
  }
  expect((await ref.collection("confirmation").doc("page-consumers").get()).exists).toBe(false);
  const ready = await pageProof.claimPageConsumerProof({ firestore, operationId: settingsOperationId,
    identity, now: () => time, deadline: time + 45_000, log });
  expect(ready).not.toBeNull();
  expect((await ref.collection("confirmation").doc("page-consumers").get()).data().attempts).toBe(1);
  await ready.finish(false);
});

it("refuses a Page receipt if its shared proof lease changes during public reads", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const ref = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const fetchPublic = settingsPublicFetch(home);
  const log = { warn: vi.fn(), error: vi.fn() };
  let replaced = false;
  await expect(settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, log, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      if (!replaced) {
        replaced = true;
        await ref.collection("confirmation").doc("page-consumers").update({ claim: "replacement-fixture-claim" });
      }
      return fetchPublic(url, options);
    } })).rejects.toThrow("Page consumer confirmation lease expired");
  expect(log.warn).toHaveBeenCalledWith("Page consumer confirmation refused", expect.objectContaining({
    operationId: settingsOperationId, causes: expect.arrayContaining([expect.objectContaining({ status: 409 })]) }));
  expect((await ref.get()).data().consumerReceipts).toBeUndefined();
});

it("continues without the saved Pages when they are too large for one record", async () => {
  const { settingsOperationId } = await seedFullPageCoverage();
  const queue = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data();
  const claim = () => pageProof.claimPageConsumerProof({ firestore, operationId: settingsOperationId,
    identity: pageProof.publicationIdentity(queue), now: Date.now, deadline: Date.now() + 45_000, log: console });
  for (const [size, saved] of [[1_000, true], [2_000_000, false]]) {
    const proof = await claim();
    proof.recordPageCheckpoint({ coverageDigest: "a", receipts: { "page one": { text: "x".repeat(size) } } });
    await proof.finish(false, { wakeEnded: true });
    const row = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}/confirmation/page-consumers`).get()).data();
    expect(row.status).toBe("waiting");
    expect(Boolean(row.pageCheckpoint)).toBe(saved);
  }
});

it("proves all 62 canonical Post details with Page/Home in one settings receipt, preserving private drafts", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts(62);
  const before = (await firestore.doc("cmsPosts/settings-post-0").get()).data();
  const visited = new Set(), publicFetch = settingsPublicFetch(home);
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, log, currentCodeRequest: scheduleFixture.request, fetchPublic: (url, options) => {
      visited.add(new URL(url).pathname); return publicFetch(url, options);
    } });
  expect(result).toEqual({ confirmed: true });
  const seconds = expect.any(Number);
  expect(log.info).toHaveBeenCalledExactlyOnceWith("Site update check", { operationId: settingsOperationId, confirmed: true,
    seconds: { prepare: seconds, readPosts: seconds, readPages: seconds, openPages: seconds, openPosts: seconds, lastCheck: seconds } });
  for (let index = 0; index < 62; index++) {
    expect(visited.has(`/posts/settings-story-${index}/`)).toBe(true);
    expect(visited.has(`/posts/old-settings-story-${index}/`)).toBe(false);
  }
  expect(visited.has("/posts/state-of-the-arts/")).toBe(false);
  const queue = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data();
  expect(queue.consumerReceipts.posts).toEqual(queue.consumerReceipts.pages);
  expect(queue.consumerReceipts.posts).toEqual(queue.consumerReceipts.home);
  expect(queue.consumerReceipts.posts).toMatchObject({ rendererSha: sha, contextRevision: 3, contextDigest: context.publicContextDigest(3) });
  expect((await firestore.doc("cmsPosts/settings-post-0").get()).data()).toEqual(before);
}, 45_000);

it.each(["unchanged", "changed Post roster", "staff retry", "in-flight staff retry"])("resumes a bounded settings proof with %s inputs", async change => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts(10);
  const queueRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const proofRef = queueRef.collection("confirmation").doc("page-consumers");
  const publicFetch = settingsPublicFetch(home);
  const visited = new Set(), pagesRead = new Set();
  let time = Date.now(), firstWake = true;
  const wakeOver = Promise.withResolvers();
  const options = { firestore, operationId: settingsOperationId, target, headers, now: () => time,
    currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      const path = new URL(url).pathname;
      if (!path.startsWith("/posts/")) pagesRead.add(path);
      else {
        const firstPost = !visited.size;
        visited.add(path);
        if (firstPost && firstWake) {
          const response = await publicFetch(url, options);
          // The eight Posts that are open reach this wake's deadline; the rest wait for the next wake.
          time += 45_000;
          if (change === "in-flight staff retry") await queueRef.update({ settingsRetryAt: Timestamp.now() });
          wakeOver.resolve();
          return response;
        }
        if (firstWake) await wakeOver.promise;
      }
      return publicFetch(url, options);
    } };
  expect(await settingsConfirmation.confirmNoBuildPageSettings(options)).toEqual({ confirmed: false });
  const firstBatch = [...visited], everyPage = [...pagesRead].sort();
  expect(firstBatch).toHaveLength(8);
  const checkpoint = (await proofRef.get()).data();
  if (change === "in-flight staff retry") {
    // The retry changes the proof key: no checkpoint is kept, and the deadline cut spends no attempt.
    expect(checkpoint).toMatchObject({ attempts: 0, status: "waiting", claim: null });
    expect(checkpoint.postCheckpoint).toBeUndefined();
    expect(checkpoint.failureReason).toBeUndefined();
  } else {
    expect(checkpoint).toMatchObject({ attempts: 0, status: "waiting", postCheckpoint: { verified: 8 } });
  }
  expect((await queueRef.get()).data().consumerReceipts).toBeUndefined();

  if (change === "changed Post roster") {
    // A withdrawal that keeps the published status changes the proof roster without changing the Home catalog.
    const prior = (await firestore.doc("cmsPosts/settings-post-0").get()).data();
    const slug = "withdrawn-settings-story";
    await firestore.doc("cmsPosts/withdrawn-settings-post").set({ ...prior, slug, previousSlugs: [], publiclyVisible: false, status: "published",
      published: { ...prior.published, metadata: { ...prior.published.metadata, slug, previousSlugs: [] } } });
  }
  if (change === "staff retry") await queueRef.update({ settingsRetryAt: Timestamp.now() });
  firstWake = false;
  time += 9_000;
  visited.clear();
  pagesRead.clear();
  expect(await settingsConfirmation.confirmNoBuildPageSettings(options)).toEqual({ confirmed: true });
  expect(visited.size).toBe(change === "unchanged" ? 2 : 10);
  // The first run verified every Page, so the next one reads only Home again. A retry of staff reads all of them (#2220).
  if (change.endsWith("staff retry")) expect([...pagesRead].sort()).toEqual(everyPage);
  else expect([...pagesRead].sort()).toEqual(["/", "/_home-sources.json"]);
  for (const path of firstBatch) expect(visited.has(path)).toBe(change !== "unchanged");
  const { consumerReceipts } = (await queueRef.get()).data();
  expect(consumerReceipts.posts).toEqual(consumerReceipts.pages);
  expect(consumerReceipts.posts).toEqual(consumerReceipts.home);

  visited.clear();
  expect(await settingsConfirmation.confirmNoBuildPageSettings(options)).toEqual({ confirmed: true });
  expect(visited.size).toBe(0);
}, 45_000);

it("confirms settings with a published custom-link Post while ignoring its later private link draft", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts(1);
  const ref = firestore.doc("cmsPosts/settings-post-0");
  await ref.update({ "published.metadata.contentLinkMode": "custom", "published.metadata.contentLinkUrl": "https://example.test/published-story",
    contentLinkMode: "custom", contentLinkUrl: "https://example.test/private-draft" });
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: settingsPublicFetch(home) });
  expect(result).toEqual({ confirmed: true });
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts.posts)
    .toMatchObject({ rendererSha: sha, contextRevision: 3 });
});

it("keeps an admitted subset pending and identifies a static Post even when Page/Home were already proved", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts();
  await firestore.doc(`${postOwnership.OWNER_COLLECTION}/settings-post-1`).delete();
  const exact = { rendererSha: sha, contextRevision: 3, contextDigest: state.contextDigest, verifiedAt: 1234 };
  const ref = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  await ref.update({ consumerReceipts: { pages: exact, home: exact } });
  const before = (await ref.get()).data();
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: settingsPublicFetch(home) });
  expect(result).toEqual({ confirmed: false, missingPosts: ["settings-post-1"] });
  expect((await ref.get()).data()).toEqual(before);
});

it("waits through production Post authority refresh before confirming the complete settings family", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts();
  const cached = new Map(), background = [], observed = [];
  let refused = false;
  const postWorker = createTransitionalPostReadWorker({ target, rendererSha: sha, rendererReady: true,
    cache: { async match(request) { return cached.get(request.url)?.clone(); },
      async put(request, response) { cached.set(request.url, response.clone()); } },
    waitUntil: task => background.push(task), fetchAsset: home.fetchAsset,
    getDecision: path => {
      if (path === "/posts/settings-story-0/" && !refused) {
        refused = true; throw new Error("Fixture authority network outage");
      }
      return postPublication.readNoBuildPostDecision({ firestore, path, rendererSha: sha });
    },
    render: async content => `<!doctype html><html><body>${content.posts[0].title}</body></html>` });
  const pageWorker = worker({ fetchAsset: home.fetchAsset });
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      const response = await (new URL(url).pathname.startsWith("/posts/") ? postWorker : pageWorker).fetch(new Request(url, options));
      if (new URL(url).pathname === "/posts/settings-story-0/") observed.push({ source: response.headers.get("x-njpbs-content-source"),
        pending: response.headers.get("x-njpbs-publication-refresh"), retry: response.headers.get("retry-after") });
      return response;
    } });
  await Promise.all(background);
  expect(observed[0]).toMatchObject({ pending: "pending", retry: "1" });
  expect(observed.at(-1)).toEqual({ source: "cms-no-build", pending: null, retry: null });
  expect(result).toEqual({ confirmed: true });
  const consumers = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts;
  expect(consumers.posts).toEqual(consumers.pages); expect(consumers.posts).toEqual(consumers.home);
});

it.each(["renderer", "context", "redirect", "bytes", "static"])("refuses a %s Post response without writing any consumer receipt", async change => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts();
  const publicFetch = settingsPublicFetch(home), log = { warn: vi.fn(), error: vi.fn() };
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId, log,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      const observed = await publicFetch(url, options);
      if (!new URL(url).pathname.endsWith("settings-story-1/")) return observed;
      // Drain the real Worker transport before changing its receipt. Cancelling
      // its unread transform would otherwise wait for the ten-second IO bound.
      const response = new Response(await observed.arrayBuffer(), { status: observed.status, headers: observed.headers });
      if (change === "renderer") response.headers.set("x-njpbs-renderer-sha", "b".repeat(40));
      if (change === "context") response.headers.set("x-njpbs-context-sha256", "f".repeat(64));
      if (change === "redirect") { await response.body?.cancel(); return new Response(null, { status: 308, headers: response.headers }); }
      if (change === "bytes" && response.status === 200) response.headers.set("x-njpbs-html-sha256", "f".repeat(64));
      if (change === "static") response.headers.delete("x-njpbs-content-source");
      return response;
    } })).toEqual({ confirmed: false, missingPosts: ["settings-post-1"] });
  const queueRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  expect((await queueRef.get()).data().consumerReceipts).toBeUndefined();
  expect((await queueRef.collection("confirmation").doc("page-consumers").get()).data()).toMatchObject({
    failureReason: { code: "post_readback_failed", causes: [{ name: "Error" }] }, openPosts: { ids: ["settings-post-1"], count: 1 } });
  // The log names the Post and the line that refused it.
  expect(log.warn).toHaveBeenCalledWith("Page consumer confirmation is unavailable", { missingPosts: ["settings-post-1"], missingPostCount: 1,
    causes: [expect.objectContaining({ source: expect.stringContaining(change === "bytes" ? "post-route-readback.js" : "no-build-post-settings-confirmation.js") })] });
});

it("reads every Post beside a faulty one, then only the faulty ones, and names them until they pass (#2164)", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts(20);
  const queueRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const proofRef = queueRef.collection("confirmation").doc("page-consumers");
  await queueRef.update({ consumerConfirmationPendingAt: FieldValue.serverTimestamp() });
  const publicFetch = settingsPublicFetch(home), log = { warn: vi.fn(), error: vi.fn() }, send = vi.fn(async () => {});
  const faulty = new Set(Array.from({ length: 12 }, (_, index) => `/posts/settings-story-${index}/`));
  let time = Date.now(), visited = new Set();
  const run = () => {
    visited = new Set();
    return settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId, target, headers, log,
      now: () => time, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
        const { pathname } = new URL(url);
        if (pathname.startsWith("/posts/")) visited.add(pathname);
        return faulty.has(pathname) ? new Response("Old", { status: 200 }) : publicFetch(url, options);
      } });
  };
  const openPosts = async () => {
    const [queue, proof] = (await firestore.getAll(queueRef, proofRef)).map((row) => row.data());
    return pageProof.readOpenPosts({ firestore, queue, proof });
  };
  const alert = () => alerts.checkConsumerProofAlerts({ firestore, send, now: () => time, log });
  expect((await run()).missingPosts).toHaveLength(12);
  expect(visited.size).toBe(20);
  const open = await openPosts();
  // The count stays true when the list is cut.
  expect(open.count).toBe(12);
  expect(open.posts).toHaveLength(10);
  expect(open.posts[0]).toMatchObject({ id: expect.stringMatching(/^settings-post-/), title: expect.any(String) });
  // Ten Posts are mended. The next run reads the twelve open ones, and no other.
  for (const path of [...faulty].slice(2)) faulty.delete(path);
  time = (await proofRef.get()).data().nextAttemptAt + 1;
  expect(await run()).toEqual({ confirmed: false, missingPosts: ["settings-post-0", "settings-post-1"] });
  expect(visited.size).toBe(12);
  expect((await openPosts()).count).toBe(2);
  for (let attempt = 0; attempt < 4; attempt++) {
    time = (await proofRef.get()).data().nextAttemptAt + 1;
    expect((await run()).confirmed).toBe(false);
    expect([...visited].sort()).toEqual([...faulty].sort());
    await alert();
  }
  // It continues past the four attempts of other failures, and the one alert names the Posts.
  expect((await proofRef.get()).data()).toMatchObject({ status: "waiting", attempts: 0, budgetEnds: 6 });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toContain("2 Posts fail their public check");
  expect(send.mock.calls[0][0]).toContain("(settings-post-1)");
  expect((await queueRef.get()).data().consumerReceipts).toBeUndefined();
  // When a Page input is missing, the update no longer waits for the Posts alone.
  const contextRef = firestore.doc("system/publicDeployment/contexts/public"), { externalInputs } = (await contextRef.get()).data();
  await contextRef.update({ externalInputs: FieldValue.delete() });
  time = (await proofRef.get()).data().nextAttemptAt + 1;
  expect((await run()).missingPages).toEqual(["live", "schedule"]);
  expect(await openPosts()).toBeNull();
  await contextRef.update({ externalInputs });
  faulty.clear();
  time = ((await proofRef.get()).data().nextAttemptAt ?? time) + 1;
  expect(await run()).toEqual({ confirmed: true });
  expect(visited.size).toBe(2);
  expect(await openPosts()).toBeNull();

  // Ten long titles still fit in one message.
  await Promise.all(open.posts.map(({ id }) => firestore.doc(`cmsPosts/${id}`).update({ "published.metadata.title": "T".repeat(500) })));
  const queue = (await queueRef.get()).data();
  await proofRef.set({ key: pageProof.proofKey(queue), budgetEnds: 4, openPosts: { ids: open.posts.map(({ id }) => id), count: 12 } });
  await queueRef.collection("alerts").doc("consumer-proof").delete();
  await queueRef.update({ consumerConfirmationPendingAt: FieldValue.serverTimestamp() });
  await alert();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].length).toBeLessThan(4_096);
}, 90_000);

it.each(["new Post", "withdrawal", "snapshot", "owner"])("refuses %s movement after public reads without acknowledging a subset", async change => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await seedSettingsPosts();
  const publicFetch = settingsPublicFetch(home);
  let moved = false;
  const proof = settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      const response = await publicFetch(url, options);
      if (!moved && new URL(url).pathname === "/posts/settings-story-1/") {
        moved = true;
        if (change === "new Post") {
          const next = (await firestore.doc("cmsPosts/settings-post-0").get()).data();
          next.published.metadata.slug = "new-settings-story";
          next.published.metadata.previousSlugs = [];
          await firestore.doc("cmsPosts/new-static-post").set(next);
        }
        if (change === "withdrawal") await firestore.doc("cmsPosts/settings-post-0").update({ publiclyVisible: false });
        if (change === "snapshot") await firestore.doc("cmsPosts/settings-post-0").update({ "published.metadata.title": "Changed public title" });
        if (change === "owner") await firestore.doc(`${postOwnership.OWNER_COLLECTION}/settings-post-0`).update({ operationId: "Z".repeat(20) });
      }
      return response;
    } });
  if (change === "new Post") await expect(proof).rejects.toThrow("The published Post roster or its public dependencies changed during the settings proof.");
  else await expect(proof).rejects.toThrow();
  expect(moved).toBe(true);
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts).toBeUndefined();
});

it.each([
  ["nothing", 0, []],
  ["a private draft edit", 1, ["cmsPosts/settings-post-0", { title: "Newer private draft" }]],
  ["one Post owner", 1, [`${postOwnership.OWNER_COLLECTION}/settings-post-0`, { ownedSlugs: ["settings-story-0", "old-settings-story-0", "older-story"] }]],
  ["the public context", 3, ["system/publicDeployment/contexts/public", { revision: 4 }]],
])("proves again only the Posts that %s changed after the first read", async (change, provedAgain, [path, update]) => {
  await seedFullPageCoverage();
  await seedSettingsPosts(3);
  const identity = { rendererSha: sha, contextRevision: 3, contextDigest: context.publicContextDigest(3) };
  const read = (proofs, onProof) => firestore.runTransaction(async native => {
    const proved = await proofReads.currentProofs(native, proofs);
    return postSettingsConfirmation.postSettingsCoverage({ firestore, transaction: proofReads.settingsProofTransaction(native),
      identity, target, proved, onProof });
  });
  const first = [], second = [];
  const coverage = await read([], proof => first.push(proof));
  expect(first.map(({ entry }) => entry.postId).sort()).toEqual(["settings-post-0", "settings-post-1", "settings-post-2"]);
  if (path) await firestore.doc(path).update(update);
  const again = await read(first, proof => second.push(proof));
  expect(second).toHaveLength(provedAgain);
  expect(again.entries).toHaveLength(3);
  if (["nothing", "a private draft edit"].includes(change)) expect(again).toEqual(coverage);
  else expect(again.entries).not.toEqual(coverage.entries);
}, 45_000);

it.each([[20, 22_800], [52, 42_800]])("models CODE IO and shared public-readback time for 20 Pages and %i cold Posts", async (posts, elapsed) => {
  vi.useFakeTimers();
  try {
    let active = 0, maximum = 0;
    const start = Date.now();
    // Coordinator production evidence, 2026-10-14: four CODE reads at 0.7 s,
    // 20 Page reads at up to 2.5 s (Home 2 s). A settings change makes
    // every Post a render-cache MISS: allow 5 s for each complete response.
    // Authority work is excluded. At 52 Posts the IO-only margin is 2.2 s;
    // that count is not a claim that the full confirmation can complete.
    await vi.advanceTimersByTimeAsync(4 * 700);
    const requests = [...Array.from({ length: 20 }, (_, id) => ({ id, latency: id === 0 ? 2_000 : 2_500 })),
      ...Array.from({ length: posts }, (_, id) => ({ id: id + 20, latency: 5_000 }))];
    const proof = postSettingsConfirmation.readSettingsProofs(requests, ({ id, latency }) =>
      new Promise(resolve => {
        maximum = Math.max(maximum, ++active);
        setTimeout(() => { active--; resolve(id); }, latency);
      }), { now: Date.now, deadline: start + 45_000 });
    await vi.advanceTimersByTimeAsync(elapsed - 2_800);
    expect(await proof).toEqual(Array.from({ length: posts + 20 }, (_, id) => id));
    expect(maximum).toBe(8); expect(Date.now() - start).toBe(elapsed);
  } finally { vi.useRealTimers(); }
});

it("opens the next Posts while a slow one is still open, and never more than eight", async () => {
  vi.useFakeTimers();
  try {
    let active = 0, maximum = 0;
    const start = Date.now();
    const proof = postSettingsConfirmation.readSettingsProofs(Array.from({ length: 57 }, (_, id) => id), id =>
      new Promise(resolve => {
        maximum = Math.max(maximum, ++active);
        setTimeout(() => { active--; resolve(id); }, id % 8 ? 1_000 : 5_000);
      }), { now: Date.now, deadline: start + 45_000 });
    let elapsed;
    const done = proof.then(() => { elapsed = Date.now() - start; });
    await vi.advanceTimersByTimeAsync(45_000);
    await done;
    expect(await proof).toEqual(Array.from({ length: 57 }, (_, id) => id));
    expect(maximum).toBe(8);
    // Groups of eight take 40 seconds here, because each group has one slow Post.
    expect(elapsed).toBeLessThan(20_000);
  } finally { vi.useRealTimers(); }
});

it("saves each Post that ended, also behind one that the wake cut, and reads only the others next time", async () => {
  const receipts = Array.from({ length: 12 }, (_, id) => ({ postId: `post-${id}`, receipt: { slug: `story-${id}`, rendererSha: sha,
    contextDigest: "c".repeat(64), sourceVersion: 1, operationId: "o", admissionRevision: 1 } }));
  const html = "<!doctype html><html><body>Story</body></html>";
  const htmlDigest = require("node:crypto").createHash("sha256").update(html).digest("hex");
  let time = 0, checkpoint, visited = [];
  const run = async cut => {
    visited = [];
    const deadline = time + 200;
    return postSettingsConfirmation.readPostSettingsProof({ coverage: { entries: receipts }, target, headers, deadline,
      now: () => time, proof: { postCheckpoint: checkpoint, recordPostCheckpoint: value => { checkpoint = value; } },
      fetchPublic: async (url, { signal }) => {
        const id = Number(/story-(\d+)/.exec(url)[1]);
        visited.push(id);
        if (cut && id === 2) await new Promise((_, reject) => signal.addEventListener("abort", () => { time = deadline; reject(signal.reason); }));
        return new Response(html, { status: id === 5 && cut ? 500 : 200,
          headers: { "x-njpbs-html-sha256": htmlDigest, "content-type": "text/html", "cache-control": "no-store", "x-njpbs-content-source": "cms-no-build",
            "x-njpbs-renderer-sha": sha, "x-njpbs-context-sha256": "c".repeat(64), "x-njpbs-source-version": "1",
            "x-njpbs-publication-operation": "o", "x-njpbs-admission-revision": "1" } });
      } });
  };
  expect(await run(true)).toEqual({ ready: false, advanced: true });
  expect(checkpoint).toMatchObject({ verified: 12, unread: [2], open: [5] });
  expect(await run(false)).toMatchObject({ ready: false, failed: ["post-5"] });
  expect(visited).toEqual([2]);
  expect(await run(false)).toEqual({ ready: true, advanced: true });
  expect(visited).toEqual([5]);
});

it("refuses when the shared public readback reaches its deadline", async () => {
  vi.useFakeTimers();
  try {
    const start = Date.now();
    // The timer can end its read while the wall clock still shows the prior millisecond.
    const deadline = start + 200;
    const now = () => Math.min(Date.now(), deadline - 1);
    const proof = postSettingsConfirmation.readSettingsProofs(["last-post"], (_post, signal) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("Aborted public read")))),
    { now, deadline });
    const refused = proof.catch(error => error);
    await vi.advanceTimersByTimeAsync(200);
    expect(postRecovery.endedByWake(await refused)).toBe(true);
    expect(Date.now() - start).toBe(200);
  } finally { vi.useRealTimers(); }
});

it("reports a genuine Post read failure before a sibling read the deadline cut (#1208)", async () => {
  vi.useFakeTimers();
  try {
    const proof = postSettingsConfirmation.readSettingsProofs(["stalled", "refused"], (entry, signal) => entry === "refused"
      ? Promise.reject(Object.assign(new Error("The Post's own read timed out"), { code: "public-read-timeout" }))
      : new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    { now: Date.now, deadline: Date.now() + 1_000 });
    const refused = proof.catch(error => error);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await refused).toMatchObject({ message: "The Post's own read timed out", code: "public-read-timeout" });
  } finally { vi.useRealTimers(); }
});

it("ends a pending Page read at the wake deadline and still reads all the others", async () => {
  vi.useFakeTimers();
  try {
    const deadline = Date.now() + 45_000;
    const now = () => Math.min(Date.now(), deadline - 1);
    const entries = Array.from({ length: 9 }, (_, index) => ({ pageId: index === 0 ? "schedule" : `page-${index}` }));
    const visited = [], failures = [];
    const proof = postSettingsConfirmation.readSettingsProofs(entries, (entry, signal) => {
      visited.push(entry.pageId);
      if (entry.pageId !== "schedule") return Promise.resolve({ kind: "page" });
      return recovery.readPublicPageReceipt({ state: { ...state, ownedPaths: [state.path] }, target, headers, signal,
        fetchPublic: async () => new Response("Pending Schedule", { headers: {
          "x-njpbs-content-source": "assets", "x-njpbs-publication-refresh": "pending", "retry-after": "1" } }) });
    }, { now, deadline, onFailure(entry, error) {
      failures.push({ pageId: entry.pageId, code: error.code });
      return { kind: "missing" };
    } });
    await vi.advanceTimersByTimeAsync(44_999);
    expect(failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await proof).toEqual([{ kind: "missing" }, ...Array.from({ length: 8 }, () => ({ kind: "page" }))]);
    expect(failures).toEqual([{ pageId: "schedule", code: "public-read-timeout" }]);
    expect(visited).toContain("page-8");
  } finally { vi.useRealTimers(); }
});

it.each(["missing", "disabled", "another renderer"])("keeps settings pending before immutable IO with %s Page capability", async mode => {
  const { settingsOperationId } = await seedFullPageCoverage();
  const ref = firestore.doc(ownership.PAGE_CAPABILITY_PATH);
  if (mode === "missing") await ref.delete();
  if (mode === "disabled") await ref.update({ servingEnabled: false });
  if (mode === "another renderer") await ref.update({ rendererSha: "f".repeat(40),
    terminalOwner: { schemaVersion: 1, transport: "page-no-build-v1", rendererSha: "f".repeat(40) } });
  const queueBefore = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data();
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request,
    fetchPublic: async () => { throw new Error("A closed Page lane cannot confirm settings"); } });
  expect(result).toMatchObject({ confirmed: false });
  expect(result.missingPages).toContain("home");
  expect(result.missingPages).toContain("schedule");
  expect(scheduleFixture.codeRequests()).toBe(0); expect(pageStorageBoundary.reads).toEqual([]);
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data()).toEqual(queueBefore);
});

it("repairs the owned Home picker while a missing Schedule packet leaves settings pending without CODE reads", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  await firestore.doc("system/publicDeployment/contexts/public").update({ "externalInputs.schedulePacket": FieldValue.delete() });
  const queueBefore = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data();
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })) });
  expect(result).toEqual({ confirmed: false, missingPages: ["live", "schedule"] });
  expect(scheduleFixture.codeRequests()).toBe(0);
  expect(pageStorageBoundary.reads.some(key => key.includes("/schedule-packets/"))).toBe(false);
  expect((await firestore.doc(`cmsHomeSourceCatalogs/${home.homeState.operationId}`).get()).data().page.contextRevision).toBe(3);
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data()).toEqual(queueBefore);
});

it("keeps cheap missing-input waits outside the Page proof budget and confirms when the packet arrives", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const contextRef = firestore.doc(context.PUBLIC_CONTEXT_PATH);
  const packet = (await contextRef.get()).data().externalInputs.schedulePacket;
  await contextRef.update({ "externalInputs.schedulePacket": FieldValue.delete() });
  const proofRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}/confirmation/page-consumers`);
  const log = { warn() {}, error() {} };
  let offset = 0;
  const options = { firestore, operationId: settingsOperationId, target, headers, log, now: () => Date.now() + offset,
    currentCodeRequest: scheduleFixture.request, fetchPublic: settingsPublicFetch(home) };
  for (let wake = 0; wake < 6; wake++) {
    expect(await settingsConfirmation.confirmNoBuildPageSettings(options))
      .toEqual({ confirmed: false, missingPages: ["live", "schedule"] });
    expect((await proofRef.get()).data()).toMatchObject({ status: "waiting", attempts: 0, nextAttemptAt: null });
    offset += 5 * 60_000;
  }
  expect(scheduleFixture.codeRequests()).toBe(0);
  await contextRef.update({ "externalInputs.schedulePacket": packet });
  offset = 0;
  expect(await settingsConfirmation.confirmNoBuildPageSettings(options)).toEqual({ confirmed: true });
  expect((await proofRef.get()).data()).toMatchObject({ status: "verified", attempts: 1 });
});

it("confirms full Page/Home settings through the actual settings owner reader", async () => {
  const { home, id, settingsOperationId, settingsDocument } = await seedFullPageCoverage();
  for (const path of ["/schedule/", "/live/"]) {
    const decision = await serving.readNoBuildPageDecision({ firestore, path, rendererSha: sha, currentCodeRequest: scheduleFixture.request });
    await expect(projectPublicPageContextRead(decision.renderContext, sha, new Date())).resolves.toMatchObject({
      target: { pagePath: path, source: "site" } });
    const response = await worker({ fetchAsset: home.fetchAsset }).fetch(new Request(`${target.origin}${path}`));
    expect({ path, status: response.status, source: response.headers.get("x-njpbs-content-source") })
      .toEqual({ path, status: 200, source: "cms-page-context" });
  }
  let finalPhase = false, finalAttempts = 0, finalCodeReads, finalStorageReads;
  const guardedFirestore = new Proxy(firestore, { get(object, key) {
    if (key === "runTransaction") return (callback, options) => object.runTransaction(async transaction => {
      const final = finalPhase && options?.readOnly !== true;
      if (final) finalAttempts++;
      const result = await callback(transaction);
      if (final && finalAttempts === 1) throw Object.assign(new Error("Fixture final SDK abort"), { code: 10 });
      // Lease settlement follows the completed receipt transaction.
      if (final) finalPhase = false;
      return result;
    }, options);
    const value = Reflect.get(object, key); return typeof value === "function" ? value.bind(object) : value;
  } });
  const publicFetchForProof = fetchPublic(worker({ fetchAsset: home.fetchAsset }));
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore: guardedFirestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      const response = await publicFetchForProof(url, options);
      if (new URL(url).pathname === "/schedule/") {
        finalPhase = true; finalCodeReads = scheduleFixture.codeReads(); finalStorageReads = scheduleFixture.boundary.reads.length;
        scheduleFixture.refuseCode(); scheduleFixture.boundary.refuseReads(true);
      }
      return response;
    } });
  expect(result).toEqual({ confirmed: true });
  expect(finalAttempts).toBe(2);
  expect(scheduleFixture.codeReads()).toBe(finalCodeReads);
  expect(scheduleFixture.boundary.reads.length).toBe(finalStorageReads);
  expect(scheduleFixture.codeReads()).toBeGreaterThanOrEqual(2);
  expect(scheduleFixture.boundary.writes).toEqual([]);
  const accepted = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data();
  expect(accepted.consumerReceipts).toMatchObject({ pages: { rendererSha: sha, contextRevision: 3 }, home: { rendererSha: sha, contextRevision: 3 } });
  expect((await firestore.doc(`cmsSettings/${id}`).get()).data()).toEqual(settingsDocument);
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: async () => { throw new Error("An exact completed consumer must not repeat public proof"); } }))
    .toEqual({ confirmed: true });
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data()).toEqual(accepted);
  scheduleFixture.allowCode(); scheduleFixture.boundary.refuseReads(false);
  await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).update({ consumerReceipts: {} });
  const ownerRows = await firestore.collection(ownership.PAGE_OWNER_COLLECTION).get();
  const expectedReads = ownerRows.docs.reduce((count, row) => count + row.data().ownedPaths.length, 0) + 2;
  let reads = 0;
  const publicFetch = fetchPublic(worker({ fetchAsset: home.fetchAsset }));
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      const response = await publicFetch(url, options);
      if (++reads === expectedReads) await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 4 });
      return response;
    } })).toEqual({ confirmed: false });
  expect(reads).toBe(expectedReads);
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts).toEqual({});
});

it("proves settings Page/Home consumers on the context queue event without waiting for the minute scheduler", async () => {
  const { home, settingsOperationId } = await seedFullPageCoverage();
  const ref = firestore.doc(`cmsPublishQueue/${settingsOperationId}`);
  const handler = confirmation.createNoBuildPostConfirmationHandler({ firestore, readback: () => ({ target, headers }),
    fetchPublic: fetchPublic(worker({ fetchAsset: home.fetchAsset })), currentCodeRequest: scheduleFixture.request });
  const written = (await ref.get()).data();
  await handler({ params: { queueId: settingsOperationId }, data: { after: { data: () => written } } });
  const accepted = (await ref.get()).data();
  expect(accepted.consumerReceipts).toMatchObject({ pages: { rendererSha: sha, contextRevision: 3 }, home: { rendererSha: sha, contextRevision: 3 } });
  expect(accepted.status).toBe("pending");
});

async function seedLibraryCardConsumerProof() {
  const fixture = await seedFullPageCoverage();
  await seedSettingsPosts(2);
  const cardOwner = (await import("../../functions/lib/no-build-library-card-publication.js")).default;
  const { shapeJoinedRecord } = await import("../../functions/lib/joined-records.js");
  const { createHash } = await import("node:crypto");
  const id = "newsletter-consumer-proof";
  const approved = { id, type: "newsletter", status: "approved", version: 3,
    title: "Approved newsletter", signupUrl: "https://example.test/join", publiclyVisible: true };
  const entry = { collection: "cmsPosts", documentId: id, action: "approve", after: approved };
  await firestore.doc(`cmsPosts/${id}`).set(approved);
  await firestore.doc("cmsVersionHistory/card-consumer-proof").set(entry);
  const blocks = [{ id: "approved-card", type: "record_card", order: 0, visible: true,
    data: { recordKind: "newsletter", recordId: id, variant: "card" } }];
  const page = (await firestore.doc(`cmsPages/${pageId}`).get()).data();
  page.published.blocks = blocks;
  await firestore.doc(`cmsPages/${pageId}`).update({ published: page.published });
  const snapshotDigest = ownership.digest(page.published);
  await ownerRef().update({ snapshotDigest });
  await queueRef().update({ "noBuildPage.snapshotDigest": snapshotDigest });
  await firestore.doc("cmsPosts/settings-post-0").update({ "published.blocks": blocks });
  const projection = shapeJoinedRecord(id, approved, [entry]);
  const operationId = cardOwner.operationIdFor(id, 3, "approve");
  const identity = { schemaVersion: 1, kind: "newsletter", recordId: id, action: "approve", sourceVersion: 3,
    withdrawal: false, operationId, originalOperationId: operationId, rendererSha: sha,
    contextRevision: 3, contextDigest: context.publicContextDigest(3),
    cardDigest: createHash("sha256").update(JSON.stringify(projection.approvedLibraryVersion)).digest("hex") };
  await firestore.doc(`cmsPublishQueue/${operationId}`).set({ transport: "public-context-no-build-v1", status: "pending",
    runtime: state.runtime, publicContext: { operationId, contextRevision: 3, contextDigest: identity.contextDigest }, libraryCardPublication: identity });
  return { ...fixture, id, operationId };
}

it("proves Page/Home/Post library card consumers at the same exact public context", async () => {
  const { home, operationId } = await seedLibraryCardConsumerProof();
  const page = await serving.readNoBuildPageDecision({ firestore, path: "/proof-page/", rendererSha: sha });
  const post = await postPublication.readNoBuildPostDecision({ firestore, path: "/posts/settings-story-0/", rendererSha: sha });
  expect(page.published.joinedRecords[0].approvedLibraryVersion.title).toBe("Approved newsletter");
  expect(post.published.joinedRecords[0].approvedLibraryVersion.title).toBe("Approved newsletter");
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: settingsPublicFetch(home) });
  expect(result).toEqual({ confirmed: true });
  const queue = (await firestore.doc(`cmsPublishQueue/${operationId}`).get()).data();
  expect(queue.consumerReceipts.pages).toEqual(queue.consumerReceipts.home);
  expect(queue.consumerReceipts.pages).toEqual(queue.consumerReceipts.posts);
  expect(queue.consumerReceipts.posts).toMatchObject({ rendererSha: sha, contextRevision: 3, contextDigest: context.publicContextDigest(3) });
  expect(queue.settingsPublication).toBeUndefined();
}, 45_000);

it("refuses library card confirmation when approval is revoked during public reads", async () => {
  const { home, id, operationId } = await seedLibraryCardConsumerProof();
  const read = settingsPublicFetch(home);
  let revoked = false;
  await expect(settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      if (!revoked) {
        revoked = true;
        await firestore.doc(`cmsPosts/${id}`).update({ status: "archived", version: 4, publiclyVisible: false });
      }
      return read(url, options);
    } })).rejects.toThrow("replaced");
  expect((await firestore.doc(`cmsPublishQueue/${operationId}`).get()).data().consumerReceipts).toBeUndefined();
}, 45_000);

async function seedCodeCardConsumerProof(customLink = false) {
  const fixture = await seedLibraryCardConsumerProof();
  if (customLink) await firestore.doc("cmsPosts/settings-post-0").update({ "published.metadata.contentLinkMode": "custom",
    "published.metadata.contentLinkUrl": "https://example.test/code-story" });
  const post = (await firestore.doc("cmsPosts/settings-post-0").get()).data();
  await firestore.doc(`${postOwnership.OWNER_COLLECTION}/settings-post-0`).delete();
  await scheduleFixture.close();
  scheduleFixture = await schedulePacketFixture({ firestore, rendererSha: sha, boundary: pageStorageBoundary,
    includeHomeSources: true, postDocuments: [{ ...post, id: "settings-post-0" }] });
  const consumer = (await import("../../functions/lib/no-build-code-post-consumer.js")).default;
  const { createNoBuildCodePostWorker } = await import("../../workers/src/no-build-code-post-worker");
  const code = createNoBuildCodePostWorker({ rendererSha: sha, target, readWithdrawal: async () => null,
    getDecision: path => consumer.readCodePostConsumer({ firestore, path, rendererSha: sha, currentCodeRequest: scheduleFixture.request }),
    render: async content => `<!doctype html><html><body>${content.recordCards[0].title}</body></html>` });
  const other = settingsPublicFetch(fixture.home);
  const read = async (url, options) => new URL(url).pathname === "/posts/settings-story-0/"
    ? code.fetch(new Request(url, options)) : other(url, options);
  return { ...fixture, read };
}

it("confirms library card consumers in genuine retained CODE Post frames without a Post owner", async () => {
  const { operationId, read } = await seedCodeCardConsumerProof();
  const post = await read(`${target.origin}/posts/settings-story-0/`);
  expect(post.headers.get("x-njpbs-content-source")).toBe("cms-code-post-context");
  expect(await post.text()).toContain("Approved newsletter");
  const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: read });
  expect(result).toEqual({ confirmed: true });
  const queue = (await firestore.doc(`cmsPublishQueue/${operationId}`).get()).data();
  expect(queue.consumerReceipts.posts).toEqual(queue.consumerReceipts.pages);
  expect((await firestore.doc(`${postOwnership.OWNER_COLLECTION}/settings-post-0`).get()).exists).toBe(false);
}, 45_000);

it("confirms settings consumers in a custom-link CODE Post frame", async () => {
  const { operationId, read } = await seedCodeCardConsumerProof(true);
  const response = await read(`${target.origin}/posts/settings-story-0/`);
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("https://example.test/code-story");
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: read })).toEqual({ confirmed: true });
});

it("rejects a mismatched CODE card input seal without partial consumer receipts", async () => {
  const { operationId, read } = await seedCodeCardConsumerProof();
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: async (url, options) => {
      const response = await read(url, options);
      if (new URL(url).pathname !== "/posts/settings-story-0/") return response;
      const changed = new Headers(response.headers);
      changed.set("x-njpbs-input-source-sha256", "f".repeat(64));
      return new Response(response.body, { status: response.status, headers: changed });
    } })).toEqual({ confirmed: false, missingPosts: ["settings-post-0"] });
  expect((await firestore.doc(`cmsPublishQueue/${operationId}`).get()).data().consumerReceipts).toBeUndefined();
}, 45_000);


it.each(["program", "event"].flatMap(kind => ["/proof-page/", "/", "/posts/settings-story-0/"].map(failedPath => ({ kind, failedPath }))))(
  "recovers $kind consumers after a preparation successor loses $failedPath confirmation", async ({ kind, failedPath }) => {
  const previousEnvironment = process.env.CMS_DEPLOYMENT_ENVIRONMENT;
  process.env.CMS_DEPLOYMENT_ENVIRONMENT = "development";
  try {
    const { home } = await seedFullPageCoverage();
    await seedSettingsPosts(1);
    await firestore.doc("cmsPosts/program-fixture").delete();
    const recordPublication = require("../../functions/lib/no-build-record-publication");
    const recordConfirmation = require("../../functions/lib/no-build-record-confirmation");
    const recordCapability = require("../../functions/lib/no-build-record-capability");
    const aggregate = require("../../functions/lib/public-context-publication");
    const background = require("../../functions/lib/post-background-outputs");
    const publicContent = require("../../functions/public-content");
    const media = require("../../functions/lib/media-contract");
    const { recordDocument, asset } = await import("../../site/tests/fixtures/published-records/fixtures");
    const recordId = "record-recovery", recordOperationId = "R".repeat(20), runtime = state.runtime;
    await firestore.doc("cmsPosts/settings-post-0").update({ "published.blocks": [{ id: "record-card", type: "record_card", order: 0, visible: true,
      data: { recordKind: kind, recordId } }] });
    const original = recordDocument(kind, recordId);
    const next = { ...original, version: 10, status: "published", publiclyVisible: true, publishAt: "2026-10-23T12:00:00.000Z",
      published: snapshots.createPublishedSnapshot({ collection: "cmsPosts", document: { ...original.published.metadata, version: 10 },
        publishedBy: "editor", publishedAt: "2026-10-23T12:00:00.000Z" }),
      publicSourceVersion: null, publishBuildPending: true, publishBuildQueueId: recordOperationId };
    await firestore.doc(recordCapability.CAPABILITY_PATH).set({ schemaVersion: 1, rendererSha: sha, servingEnabled: true, generation: 2,
      families: ["programs", "events"], terminalOwner: { schemaVersion: 1, rendererSha: sha, transport: "public-context-no-build-v1" } });
    await firestore.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: sha, serializerId: target.serializerId });
    // Acceptance advances to the context already qualified by the Page fixtures.
    await firestore.doc(context.PUBLIC_CONTEXT_PATH).update({ revision: 2 });
    const art = { lifecycle: "active", source: "site_seed", url: asset.url, mimeType: asset.mimeType,
      width: asset.width, height: asset.height, altText: "Public art" };
    await firestore.doc("media_assets/record-art").set(art);
    await firestore.doc("media_assets_public/record-art").set(media.mediaProjection(art));
    const identity = await firestore.runTransaction(async transaction => {
      const work = await recordPublication.prepareNoBuildRecordPublication({ firestore, transaction, collection: "cmsPosts", documentId: recordId,
        nextDocument: next, queueRef: firestore.doc(`cmsPublishQueue/${recordOperationId}`), actor,
        config: { valid: true, enabled: true, admissionRevision: 2, families: { programs: { mode: "all" }, events: { mode: "all" } } } });
      transaction.set(firestore.doc(`cmsPosts/${recordId}`), next); work.write(); return work.operation;
    });
    const joinedPage = (await firestore.doc(`cmsPages/${pageId}`).get()).data();
    joinedPage.published.blocks.push({ id: "pending-record-card", type: "record_card", order: joinedPage.published.blocks.length,
      visible: true, data: { recordKind: kind, recordId } });
    await firestore.doc(`cmsPages/${pageId}`).update({ published: joinedPage.published });
    await ownerRef().update({ snapshotDigest: ownership.digest(joinedPage.published) });
    const objects = new Map();
    const artifacts = { async put(key, bytes) { if (!objects.has(key)) objects.set(key, Buffer.from(bytes)); }, async get(key) { return objects.get(key) ?? null; } };
    const paths = { listings: ["/posts/"], authors: ["/authors/example/"], feed: ["/feeds/news.xml"], contentApi: ["/api/v1/content.json"],
      sitemap: ["/sitemap-index.xml"], search: ["/pagefind/pagefind.js", "/search/meaning-index.json"],
      [identity.family]: [...(kind === "program" ? ["/programs/", "/shows/"] : ["/events/"]), ...identity.ownedPaths] };
    const outputs = background.createPostBackgroundOutputs({ firestore, runtime, enabled: true, postIds: [], recoveryOutputs: Object.keys(paths), artifacts,
      readContextInTransaction: transaction => context.readPublicBackgroundContextInTransaction(transaction, firestore),
      build: async task => ({ input: { kind: "public-background", rendererSha: sha, contextDigest: identity.contextDigest, routes: [] },
        files: paths[task.output].map(path => ({ path, bytes: `<!doctype html><html><main>${path}</main></html>`, contentType: "text/html; charset=utf-8" })) }) });
    await outputs.recover();
    expect(await aggregate.settlePublicContext({ firestore, operationId: recordOperationId, runtime })).toBe(true);
    await firestore.runTransaction(async transaction => { (await aggregate.retryPublicContextInTransaction({ firestore, transaction, operationId: recordOperationId, runtime }))(); });
    const pointer = (await firestore.doc(aggregate.CURRENT_PATH).get()).data();
    expect(pointer.operationId).not.toBe(recordOperationId);
    await firestore.doc(`cmsPublishQueue/${pointer.operationId}/backgroundPreparation/${identity.contextDigest}`).set({
      schemaVersion: 1, status: "verified", runtime, contextDigest: identity.contextDigest, preparedDigest: "b".repeat(64), admissionRevision: null,
      reservation: { commitSha: sha, buildBatchId: "fixture", generation: 2, cutoffAt: new Date() } });
    expect(await aggregate.settlePublicContext({ firestore, operationId: pointer.operationId, runtime })).toBe(true);
    let fail = true;
    const visited = new Set(), pageAndPost = settingsPublicFetch(home);
    const read = async (url, options) => {
      const path = new URL(url).pathname; visited.add(path);
      if (fail && path === failedPath) throw new Error("Transient consumer response loss");
      if (!path.startsWith("/programs/") && !path.startsWith("/shows/") && !path.startsWith("/events/")) return pageAndPost(url, options);
      const reply = { body: null, statusCode: 0, set() { return this; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
      await publicContent.createCmsGetPublicPageHandler({ firestore, backgroundArtifacts: artifacts, log: { error() {}, warn() {} } })({ method: "POST",
        body: { mode: "no-build-post-v1", path, rendererSha: sha } }, reply);
      expect(reply.statusCode).toBe(200);
      return new Response(Buffer.from(reply.body.bytes, "base64"), { status: reply.body.status, headers: reply.body.headers });
    };
    const options = { firestore, target, headers, artifacts, fetchPublic: read, currentCodeRequest: scheduleFixture.request };
    const handler = confirmation.createNoBuildPostConfirmationHandler({ firestore, readback: () => ({ target, headers }),
      fetchPublic: read, currentCodeRequest: scheduleFixture.request, artifacts });
    const ref = firestore.doc(`cmsPublishQueue/${recordOperationId}`);
    await handler({ params: { queueId: ref.id }, data: { after: await ref.get() } });
    expect(visited.has(failedPath)).toBe(true);
    expect((await firestore.doc(`cmsPosts/${recordId}`).get()).data().publishBuildPending).toBe(true);
    fail = false; visited.clear();
    expect(await recordConfirmation.recoverNoBuildRecordPublication({ ...options, now: () => Date.now() + 60_001 })).toEqual({ confirmed: true });
    expect(visited.has(failedPath)).toBe(true);
    expect(recordPublication.recordPublicationReceipt((await ref.get()).data())).toMatchObject({ status: "success", missingConsumers: [] });
    expect((await firestore.doc(`cmsPosts/${recordId}`).get()).data()).toMatchObject({ publishBuildPending: false, publishBuildQueueId: null,
      publishBuildSettlement: { recordQueueId: recordOperationId, sourceVersion: 10, status: "success" } });
  } finally {
    if (previousEnvironment === undefined) delete process.env.CMS_DEPLOYMENT_ENVIRONMENT;
    else process.env.CMS_DEPLOYMENT_ENVIRONMENT = previousEnvironment;
  }
}, 45_000);

async function seedProductionSweep() {
  const seeded = await seedFullPageCoverage();
  for (const id of ["public-meetings", "schedule"]) {
    const row = pageDocument(id);
    row.publiclyVisible = true;
    const old = (await firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/${id}`).get()).data();
    const current = { ...(old ?? state), pageId: id, operationId: ownership.digest(id).slice(0, 20),
      sourceVersion: row.published.sourceVersion, snapshotDigest: ownership.digest(row.published),
      path: id === "schedule" ? "/schedule/" : "/meeting-notices/",
      ownedPaths: id === "schedule" ? ["/schedule/"] : ["/meeting-notices/", "/public-meetings/"], visible: true };
    delete current.durableWithdrawal;
    await firestore.doc(`cmsPages/${id}`).set(row);
    await firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/${id}`).set(current);
    for (const path of current.ownedPaths) await ownership.pageRouteRef(firestore, path).set({ schemaVersion: 1, pageId: id, path });
  }
  // Production has settled queues, retained owners and a context wake. The
  // owner revisions predate the currently served public context.
  await firestore.doc("system/publicDeployment/contexts/public").update({ revision: 660 });
  await firestore.doc("system/noBuildPostAdmission").update({ revision: 7 });
  const identity = { contextRevision: 660, contextDigest: context.publicContextDigest(660) };
  await firestore.doc(`cmsPublishQueue/${seeded.settingsOperationId}`).update({ status: "success",
    "settingsPublication.contextRevision": identity.contextRevision, "settingsPublication.contextDigest": identity.contextDigest,
    "publicContext.contextRevision": identity.contextRevision, "publicContext.contextDigest": identity.contextDigest });
  await firestore.doc("system/publicDeployment/aggregateContexts/current").set({ reason: "context",
    operationId: seeded.settingsOperationId, ...identity, servingEstablished: true });
  await queueRef().update({ status: "success" });
  await firestore.doc(`cmsPublishQueue/${seeded.home.homeState.operationId}`).update({ status: "success" });
  await firestore.doc(`${ownership.PAGE_OWNER_COLLECTION}/home`).update({ "homeRefresh.status": "verified" });
  return seeded;
}

it("repairs the minute context sweep through the production legacy owned Page redirect", async () => {
  const { home, settingsOperationId } = await seedProductionSweep();
  const publicFetch = settingsPublicFetch(home), visited = [];
  await confirmation.recoverNoBuildPublications({ firestore, readback: () => ({ target, headers }),
    config: () => ({ zoneId: "f".repeat(32), token: "fixture-token" }), currentCodeRequest: scheduleFixture.request,
    fetchPublic: async (url, options) => {
      const path = new URL(url).pathname; visited.push(path);
      return path === "/public-meetings/" ? new Response(null, { status: 301,
        headers: { location: `${target.origin}/meeting-notices/` } }) : publicFetch(url, options);
    } });
  expect(visited).toContain("/meeting-notices/");
  expect(visited).toContain("/public-meetings/");
  const queue = (await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data();
  expect(queue.consumerReceipts).toMatchObject({ pages: { ...contextIdentity() }, home: { ...contextIdentity() }, posts: { ...contextIdentity() } });
});

function contextIdentity() {
  return { rendererSha: sha, contextRevision: 660, contextDigest: context.publicContextDigest(660) };
}

it("reports the refusing Schedule owner and continues later Page proofs in a production-shaped sweep", async () => {
  const { home, settingsOperationId } = await seedProductionSweep();
  const proofRef = firestore.doc(`cmsPublishQueue/${settingsOperationId}/confirmation/page-consumers`);
  const publicFetch = settingsPublicFetch(home), visited = [], warnings = [];
  const fetchObserved = async (url, options) => {
    const path = new URL(url).pathname; visited.push(path);
    if (path === "/public-meetings/") return new Response(null, { status: 301,
      headers: { location: `${target.origin}/meeting-notices/` } });
    // October 26 production GET: Assets has no publication, snapshot, renderer
    // or context receipt. A readable static Schedule cannot confirm its owner.
    // Fail the repeat GET to keep this diagnostic test below half its timeout;
    // the fake-clock case above covers a permanently pending fallback.
    if (path === "/schedule/") return visited.filter(path => path === "/schedule/").length % 2 === 0
      ? new Response("Unavailable", { status: 503 })
      : new Response("<!doctype html><html>Static Schedule</html>", { headers: {
        "cache-control": "no-store", "content-type": "text/html", "x-njpbs-content-source": "assets",
        "x-njpbs-publication-refresh": "pending", "retry-after": "1" } });
    return publicFetch(url, options);
  };
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, fetchPublic: fetchObserved,
    log: { warn(message, fields) { warnings.push({ message, ...fields }); } } }))
    .toEqual({ confirmed: false, missingPages: ["schedule"] });
  expect(warnings).toEqual([{ message: "Page consumer confirmation is unavailable", missingPages: ["schedule"], missingPageCount: 1,
    failures: [{ pageId: "schedule", causes: [{ name: "Error", source: expect.stringMatching(/^lib\/no-build-page-recovery\.js:\d+:\d+$/) }] }] },
    { message: "Page consumer confirmation incomplete", operationId: settingsOperationId, missingPageCount: 1, missingPostCount: 0 }]);
  expect((await proofRef.get()).data().failureReason).toEqual({ code: "page_readback_failed", causes: [{ name: "Error" }] });
  expect(visited).toContain("/watch/");
  await expect(confirmation.recoverNoBuildPublications({ firestore, readback: () => ({ target, headers }),
    config: () => ({ zoneId: "f".repeat(32), token: "fixture-token" }), currentCodeRequest: scheduleFixture.request,
    fetchPublic: fetchObserved })).resolves.toBeUndefined();
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts).toBeUndefined();
  // A later Post failure must retain the earlier bounded Schedule diagnosis.
  await seedSettingsPosts(1);
  warnings.length = 0;
  expect(await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
    target, headers, currentCodeRequest: scheduleFixture.request, now: () => Date.now() + 60_001,
    log: { warn(message, fields) { warnings.push({ message, ...fields }); } },
    fetchPublic: (url, options) => {
      if (new URL(url).pathname.startsWith("/posts/")) throw Object.assign(new Error("Unreported private network detail"), {
        code: "unavailable", status: 503,
      });
      return fetchObserved(url, options);
    } })).toEqual({ confirmed: false, missingPages: ["schedule"] });
  expect(warnings).toHaveLength(3);
  expect(warnings[0]).toMatchObject({ missingPosts: ["settings-post-0"], causes: [{ name: "Error", code: "unavailable", status: 503 }] });
  expect(warnings[1]).toMatchObject({ missingPages: ["schedule"], failures: [{ pageId: "schedule", causes: [{ name: "Error" }] }] });
  expect(JSON.stringify(warnings)).not.toContain("Unreported private network detail");
  // A Page is open too, so the stories alone do not explain the wait.
  expect((await proofRef.get()).data()).toMatchObject({ status: "failed", failureReason: { code: "page_readback_failed" } });
  expect((await proofRef.get()).data()).not.toHaveProperty("openPosts");
  expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts).toBeUndefined();
});

function pageHtmlOfSize(size) {
  const prefix = "<!doctype html><html><body>", suffix = "</body></html>";
  return prefix + "x".repeat(size - prefix.length - suffix.length) + suffix;
}

it.each([2 * 1024 * 1024 + 1, 4 * 1024 * 1024, 4 * 1024 * 1024 + 1])(
  "keeps Page publication and byte verification bounded at %i HTML bytes", async size => {
    const html = pageHtmlOfSize(size);
    const read = fetchPublic(worker({ html }));
    let oversizedFallback = false;
    // The oversized case uses an injected clock that passes the deadline at the first public read, after the claim.
    let time = Date.now();
    const deadline = time + 2_000;
    await recover({ ...(size > 4 * 1024 * 1024 ? { now: () => time, deadline } : {}),
      fetchPublic: async (url, options) => {
        time = deadline;
        const response = await read(url, options);
        if (size > 4 * 1024 * 1024 && new URL(url).pathname === state.path) {
          expect(response.headers.get("x-njpbs-content-source")).toBe("assets");
          expect(response.headers.get("x-njpbs-publication-refresh")).toBe("pending");
          oversizedFallback = true;
        }
        return response;
      } });
    const queue = (await queueRef().get()).data();
    if (size <= 4 * 1024 * 1024) {
      expect(queue.status).toBe("success");
      expect(queue.publicReceipt.routes[0].status).toBe(200);
      expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().publishBuildPending).toBe(false);
    } else {
      expect(oversizedFallback).toBe(true);
      expect(queue.status).toBe("pending");
      expect(queue.publicReceipt).toBeUndefined();
      expect((await firestore.doc(`cmsPages/${pageId}`).get()).data().publishBuildPending).toBe(true);
    }
  });

it.each([4 * 1024 * 1024, 4 * 1024 * 1024 + 1])(
  "keeps an unowned Schedule context and settings proof bounded at %i HTML bytes", async size => {
    const { home, settingsOperationId } = await seedFullPageCoverage();
    const html = pageHtmlOfSize(size);
    const read = fetchPublic(worker({ fetchAsset: home.fetchAsset, contextHtml: content =>
      content.target.documentId === "schedule" ? html : "<!doctype html><html>Other context</html>" }));
    let scheduleReads = 0;
    const result = await settingsConfirmation.confirmNoBuildPageSettings({ firestore, operationId: settingsOperationId,
      target, headers, currentCodeRequest: scheduleFixture.request,
      fetchPublic: async (url, options) => {
        const schedule = new URL(url).pathname === "/schedule/";
        // After observing the real oversized fallback, fail the repeat network
        // read. The short-deadline tests cover a permanently pending response.
        if (schedule && ++scheduleReads > 1) throw new Error("Schedule refresh unavailable");
        const response = await read(url, options);
        if (schedule && size > 4 * 1024 * 1024) {
          expect(response.headers.get("x-njpbs-content-source")).toBe("assets");
          expect(response.headers.get("x-njpbs-publication-refresh")).toBe("pending");
        }
        return response;
      } });
    if (size <= 4 * 1024 * 1024) {
      expect(result).toEqual({ confirmed: true });
      expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts.pages).toBeDefined();
    } else {
      expect(result).toEqual({ confirmed: false, missingPages: ["schedule"] });
      expect(scheduleReads).toBe(2);
      expect((await firestore.doc(`cmsPublishQueue/${settingsOperationId}`).get()).data().consumerReceipts).toBeUndefined();
    }
  });

// #4105: manual recovery uses the same public Worker and real emulator authority.
async function checkAgain(options = {}) {
  const response = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
  const handler = recheckEndpoint.createCmsRecheckPublicationHandler({ firestore,
    requirePrincipalFn: async () => ({ ...actor, emailVerified: true }),
    readbackFn: () => ({ target, headers }), fetchPublic: fetchPublic(worker()), ...options });
  await handler({ method: "POST", body: { queueId: operationId }, headers: {} }, response);
  return response;
}
async function failPage(status = "failed") {
  await queueRef().update({ status, attempts: 4, nextAttemptAt: null, error: "Public Page confirmation is unavailable" });
}
it.each(["failed", "public_unconfirmed"])("Check again confirms a %s Page late and audits once", async status => {
  await failPage(status);
  const before = (await firestore.doc(`cmsPages/${pageId}`).get()).data();
  expect(await checkAgain()).toMatchObject({ code: 200, body: { outcome: "confirmed_late" } });
  const record = (await firestore.doc(`cmsPages/${pageId}`).get()).data();
  expect(record).toMatchObject({ title: before.title, version: before.version, published: before.published,
    publishBuildPending: false, publishBuildQueueId: null, publicSourceVersion: 7,
    publishBuildSettlement: { status: "success", pageReceipt: { operationId, sourceVersion: 7, visible: true } } });
  expect((await queueRef().get()).data()).toMatchObject({ status: "success", attempts: 4, nextAttemptAt: null,
    lastPublicCheck: { outcome: "confirmed_late", actorUid: actor.uid } });
  expect(await checkAgain()).toMatchObject({ code: 409 });
  const audits = await firestore.collection("admin_logs").get();
  expect(audits.size).toBe(1);
  expect(audits.docs[0].data()).toMatchObject({ action: "cms.publicationRechecked", actorUid: actor.uid,
    target: operationId, after: { outcome: "confirmed_late", operationId, sourceVersion: 7 } });
});
it("Check again supersedes an old Page only after proving the newer publication live", async () => {
  await failPage();
  const successor = "B".repeat(20);
  const published = snapshots.createPublishedSnapshot({ collection: "cmsPages", document: { ...document, version: 8 },
    publishedAt: "2026-10-27T10:00:00.000Z", publishedBy: "fixture" });
  const newer = { ...state, operationId: successor, sourceVersion: 8, snapshotDigest: ownership.digest(published), generation: 3 };
  const { servingEnabled, runtime, ...operation } = newer;
  await ownerRef().set(newer);
  await firestore.doc(`cmsPages/${pageId}`).update({ published, version: 9, publishBuildQueueId: successor });
  await firestore.doc("system/publicDeployment").update({ activeGeneration: 3, lastReservedGeneration: 3, newestEligibleGeneration: 3 });
  await firestore.doc(`cmsPublishQueue/${successor}`).set({ ...(await queueRef().get()).data(), noBuildPage: operation,
    status: "pending", changes: [{ collection: "cmsPages", id: pageId, sourceVersion: 8 }] });
  const before = (await firestore.doc(`cmsPages/${pageId}`).get()).data();
  expect(await checkAgain()).toMatchObject({ code: 200, body: { outcome: "superseded" } });
  expect((await queueRef().get()).data()).toMatchObject({ status: "superseded", supersededBy: successor });
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data()).toEqual(before);
});
it.each(["wrong operation", "wrong digest", "network", "broken body"])("Check again retains a Page failure for %s", async mode => {
  await failPage();
  const before = (await firestore.doc(`cmsPages/${pageId}`).get()).data();
  const request = fetchPublic(worker());
  const response = await checkAgain({ ...NO_PROOF_WAIT, fetchPublic: async (url, options) => {
    if (mode === "network") throw new Error("Private provider detail must not escape");
    const result = await request(url, options);
    if (mode === "wrong operation") result.headers.set("x-njpbs-publication-operation", "C".repeat(20));
    if (mode === "wrong digest") result.headers.set("x-njpbs-snapshot-sha256", "d".repeat(64));
    if (mode === "broken body") return new Response("broken", { status: result.status, headers: result.headers });
    return result;
  } });
  expect(response).toMatchObject({ code: 200, body: { outcome: "failed",
    message: "The public site could not confirm this publication. Open the record to retry publication." } });
  expect((await queueRef().get()).data().status).toBe("failed");
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data()).toEqual(before);
  expect((await firestore.collection("admin_logs").get()).size).toBe(1);
});
it.each(["pending", "publishing", "reserved", "success", "superseded", "cancelled"])("Check again refuses a %s Page without writing", async status => {
  await queueRef().update({ status });
  const before = (await queueRef().get()).data();
  expect(await checkAgain()).toMatchObject({ code: 409 });
  expect((await queueRef().get()).data()).toEqual(before);
  expect((await firestore.collection("admin_logs").get()).size).toBe(0);
});
it("Check again names removal when a Page withdrawal is still unconfirmed", async () => {
  await failPage();
  await ownerRef().update({ visible: false });
  await firestore.doc(`cmsPages/${pageId}`).update({ publiclyVisible: false });
  await queueRef().update({ "noBuildPage.visible": false,
    changes: [{ collection: "cmsPages", id: pageId, sourceVersion: 7, operation: "withdraw" }] });
  const before = (await firestore.doc(`cmsPages/${pageId}`).get()).data();
  expect(await checkAgain({ ...NO_PROOF_WAIT, fetchPublic: async () => { throw new Error("Unavailable"); } }))
    .toMatchObject({ code: 200, body: { outcome: "failed",
      message: "The public site could not confirm this removal. Open the record to retry removal." } });
  expect((await queueRef().get()).data().status).toBe("failed");
  expect((await firestore.doc(`cmsPages/${pageId}`).get()).data()).toEqual(before);
  expect((await firestore.collection("admin_logs").get()).size).toBe(1);
});
it.each(["unverified", "contributor", "other desk", "deactivated"])("Check again denies %s staff", async mode => {
  await failPage();
  const principal = mode === "contributor" ? { id: actor.uid, grants: [{ role: "contributor" }] }
    : mode === "other desk" ? { id: actor.uid, grants: [{ role: "editor", sections: ["news"] }] }
    : mode === "deactivated" ? { id: actor.uid, grants: [] } : actor.principal;
  expect(await checkAgain({ requirePrincipalFn: async () => ({ ...actor, principal, emailVerified: mode !== "unverified" }) }))
    .toMatchObject({ code: 403 });
  expect((await queueRef().get()).data().status).toBe("failed");
  expect((await firestore.collection("admin_logs").get()).size).toBe(0);
});
it("Check again allows only one concurrent settlement and audit", async () => {
  await failPage();
  const results = await Promise.all([checkAgain(), checkAgain()]);
  expect(results.map(result => result.code).sort()).toEqual([200, 409]);
  expect((await firestore.collection("admin_logs").get()).size).toBe(1);
});
it("Check again refuses authority that moves during the public read", async () => {
  await failPage();
  let changed = false;
  const request = fetchPublic(worker());
  const response = await checkAgain({ fetchPublic: async (url, options) => {
    const result = await request(url, options);
    if (!changed) { changed = true; await ownerRef().update({ generation: 3 }); }
    return result;
  } });
  expect(response.code).toBe(409);
  expect((await queueRef().get()).data().status).toBe("failed");
  expect((await firestore.collection("admin_logs").get()).size).toBe(0);
});

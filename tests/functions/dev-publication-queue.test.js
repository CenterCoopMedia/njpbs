import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import admin from "../helpers/firebase-admin.js";
import { enqueuePublishBuild } from "../../functions/publish.js";
import deployment from "../../functions/lib/public-deployment.js";
import fallback from "../../functions/lib/transitional-post-withdrawal.js";
import ownership from "../../functions/lib/no-build-post-ownership.js";
import audit from "../../functions/lib/audit.js";

vi.hoisted(() => vi.stubEnv("CMS_PUBLISH_GITHUB_APP_ID", "12345"));

const project = process.env.GCLOUD_PROJECT ?? "demo-njpbs";
const sha = "a".repeat(40);
const actor = { uid: "dev-editor", principal: { id: "dev-editor", grants: [{ role: "admin" }] } };
const control = { schemaVersion: 1, phase: "ready", commitSha: sha, serializerId: "office-publisher",
  cloud: { phase: "ready", commitSha: sha, serializerId: "cloudflare-dev-publisher" } };
let db;
const writeAudit = fields => db.collection(audit.AUDIT_COLLECTIONS.adminLogs).add(audit.adminLogEntry(fields));
const appDispatch = {
  getDevAppTokenFn: async () => "development-fixture-installation-token",
  fetchImpl: async () => new Response(null, { status: 204 }),
};
const enqueue = (extra = {}, deps = {}) => enqueuePublishBuild({ actor, changes: [], ...extra },
  { firestore: db, logAdminActionFn: writeAudit, ...appDispatch, ...deps });

async function expectPublishAudit(queueId, actorUid = actor.uid) {
  const rows = await db.collection("admin_logs").where("action", "==", "cms.publish")
    .where("target", "==", queueId).get();
  expect(rows.docs.map(row => row.data())).toEqual([expect.objectContaining({
    actorUid, action: "cms.publish", target: queueId,
    after: expect.objectContaining({ status: "pending", dispatchRequested: true }),
  })]);
}

beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") || !project.startsWith("demo-")) throw new Error("Loopback demo emulator required");
  if (!admin.apps.length) admin.initializeApp({ projectId: project });
  db = isolatedFirestore("dev-publication-queue.test.js");
});
beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: "DELETE" }, db);
  vi.stubEnv("CMS_DEPLOYMENT_ENVIRONMENT", "development");
  vi.stubEnv("CMS_PUBLISH_TRANSPORT", "github");
  vi.stubEnv("GCLOUD_PROJECT", "njpbs-site-dev");
  vi.stubEnv("GOOGLE_CLOUD_PROJECT", "njpbs-site-dev");
  vi.stubEnv("FUNCTIONS_EMULATOR", "true");
  vi.stubEnv("CMS_WRITEBACK_CONFIGURED", "true");
  vi.stubEnv("CMS_PUBLISH_GITHUB_REPOSITORY", "fixture-org/fixture-repo");
  vi.stubEnv("CMS_PUBLISH_GITHUB_APP_ID", "12345");
  vi.stubEnv("CMS_DEV_PUBLISH_APP_ID", "12345");
  vi.stubEnv("CMS_DEV_PUBLISH_APP_PRIVATE_KEY", "development-fixture-app-key");
  await db.doc("system/cmsPublicationRuntime").set(control);
  await db.doc("system/publicDeployment").set({ ...deployment.initialPublicDeploymentPointer(),
    activeGeneration: 1, activeDeploymentId: "active-dev", activeCommitSha: sha,
    lastReservedGeneration: 1, newestEligibleGeneration: 1, newestEligibleBuildBatchId: "active-dev" });
  await db.doc("system/publicDeployment/noBuildPosts/capability").set({ schemaVersion: 2,
    rendererSha: sha, servingEnabled: true, generation: 1 });
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await Promise.all(admin.apps.map(app => app.delete())); });

it.each(["writeback", "credentials"])("refuses development publication before dispatch when %s is missing", async mode => {
  if (mode === "writeback") vi.stubEnv("CMS_WRITEBACK_CONFIGURED", "false");
  if (mode === "credentials") vi.stubEnv("CMS_DEV_PUBLISH_APP_PRIVATE_KEY", "");
  const getDevAppTokenFn = vi.fn(appDispatch.getDevAppTokenFn);
  const fetchImpl = vi.fn(appDispatch.fetchImpl);
  const error = {
    writeback: "writeback credential not confirmed",
    credentials: "publish token not configured",
  }[mode];
  await expect(enqueue({}, { fetchImpl, getDevAppTokenFn })).rejects.toThrow(error);
  expect(getDevAppTokenFn).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
  expect((await db.collection("cmsPublishQueue").get()).empty).toBe(true);
});

it.each(["missing cloud", "starting cloud", "different source", "production owner", "different active renderer"])(
  "refuses %s before accepting any dev job", async mode => {
    if (mode === "missing cloud") await db.doc("system/cmsPublicationRuntime").set({ ...control, cloud: admin.firestore.FieldValue.delete() }, { merge: true });
    if (mode === "starting cloud") await db.doc("system/cmsPublicationRuntime").update({ "cloud.phase": "starting" });
    if (mode === "different source") await db.doc("system/cmsPublicationRuntime").update({ "cloud.commitSha": "b".repeat(40) });
    if (mode === "production owner") await db.doc("system/cmsPublicationRuntime").update({ "cloud.serializerId": "cloudflare-publisher" });
    if (mode === "different active renderer") await db.doc("system/publicDeployment/noBuildPosts/capability").update({ rendererSha: "b".repeat(40) });
    await expect(enqueue()).rejects.toThrow();
    expect((await db.collection("cmsPublishQueue").get()).empty).toBe(true);
  },
);

it("keeps a retained dev reservation's original runtime through enqueue", async () => {
  const queueId = "B1b2C3d4E5f6G7h8I9j0";
  const retained = { status: "reserved", transport: "github", changes: [], triggeredBy: actor.uid,
    runtime: { owner: "node-compute", release: "b".repeat(40) } };
  await db.doc(`cmsPublishQueue/${queueId}`).set(retained);
  await db.doc("system/cmsPublicationRuntime").update({ "cloud.phase": "paused" });
  await enqueue({ queueId, queueReserved: true });
  const queued = (await db.doc(`cmsPublishQueue/${queueId}`).get()).data();
  expect(queued.runtime).toEqual(retained.runtime);
  expect(queued).not.toHaveProperty("environment");
  expect(queued).not.toHaveProperty("projectId");
  await expectPublishAudit(queueId);
});

it("dispatches an accepted dev reservation once and preserves early completion", async () => {
  const queueId = "A1a2B3b4C5c6D7d8E9e0";
  const queue = db.doc(`cmsPublishQueue/${queueId}`);
  await queue.set({ status: "reserved", transport: "github", changes: [], triggeredBy: actor.uid,
    environment: "development", projectId: "njpbs-site-dev", runtime: { owner: "cloudflare", release: sha } });
  const request = vi.fn(async (_url, init) => {
    expect(JSON.parse(init.body)).toMatchObject({ event_type: "cms_dev_publish", client_payload: { queueId } });
    await expectPublishAudit(queueId);
    await queue.update({ status: "success" });
    return new Response(null, { status: 204 });
  });
  await Promise.all([1, 2].map(() => enqueue({ queueId, queueReserved: true }, { fetchImpl: request })));
  expect(request).toHaveBeenCalledOnce();
  expect((await queue.get()).data().status).toBe("success");
});

it("settles a retained dev reservation as failed without dispatch when the audit write fails", async () => {
  const queueId = "C1c2D3d4E5e6F7f8G9g0";
  await db.doc(`cmsPublishQueue/${queueId}`).set({ status: "reserved", transport: "github", changes: [], triggeredBy: actor.uid,
    environment: "development", projectId: "njpbs-site-dev", runtime: { owner: "cloudflare", release: sha } });
  const logAdminActionFn = vi.fn().mockRejectedValue(new Error("audit unavailable"));
  const getDevAppTokenFn = vi.fn(appDispatch.getDevAppTokenFn);
  const fetchImpl = vi.fn(appDispatch.fetchImpl);

  await expect(enqueue({ queueId, queueReserved: true }, { logAdminActionFn, getDevAppTokenFn, fetchImpl }))
    .rejects.toThrow("audit unavailable");

  expect(logAdminActionFn).toHaveBeenCalledOnce();
  expect(getDevAppTokenFn).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
  const rows = await db.collection("cmsPublishQueue").get();
  expect(rows.docs.map(row => row.data())).toEqual([expect.objectContaining({
    transport: "github", status: "failed", error: "audit unavailable",
    completedAt: expect.any(admin.firestore.Timestamp),
  })]);
});

// The rows a development GitHub withdrawal reserved before the serializer
// queue was retired: the accepted Post removal and its reserved full build.
async function seedRetainedWithdrawal() {
  const originalRef = db.collection("cmsPublishQueue").doc();
  const fullQueueId = db.collection("cmsPublishQueue").doc().id;
  const change = { collection: "cmsPosts", id: "dev-post", sourceVersion: 8, operation: "withdraw" };
  const runtime = { owner: "cloudflare", release: sha };
  const state = { schemaVersion: 1, postId: change.id, rendererSha: sha, servingEnabled: true,
    generation: 1, operationId: originalRef.id, sourceVersion: 8, slug: "dev-story", visible: false,
    ownedSlugs: ["dev-story"], runtime };
  const receipt = { schemaVersion: 1, queueId: fullQueueId, sourceOperationId: originalRef.id, transport: "github",
    runtime, status: "reserved", reason: "post_withdrawal_safety", reservedAt: admin.firestore.Timestamp.now() };
  await db.doc(`${ownership.OWNER_COLLECTION}/${change.id}`).set(state);
  await db.doc(`cmsPublishQueue/${fullQueueId}`).set({ status: "reserved", transport: "github",
    triggeredBy: actor.uid, triggeredByEmail: null, completedAt: null, error: null, changes: [change],
    environment: "development", projectId: "njpbs-site-dev", runtime, homeFullBuild: receipt });
  await originalRef.set({ status: "success", transport: "post-no-build-v1", triggeredBy: actor.uid,
    noBuildPost: state, backgroundRuntime: runtime, changes: [change], homeAffected: false, homeFullBuild: receipt });
  const postRef = db.doc(`cmsPosts/${change.id}`);
  await postRef.set({ id: change.id, version: 9, createdBy: actor.uid, section: "news", publiclyVisible: false,
    published: { sourceVersion: 8, metadata: { type: "post", slug: "dev-story" }, blocks: [] },
    publishBuildPending: true, publishBuildQueueId: fullQueueId });
  return { originalRef, change, runtime, postRef, fullQueueId };
}

it("promotes a retained dev GitHub withdrawal with its original receipt and Post owner", async () => {
  const { originalRef, change, runtime, postRef, fullQueueId } = await seedRetainedWithdrawal();
  const request = vi.fn(async (_url, init) => {
    expect(JSON.parse(init.body)).toMatchObject({ event_type: "cms_dev_publish", client_payload: { queueId: fullQueueId } });
    return new Response(null, { status: 204 });
  });
  const deps = { ...appDispatch, fetchImpl: request, logAdminActionFn: writeAudit };
  const receipt = await fallback.enqueuePostWithdrawalBuild({ firestore: db, operationId: originalRef.id }, deps);
  expect(receipt).toMatchObject({ queueId: fullQueueId, sourceOperationId: originalRef.id, transport: "github",
    runtime, status: "queued", reason: "post_withdrawal_safety" });
  await expectPublishAudit(fullQueueId);
  expect((await db.doc(`cmsPublishQueue/${fullQueueId}`).get()).data()).toMatchObject({
    status: "publishing", transport: "github", environment: "development", projectId: "njpbs-site-dev", runtime,
    homeFullBuild: { status: "queued", reason: "post_withdrawal_safety" }, changes: [change],
  });
  const original = (await originalRef.get()).data();
  expect(original.homeFullBuild).toMatchObject({ queueId: fullQueueId, status: "queued", runtime });
  expect(original).not.toHaveProperty("homeFullBuildError");
  expect((await postRef.get()).data()).toMatchObject({ publiclyVisible: false, publishBuildQueueId: fullQueueId });
  expect(request).toHaveBeenCalledOnce();
  // A repeated drain of the promoted receipt does not dispatch again.
  expect(await fallback.enqueuePostWithdrawalBuild({ firestore: db, operationId: originalRef.id }, deps))
    .toMatchObject({ queueId: fullQueueId, status: "queued" });
  expect(request).toHaveBeenCalledOnce();
});

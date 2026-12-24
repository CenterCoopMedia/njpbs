import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import admin from "../helpers/firebase-admin.js";
import publish from "../../functions/publish.js";
import withdrawal from "../../functions/lib/transitional-post-withdrawal.js";
import ownership from "../../functions/lib/no-build-post-ownership.js";

// The staff-facing refusal, copied from what production shows; never import it.
const REFUSAL = "Boardwalk could not finish removing this Post from the public site. Ask an administrator to finish the removal.";
const project = process.env.GCLOUD_PROJECT ?? "demo-njpbs";
const sha = "a".repeat(40);
const operationId = "A1a2B3b4C5c6D7d8E9e0";
const buildId = "B1b2C3d4E5f6G7h8I9j0";
const actor = { uid: "editor", principal: { id: "editor", grants: [{ role: "admin" }] } };
const change = { collection: "cmsPosts", id: "removed-post", sourceVersion: 8, operation: "withdraw" };
const runtime = { owner: "cloudflare", release: sha };
let db;

beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") || !project.startsWith("demo-")) throw new Error("Loopback demo emulator required");
  if (!admin.apps.length) admin.initializeApp({ projectId: project });
  db = isolatedFirestore("post-withdrawal-refusal.test.js");
});
beforeEach(() => clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: "DELETE" }, db));
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await Promise.all(admin.apps.map(app => app.delete())); });

// The rows that a removal kept from the time of the full-site build.
async function seed(transport, status) {
  const receipt = { schemaVersion: 1, queueId: buildId, sourceOperationId: operationId, transport, runtime,
    status: status === "reserved" ? "reserved" : "queued", reason: "post_withdrawal_safety" };
  const state = { schemaVersion: 1, postId: change.id, rendererSha: sha, servingEnabled: true, generation: 1,
    operationId, sourceVersion: 8, slug: "removed-story", visible: false, ownedSlugs: ["removed-story"], runtime };
  await db.doc(`${ownership.OWNER_COLLECTION}/${change.id}`).set(state);
  await db.doc(`cmsPublishQueue/${buildId}`).set({ status, transport, triggeredBy: actor.uid, changes: [change],
    runtime, homeFullBuild: receipt });
  await db.doc(`cmsPublishQueue/${operationId}`).set({ status: "success", transport: "post-no-build-v1",
    triggeredBy: actor.uid, noBuildPost: state, backgroundRuntime: runtime, changes: [change], homeFullBuild: receipt });
  await db.doc(`cmsPosts/${change.id}`).set({ id: change.id, version: 9, createdBy: actor.uid, section: "news",
    publiclyVisible: false, published: { sourceVersion: 8, metadata: { type: "post", slug: "removed-story" }, blocks: [] },
    publishBuildPending: true, publishBuildQueueId: buildId });
}
async function rows() {
  const found = await Promise.all(["cmsPublishQueue", "cmsPosts", "admin_logs"].map(name => db.collection(name).get()));
  return found.map(({ docs }) => docs.map(row => ({ id: row.id, ...row.data() })));
}
async function retry(body = {}) {
  const res = { headersSent: false, status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
  await publish.createCmsPublishHandler({ firestore: db, requirePrincipalFn: async () => actor,
    log: { info() {}, warn() {}, error() {} } })({ method: "POST", headers: {}, body: {
    retry: true, baseVersion: 9, changes: [change], ...body } }, res);
  return res;
}

it.each(["production", "development"].flatMap(environment => ["serializer", "github"].flatMap(transport =>
  ["reserved", "pending", "publishing", "failed", "cancelled", "superseded", "public_unconfirmed"]
    .map(status => [environment, transport, status]))))(
  "tells staff the next step when a %s removal kept a %s build that is %s", async (environment, transport, status) => {
    vi.stubEnv("CMS_DEPLOYMENT_ENVIRONMENT", environment);
    await seed(transport, status);
    const before = await rows();
    const response = await retry();
    expect(response.body).toEqual({ error: REFUSAL });
    expect(response.code).toBe(409);
    expect(await rows()).toEqual(before);
  });

it("names a changed removal and a missing authority before the refusal", async () => {
  await seed("serializer", "failed");
  expect(await retry({ baseVersion: 8 })).toMatchObject({ code: 409,
    body: { error: "Publication changed. Reload its status before retrying." } });
  await db.doc(`cmsPosts/${change.id}`).update({ publishBuildQueueId: "another-operation" });
  expect(await retry()).toMatchObject({ code: 409,
    body: { error: "The Post removal changed. Reload its status before retrying." } });
  await expect(withdrawal.retryPostWithdrawalBuild({ firestore: db, operationId, changes: [change], baseVersion: 9,
    actor: { uid: "stranger", principal: { id: "stranger", grants: [] } } })).rejects.toMatchObject({ status: 403 });
});

it("records a reserved build that no runner can start", async () => {
  await seed("github", "reserved");
  await expect(withdrawal.recordReservedWithdrawalRefusal({ firestore: db, operationId })).rejects.toThrow(REFUSAL);
  expect((await db.doc(`cmsPublishQueue/${operationId}`).get()).data())
    .toMatchObject({ homeFullBuildError: "home_withdrawal_full_build_enqueue_failed", homeFullBuild: { status: "reserved" } });
  expect((await db.doc(`cmsPublishQueue/${buildId}`).get()).data().status).toBe("reserved");
});

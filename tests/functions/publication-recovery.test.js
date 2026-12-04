import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import recovery from "../../functions/lib/publication-recovery.js";

const { reservePublicationRetry } = recovery;
const actor = { uid: "recovery-editor", principal: { id: "recovery-editor", grants: [{ role: "admin" }] } };
const change = { collection: "cmsPosts", id: "recovery-post", sourceVersion: 4 };
let app;
let db;
const fields = (overrides = {}) => ({ firestore: db, actor, changes: [change], baseVersion: 7, source: null, transport: "serializer", ...overrides });

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("This test requires the Firestore emulator.");
  app = initializeApp({ projectId: "demo-publication-recovery" }, "publication-recovery-test");
  db = getFirestore(app);
});
beforeEach(async () => {
  for (const name of ["cmsPosts", "cmsPublishQueue", "admin_logs"]) {
    const docs = await db.collection(name).listDocuments();
    await Promise.all(docs.map((ref) => ref.delete()));
  }
  await db.collection("cmsPosts").doc(change.id).set({
    type: "post", status: "draft", version: 7, publiclyVisible: true,
    createdBy: actor.uid, published: { sourceVersion: 4, title: "Public snapshot" },
    title: "New working title", publishBuildPending: true, publishBuildQueueId: null,
  });
});
afterAll(async () => { if (app) await deleteApp(app); });

describe("exact publication recovery", () => {
  it("rejects stale versions and out-of-scope users before reserving a job", async () => {
    await expect(reservePublicationRetry(fields({ baseVersion: 6 }))).rejects.toMatchObject({ status: 409 });
    await expect(reservePublicationRetry(fields({ changes: [{ ...change, sourceVersion: 3 }] }))).rejects.toMatchObject({ status: 409 });
    await expect(reservePublicationRetry(fields({ actor: { uid: "stranger", principal: { id: "stranger", grants: [] } } }))).rejects.toMatchObject({ status: 403 });
    expect((await db.collection("cmsPublishQueue").get()).empty).toBe(true);
  });
});

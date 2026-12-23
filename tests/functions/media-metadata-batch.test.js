import { beforeEach, expect, it } from "vitest";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import metadataBatch from "../../functions/media-metadata-batch.js";

const db = isolatedFirestore("media-metadata-batch.test.js");
const now = "2026-12-01T18:00:00.000Z";
const editor = { uid: "batch-editor", email: "batch-editor@example.org", principal: { id: "batch-editor", grants: [{ role: "editor" }] } };
const otherEditor = { ...editor, uid: "other-editor", principal: { id: "other-editor", grants: [{ role: "editor" }] } };
const staff = { ...editor, principal: { id: "batch-editor", grants: [{ role: "staff", sections: ["watch"], registeredMediaSections: ["watch"] }] } };
const assets = db.collection("media_assets");
const logs = db.collection("admin_logs");

function record(id, overrides = {}) {
  const document = id === "report";
  return {
    id, name: `Item ${id}`, originalName: document ? "report.pdf" : `${id}.png`,
    category: "news", categories: ["news"], tags: ["studio"], description: "Old description",
    altText: document ? null : "Old alt text", license: "NJ PBS owned", credit: "NJ PBS",
    mimeType: document ? "application/pdf" : "image/png", kind: document ? "document" : "image", sizeBytes: 128,
    width: document ? null : 1, height: document ? null : 1, contentHash: `hash-${id}`,
    storageKey: `cms-media/news/${id}/hash`, url: `https://media.example.org/cms-media/news/${id}/hash`,
    lifecycle: "active", source: "upload", version: 2,
    createdAt: "2026-08-13T12:00:00.000Z", createdBy: "editor-before",
    updatedAt: "2026-08-13T12:00:00.000Z", updatedBy: "editor-before",
    ...overrides,
  };
}

const entry = (assetId, changes = { tags: ["Interview"] }) => ({ assetId, expectedVersion: 2, changes });
const start = (entries, operationKey = 1) => ({ action: "start", operationKey, entries });
const advance = (assetId, operationKey = 1) => ({ action: "advance", operationKey, assetId });
const inspect = { action: "inspect" };
const cancel = { action: "cancel", operationKey: 1 };

async function request(body, { actor = editor, interruption } = {}) {
  const firestore = interruption ? {
    collection: db.collection.bind(db),
    doc: db.doc.bind(db),
    async runTransaction(callback, options) {
      await db.runTransaction(async transaction => {
        const result = await callback(transaction);
        if (interruption === "before commit") throw new Error("Request ended before commit");
        return result;
      }, options);
      throw new Error("Response lost after commit");
    },
  } : db;
  const handler = metadataBatch.createCmsMediaMetadataBatchHandler({
    firestore, requirePrincipalFn: async () => actor, now: () => now, log: { error() {} },
  });
  const response = { set() {}, status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
  await handler({ method: "POST", body, rawBody: Buffer.from(JSON.stringify(body)), headers: { "content-type": "application/json" }, ip: "203.0.113.17" }, response);
  return response;
}

beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`, { method: "DELETE" }, db);
  const seed = db.batch();
  for (const id of ["first", "report", "third"]) seed.set(assets.doc(id), record(id));
  seed.set(db.collection("mediaCategories").doc("news"), { id: "news", label: "News", description: "Test category", order: 0, active: true, version: 1 });
  await seed.commit();
});

it("resumes images and documents after interruptions at creation and item commit without repeating a write", async () => {
  const create = start([entry("first", { tags: ["Interview"], credit: "Example archive", license: "   ", shootLocation: " Newark City, Essex County " }), entry("report", { credit: "Example archive" }), entry("third", {})]);
  expect((await request(create, { interruption: "before commit" })).code).toBe(500);
  expect((await request(inspect)).data.batch).toBeNull();
  expect((await request(create, { interruption: "after commit" })).code).toBe(500);
  const batch = { operationKey: 1, status: "active", items: [
    { assetId: "first", name: "Item first", status: "pending" },
    { assetId: "report", name: "Item report", status: "pending" },
    { assetId: "third", name: "Item third", status: "unchanged" },
  ] };
  expect((await request(inspect)).data.batch).toMatchObject(batch);
  expect((await request(create)).data.batch).toMatchObject(batch);
  expect((await request(start([entry("third")]))).code).toBe(409);
  expect((await request(start([entry("third")], 2))).code).toBe(409);

  expect((await request(advance("first"), { interruption: "before commit" })).code).toBe(500);
  expect((await request(inspect)).data.batch).toMatchObject(batch);
  expect((await assets.doc("first").get()).data().version).toBe(2);
  expect((await logs.get()).empty).toBe(true);
  expect((await request(advance("first"), { interruption: "after commit" })).code).toBe(500);
  const settled = (await request(inspect)).data.batch;
  expect(settled.items[0]).toMatchObject({ assetId: "first", status: "saved", savedVersion: 3 });
  expect((await request(advance("first"))).data.batch).toEqual(settled);
  expect((await request(create)).data.batch).toEqual(settled);
  expect((await assets.doc("first").get()).data()).toMatchObject({ version: 3, tags: ["Interview"], license: null, shootLocation: "Newark City, Essex County", updatedBy: editor.uid });
  expect((await db.doc("media_assets_public/first").get()).data().credit).toBe("Example archive");
  expect((await db.doc("media_assets_public/first").get()).data()).not.toHaveProperty("shootLocation");

  const resumed = await Promise.all([request(advance("report")), request(advance("report"))]);
  expect(resumed.map(result => result.code)).toEqual([200, 200]);
  expect(resumed[0].data.batch).toEqual(resumed[1].data.batch);
  expect(resumed[0].data.batch.status).toBe("completed");
  expect((await logs.get()).docs.map(log => log.data().target).sort()).toEqual(["media_assets/first", "media_assets/report"]);
  expect((await assets.doc("report").get()).data()).toMatchObject({ version: 3, credit: "Example archive" });
  expect((await assets.doc("third").get()).data().version).toBe(2);
});

it("records stale, unavailable and unchanged items and holds an item during a file replacement", async () => {
  await assets.doc("first").update({ description: "New first description", version: 3 });
  const created = (await request(start([entry("first"), entry("report"), entry("third"), entry("missing")]))).data.batch;
  expect(created.items.map(item => item.status)).toEqual(["stale", "pending", "pending", "unavailable"]);
  await db.doc("system/media/replacements/report").set({ assetId: "report" });
  const held = await request(advance("report"));
  expect(held.code).toBe(409);
  expect((await request(inspect)).data.batch.items[1].status).toBe("pending");
  await db.doc("system/media/replacements/report").delete();
  await assets.doc("report").update({ tags: ["Interview"] });
  expect((await request(advance("report"))).data.batch.items[1].status).toBe("unchanged");
  await assets.doc("third").update({ lifecycle: "tombstoned", version: 3 });
  const completed = (await request(advance("third"))).data.batch;
  expect(completed.status).toBe("completed");
  expect(completed.items.map(item => item.status)).toEqual(["stale", "unchanged", "unavailable", "unavailable"]);
  expect((await assets.doc("first").get()).data()).toMatchObject({ version: 3, tags: ["studio"] });
  expect((await logs.get()).empty).toBe(true);
});

it("replays cancellation after response loss and refuses late requests for a superseded batch", async () => {
  const create = start([entry("first"), entry("report")]);
  await request(create);
  await request(advance("first"));
  expect((await request(cancel, { interruption: "before commit" })).code).toBe(500);
  expect((await request(inspect)).data.batch.items[1].status).toBe("pending");
  expect((await request(cancel, { interruption: "after commit" })).code).toBe(500);
  const canceled = (await request(inspect)).data.batch;
  expect(canceled.status).toBe("canceled");
  expect(canceled.items.map(item => item.status)).toEqual(["saved", "canceled"]);
  expect((await request(cancel)).data.batch).toEqual(canceled);
  expect((await request(advance("report"))).data.batch).toEqual(canceled);
  expect((await assets.doc("report").get()).data().version).toBe(2);

  expect((await request(start([entry("report", { license: "CC BY 4.0" })], 2))).code).toBe(200);
  for (const staleRequest of [create, cancel, advance("report")]) expect((await request(staleRequest)).code).toBe(409);
  const second = await request(advance("report", 2));
  expect(second.code, JSON.stringify(second.data)).toBe(200);
  expect(second.data.batch.items[0].status).toBe("saved");
  expect((await assets.doc("report").get()).data()).toMatchObject({ tags: ["studio"], license: "CC BY 4.0", version: 3 });
});

it("scopes recovery to the media manager and validates the bulk write surface", async () => {
  expect((await request(start([entry("first"), entry("first")]))).code).toBe(400);
  expect((await request(start([entry("first", { name: "New name" })]))).code).toBe(400);
  expect((await request(start([entry("first", { credit: "x".repeat(301) })]))).code).toBe(400);
  expect((await request(start([entry("first", { shootLocation: "40.73, -74.17" })]))).code).toBe(400);
  expect((await request(start(Array.from({ length: 101 }, (_, index) => entry(`image-${index}`))))).code).toBe(400);
  expect((await request(start([entry("first")]))).code).toBe(200);
  expect((await request(inspect, { actor: otherEditor })).data.batch).toBeNull();
  expect((await request(advance("first"), { actor: otherEditor })).code).toBe(409);
  expect((await request(advance("report"))).code).toBe(404);
  for (const body of [inspect, advance("first"), cancel]) expect((await request(body, { actor: staff })).code).toBe(404);
  expect((await assets.doc("first").get()).data().version).toBe(2);
});

import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import admin from "../helpers/firebase-admin.js";
import bin from "../../functions/list-binned-media.js";

const PROJECT = "demo-njpbs";
let db;
beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Firestore emulator required");
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = isolatedFirestore("list-binned-media.test.js");
});
beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" }, db);
});
afterAll(async () => { await Promise.all(admin.apps.map(app => app.delete())); });

async function seed(id, uid, category = "news", overrides = {}) {
  await db.collection("media_assets").doc(id).set({
    name: id, originalName: `${id}.png`, category, kind: "image", mimeType: "image/png", source: "upload",
    sizeBytes: 20, width: 100, height: 100, url: `https://media.example/${id}.png`,
    lifecycle: "tombstoned", version: 1, tombstonedBy: uid,
    purgeAfter: "2026-10-01T00:00:00Z", tombstonedAt: "2026-09-01T00:00:00Z",
    ...overrides,
  });
}

it("pages only deleted uploaded audio, including older files beyond the image scan limit", async () => {
  const audio = { kind: "audio", mimeType: "audio/wav", source: "upload",
    width: null, height: null, purgeAfter: null };
  await seed("photo", "editor");
  await seed("old-audio", "editor", "news", audio);
  await seed("recent-audio", "editor", "news", { ...audio, tombstonedAt: "2026-09-02T00:00:00Z" });
  await db.doc("media_assets/recent-audio").update({ purgeAfter: admin.firestore.FieldValue.delete() });
  await seed("live-audio", "editor", "news", { ...audio, lifecycle: "active" });
  await seed("voiceover", "editor", "news", { ...audio, source: "voiceover" });
  const batch = db.batch();
  for (let index = 0; index < 499; index += 1) {
    const id = `sample-${index}`;
    batch.set(db.doc(`media_assets/${id}`), { ...audio, name: id, originalName: `${id}.wav`,
      category: "news", lifecycle: "tombstoned", sizeBytes: 20, version: 2,
      url: `https://media.example.org/${id}.wav`, tombstonedAt: "2026-09-01T12:00:00Z" });
  }
  await batch.commit();

  const { result } = await list("editor", { kind: "audio", pageSize: 1 });
  const last = await list("editor", { kind: "audio", pageSize: 1, page: 501 });

  expect(result).toMatchObject({ total: 501, pageCount: 501,
    records: [{ id: "recent-audio", kind: "audio", lifecycle: "tombstoned", purgeAfter: null }] });
  expect(last.result).toMatchObject({ page: 501, records: [{ id: "old-audio" }] });
});

it("pages every deleted image newest first, also past 500 and without a removal date", async () => {
  await seed("oldest", "editor");
  await db.doc("media_assets/oldest").update({ purgeAfter: admin.firestore.FieldValue.delete() });
  await seed("seeded", "editor", "news", { source: "site_seed", tombstonedAt: "2026-09-03T00:00:00Z" });
  await seed("leaving", "editor", "news", { lifecycle: "purging", tombstonedAt: "2026-09-04T00:00:00Z" });
  await seed("live", "editor", "news", { lifecycle: "active" });
  await seed("gone", "editor", "news", { lifecycle: "purged" });
  const stored = (await db.doc("media_assets/seeded").get()).data();
  for (let start = 0; start < 600; start += 300) {
    const batch = db.batch();
    for (let index = start; index < start + 300; index += 1) {
      batch.set(db.doc(`media_assets/sample-${index}`), { ...stored, source: "upload", tombstonedAt: "2026-09-02T00:00:00Z" });
    }
    await batch.commit();
  }

  const first = (await list("admin", { kind: "image", pageSize: 100 })).result;
  const last = (await list("admin", { kind: "image", pageSize: 100, page: 7 })).result;

  expect(first).toMatchObject({ total: 603, pageCount: 7 });
  expect(first.records).toHaveLength(100);
  expect(first.records.slice(0, 2)).toMatchObject([{ id: "leaving", lifecycle: "purging" }, { id: "seeded" }]);
  expect(last.records).toHaveLength(3);
  expect(last.records.at(-1)).toMatchObject({ id: "oldest", purgeAfter: null, tombstonedAt: "2026-09-01T00:00:00Z" });
});

async function list(role = "admin", body = {}, failedUid = null) {
  const userRead = vi.fn(uid => uid === failedUid
    ? Promise.reject(new Error("User read unavailable")) : db.collection("users").doc(uid).get());
  const firestore = { collection: name => name === "users"
    ? { doc: uid => ({ get: () => userRead(uid) }) } : db.collection(name),
  runTransaction: db.runTransaction.bind(db) };
  const res = { set: vi.fn(), status: vi.fn(), json: vi.fn() };
  res.status.mockReturnValue(res);
  const handler = bin.createCmsListBinnedMediaHandler({ firestore,
    requirePrincipalFn: async () => ({ principal: { grants: [role === "admin"
      ? { role } : { role: role === "scoped-admin" ? "admin" : role, sections: ["news"], registeredMediaSections: ["news"] }] } }),
  });
  await handler({ method: "POST", headers: { "content-type": "application/json" }, body }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  return { result: res.json.mock.calls[0][0], userRead };
}

it("resolves one display name per unique deletion actor on the authorized page", async () => {
  await seed("a", "actor", "news", { tombstonedAt: "2026-09-02T00:00:00Z" });
  await seed("b", "actor", "news", { tombstonedAt: "2026-09-02T00:00:00Z" });
  await seed("c", "off-page");
  await seed("d", "out-of-scope", "arts");
  await db.collection("users").doc("actor").set({ displayName: "  Pat Editor  " });
  const { result, userRead } = await list("admin", { pageSize: 2 });
  expect(result.total).toBe(4);
  expect(result.records.map(row => row.tombstonedByName)).toEqual(["Pat Editor", "Pat Editor"]);
  expect(result.records.every(row => !Object.hasOwn(row, "tombstonedBy"))).toBe(true);
  expect(userRead.mock.calls).toEqual([["actor"]]);
});

it.each(["editor", "scoped-admin"])("withholds names and does no user reads for %s without users.view", async role => {
  await seed("a", "actor");
  await seed("b", "out-of-scope", "arts");
  await db.collection("users").doc("actor").set({ displayName: "Private name" });
  const { result, userRead } = await list(role);
  expect(result.total).toBe(2);
  expect(result.records.every(row => row.tombstonedByName === null)).toBe(true);
  expect(result.records.every(row => !Object.hasOwn(row, "tombstonedBy"))).toBe(true);
  expect(userRead).not.toHaveBeenCalled();
});

it("leaves missing, blank and invalid deletion actors unnamed", async () => {
  for (const [id, uid] of [["a", "missing"], ["b", "blank"], ["c", "bad/path"], ["d", null]]) await seed(id, uid);
  await db.collection("users").doc("blank").set({ displayName: "   " });
  const { result, userRead } = await list();
  expect(result.records.map(row => row.tombstonedByName)).toEqual([null, null, null, null]);
  expect(userRead.mock.calls.flat().sort()).toEqual(["blank", "missing"]);
});

it("keeps the bin and other names available when one actor lookup fails", async () => {
  await seed("a", "unavailable");
  await seed("b", "available");
  await db.collection("users").doc("available").set({ displayName: "Pat Editor" });
  const { result, userRead } = await list("admin", {}, "unavailable");
  expect(Object.fromEntries(result.records.map(row => [row.id, row.tombstonedByName]))).toEqual({ a: null, b: "Pat Editor" });
  expect(userRead).toHaveBeenCalledTimes(2);
});

import { FieldPath } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import searchMedia from "../../functions/search-media.js";
import uploads from "../../functions/source-media-uploads.js";
import discovery from "../../functions/lib/media-discovery.js";
import contract from "../../functions/lib/source-media-contract.js";

const { createCmsSearchMediaHandler } = searchMedia;
const videos = { id: "video-library", label: "Videos", access: "active_staff", prefix: "station/" };
const db = isolatedFirestore("search-media-words");

function stored(id, name, overrides = {}) {
  return {
    sourceId: videos.id, lifecycle: "active", kind: "video", name, originalName: `${id}.mp4`,
    nameSort: name.normalize("NFKC").toLocaleLowerCase("en-US"), mimeType: "video/mp4", sizeBytes: 1024,
    preview: "browser", rightsStatus: "pending", version: 1, tags: [], description: null,
    updatedAtSort: "2026-11-27T16:00:00.000Z", objectKey: `station/${id}.mp4`, objectVersionId: "v1",
    ...overrides,
  };
}

async function seed(records) {
  const batch = db.batch();
  for (const [id, value] of Object.entries(records)) batch.set(db.collection("mediaSourceAssets").doc(id), value);
  await batch.commit();
}

async function seedLibrary(records) {
  const batch = db.batch();
  batch.set(db.doc(discovery.MEDIA_DISCOVERY_STATE), { schema: 1, state: "ready", revision: 1 });
  records.forEach(([id, overrides], index) => {
    const at = new Date(Date.UTC(2026, 10, 1, 0, 0, index)).toISOString();
    const url = `https://media.example.org/${id}`;
    batch.set(db.collection("media_assets").doc(id), discovery.withMediaDiscovery(id, {
      name: id, originalName: `${id}.png`, category: "news", categories: ["news"], tags: [], description: null,
      altText: null, license: null, credit: null, mimeType: "image/png", kind: "image", sizeBytes: 10, width: 10, height: 10,
      url, lifecycle: "active", version: 1, createdAt: at, createdBy: "editor-1", updatedAt: at, updatedBy: "editor-1",
      ...overrides,
    }));
  });
  await batch.commit();
}

const EDITOR = { grants: [{ role: "editor", sections: ["news"], registeredMediaSections: ["news"] }] };
const ALL_KINDS = ["image", "document", "audio", "video"];

async function search(body, { grants } = { grants: [{ tier: "viewer" }] }) {
  const handler = createCmsSearchMediaHandler({
    firestore: db, documentIdField: FieldPath.documentId(), log: { warn: vi.fn(), error: vi.fn() },
    requirePrincipalFn: async () => ({ uid: "editor-1", approvedActive: true, emailVerified: true,
      principal: { id: "editor-1", grants } }),
    registryFn: () => new Map([[videos.id, videos]]),
  });
  const res = { set: vi.fn(), status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
  await handler({ method: "POST", body, headers: { "content-type": "application/json" } }, res);
  return res;
}

beforeEach(async () => {
  await clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`,
    { method: "DELETE" }, db,
  );
});

describe("cmsSearchMedia word search in Firestore", () => {
  it("finds a word or word start anywhere in the name, tags or description, name first", async () => {
    await seed({
      dusk: stored("dusk", "Dusk harbor"),
      tagged: stored("tagged", "Ferry crossing", { tags: ["Harbor"] }),
      described: stored("described", "Night shot", { description: "Lights over the harbor." }),
      partial: stored("partial", "Harborside"),
      deleted: stored("deleted", "Harbor bin", { lifecycle: "deleted" }),
    });
    const result = await search({ kinds: ["video"], q: "harbor" });
    expect(result.code).toBe(200);
    expect(result.body.records.map(record => record.id)).toEqual(["dusk", "partial", "tagged", "described"]);
    const narrowed = await search({ kinds: ["video"], q: "harbor dus" });
    expect(narrowed.body.records).toEqual([{ id: "dusk", sourceId: videos.id, kind: "video", name: "Dusk harbor", thumbnail: null }]);
  });

  it("ranks every kind into one list with stable ties, and pages through it", async () => {
    await seedLibrary([
      ["old-photo", { name: "Harbor A" }], ["new-photo", { name: "Harbor B" }],
      ["map", { name: "Plan", tags: ["harbor"], kind: "document", mimeType: "application/pdf" }],
      ["take", { name: "Harbor narration", kind: "audio", mimeType: "audio/wav" }], ["other", { name: "Ferry" }],
    ]);
    await seed({ b: stored("b", "Harbor clip"), a: stored("a", "Harbor clip"), text: stored("text", "Clip", { description: "harbor" }) });
    const all = await search({ q: "harbor", kinds: ALL_KINDS }, EDITOR);
    // Equal scores keep the source order; the library lists its newest update first.
    const order = ["new-photo", "old-photo", "take", "a", "b", "map", "text"];
    expect(all.body.records.map(record => record.id)).toEqual(order);
    expect(all.body.records[0]).toEqual({ id: "new-photo", sourceId: "media-library", kind: "image", name: "Harbor B",
      thumbnail: "https://media.example.org/new-photo" });
    expect(all.body.sources.map(({ id, status }) => [id, status])).toEqual(
      [["media-library", "searched"], ["audio-library", "searched"], ["video-library", "searched"]]);
    // The totals count every match, not the records of this page.
    const one = await search({ q: "harbor", kinds: ALL_KINDS, limit: 1 }, EDITOR);
    expect(one.body.sources.map(({ total }) => total)).toEqual([3, 1, 3]);
    const paged = [];
    let cursor;
    do {
      const { body } = await search({ q: "harbor", kinds: ALL_KINDS, limit: 2, ...(cursor ? { cursor } : {}) }, EDITOR);
      paged.push(...body.records.map(record => record.id));
      cursor = body.nextCursor;
    } while (cursor);
    expect(paged).toEqual(order);
    const documents = await search({ q: "harbor", kinds: ["document"] }, EDITOR);
    expect(documents.body.records.map(record => record.id)).toEqual(["map"]);
    // An exact asset id leads, even above better text matches.
    await seedLibrary([["harbor", { name: "Unrelated" }]]);
    const exact = await search({ q: "harbor", kinds: ALL_KINDS, limit: 1 }, EDITOR);
    expect(exact.body.records.map(record => record.id)).toEqual(["harbor"]);
  });

  it("searches only the sources a person may use", async () => {
    await seedLibrary([["photo", { name: "Harbor" }], ["take", { name: "Harbor", kind: "audio", mimeType: "audio/wav" }]]);
    await seed({ clip: stored("clip", "Harbor") });
    const nobody = await search({ q: "harbor", kinds: ["image", "document", "audio"] }, { grants: [] });
    expect(nobody.code).toBe(403);
    const audioOnly = await search({ q: "harbor", kinds: ALL_KINDS }, { grants: [{ role: "staff" }] });
    expect(audioOnly.body.sources.map(source => source.id)).not.toContain("media-library");
    expect(audioOnly.body.records.map(record => record.kind)).not.toContain("image");
  });

  it("keeps the other sources' results when the library index is not ready, and offers no next page", async () => {
    await seed({ a: stored("a", "Harbor"), b: stored("b", "Harbor") });
    const result = await search({ q: "harbor", kinds: ALL_KINDS, limit: 1 }, EDITOR);
    expect(result.code).toBe(200);
    expect(result.body.records.map(record => record.id)).toEqual(["a"]);
    expect(result.body.nextCursor).toBeNull();
    expect(result.body.sources.map(({ status, total }) => [status, total])).toEqual(
      [["unavailable", null], ["unavailable", null], ["searched", 2]]);
    await seedLibrary([["photo", { name: "Harbor" }]]);
    const retried = await search({ q: "harbor", kinds: ALL_KINDS, limit: 1 }, EDITOR);
    expect(retried.body.records.map(record => record.id)).toEqual(["photo"]);
    expect(retried.body.nextCursor).toEqual(expect.any(String));
  });

  it("finds an edited video by its new words and stores no word list", async () => {
    await seed({ edited: stored("edited", "Old title") });
    const ref = db.collection("mediaSourceAssets").doc("edited");
    await db.runTransaction(async (transaction) => {
      const current = contract.parseSourceMediaAsset("edited", (await transaction.get(ref)).data());
      uploads.writeSourceMetadata({
        transaction, firestore: db, ref, current, patch: { name: "Dusk harbor", tags: ["sunset"] },
        actor: { uid: "editor-1" }, adminLogEntryFn: (entry) => entry, now: "2026-11-27T17:00:00.000Z",
      });
    });
    expect((await ref.get()).data()).not.toHaveProperty("searchTokens");
    expect((await search({ kinds: ["video"], q: "sunset" })).body.records.map(record => record.id)).toEqual(["edited"]);
  });
});

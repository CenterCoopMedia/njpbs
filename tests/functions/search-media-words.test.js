import { FieldPath } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import searchMedia from "../../functions/search-media.js";
import uploads from "../../functions/source-media-uploads.js";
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

async function search(body) {
  const handler = createCmsSearchMediaHandler({
    firestore: db, documentIdField: FieldPath.documentId(), log: { warn: vi.fn(), error: vi.fn() },
    requirePrincipalFn: async () => ({ uid: "editor-1", approvedActive: true,
      principal: { id: "editor-1", grants: [{ tier: "viewer" }] } }),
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
    const result = await search({ q: "harbor" });
    expect(result.code).toBe(200);
    expect(result.body.records.map(record => record.id)).toEqual(["dusk", "partial", "tagged", "described"]);
    const narrowed = await search({ q: "harbor dus" });
    expect(narrowed.body.records).toEqual([{ id: "dusk", sourceId: videos.id, kind: "video", name: "Dusk harbor" }]);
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
    expect((await search({ q: "sunset" })).body.records.map(record => record.id)).toEqual(["edited"]);
  });
});

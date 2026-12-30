import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import outbox from "../../functions/lib/video-search-outbox.js";
import shards from "../../functions/lib/video-search-shards.js";
import words from "../../functions/lib/video-search-words.js";
import delivery from "../../functions/lib/video-search-delivery.js";
import storageModule from "../../functions/lib/video-search-shard-storage.js";
import corpus from "../../functions/video-search-corpus.js";
import worker from "../../functions/video-search-shards.js";

const source = { id: "video-library", bucket: "private", prefix: "", access: "active_staff", writable: true };
const project = "demo-njpbs-search-words";
const config = { bucket: "renditions", accountId: "123456789012" };
let app, firestore, objects, storage;
const shardRef = id => firestore.collection(outbox.SEARCH_SHARDS).doc(id);
const stateRef = () => firestore.collection(outbox.SEARCH_STATE).doc(words.WORDS_STATE);
const assetRef = id => firestore.collection("mediaSourceAssets").doc(id);
const digestOf = value => storageModule.hash(JSON.stringify(value));

/** A video with a finished shard, as the shard worker leaves it. */
async function video(id, texts = [], fields = {}) {
  await assetRef(id).set({ sourceId: source.id, lifecycle: "active", kind: "video", name: `Video ${id}`,
    originalName: `${id}.mp4`, nameSort: id, updatedAtSort: "2026-09-16T12:00:00Z", mimeType: "video/mp4", sizeBytes: 10,
    version: 1, preview: "browser", rightsStatus: "complete", objectKey: `objects/${id}.mp4`, objectVersionId: "original-v1", tags: [], ...fields });
  await outboxOnly(id);
  await shards.buildVideoSearchShard({ firestore, ref: shardRef(id), source, config, storage, processor: {},
    readCorpus: async ({ snapshot }) => {
      const asset = { id, sourceId: source.id, version: 1, tags: [], name: snapshot.data().name };
      const { chunks } = corpus.searchChunks(asset, { id: "transcript", editRevision: 2 },
        texts.map((text, index) => ({ text, startSeconds: index * 10, endSeconds: index * 10 + 9 })));
      return { asset, chunks, truncated: false,
        revision: texts.length ? { transcriptId: "transcript", editRevision: 2, languageCode: "en-US", reviewed: true } : null };
    } });
}
const outboxOnly = id => firestore.runTransaction(async tx => outbox.enqueueVideoSearchShard(tx, firestore, id));
const update = (fields = {}) => words.updateVideoSearchWords({ firestore, source, config, storage, ...fields });
const search = (query, fields = {}) => delivery.deliverVideoSearchShards({ firestore, source, config, storage, actor: { uid: "staff" },
  reauthorize: async () => {}, request: delivery.parseShardRequest({ action: "search", sourceId: source.id, query }), ...fields });
const file = async () => objects.get((await stateRef().get()).data().objectVersion);

beforeAll(() => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")) throw new Error("Use the local Firestore emulator");
  app = initializeApp({ projectId: project }, "video-search-words"); firestore = getFirestore(app);
});
beforeEach(async () => {
  const response = await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: "DELETE" });
  expect(response.ok).toBe(true);
  objects = new Map();
  let version = 0;
  const missing = () => Object.assign(new Error("The specified version does not exist"), { name: "NoSuchVersion" });
  storage = {
    put: vi.fn(async content => { const digest = digestOf(content); objects.set(digest, structuredClone(content)); return { digest, objectVersion: digest }; }),
    read: vi.fn(async ({ digest }) => { if (!objects.has(digest)) throw missing(); return structuredClone(objects.get(digest)); }),
    putWords: vi.fn(async content => { const objectVersion = `words-${++version}`; objects.set(objectVersion, structuredClone(content)); return { digest: digestOf(content), objectVersion }; }),
    readWords: vi.fn(async ({ objectVersion }) => { if (!objects.has(objectVersion)) throw missing(); return objects.get(objectVersion); }),
  };
});
afterAll(async () => { await firestore.terminate(); await deleteApp(app); });

describe("the file with the words of all videos", () => {
  it("is built from the finished shards by the first search, then only gets what changed", async () => {
    await video("a", ["School funding"]); await video("b", ["Town council"]);
    expect((await search("SCHOOL")).items.map(item => item.asset.id)).toEqual(["a"]);
    expect((await shardRef("a").get()).data()).not.toHaveProperty("wordsPending");
    storage.read.mockClear();
    await video("c", ["School buses"]); await update();
    expect(storage.read).toHaveBeenCalledTimes(1);
    expect((await search("school")).items.map(item => item.asset.id)).toEqual(["a", "c"]);
    expect(storage.putWords).toHaveBeenCalledTimes(2);
    await update();
    expect(storage.putWords).toHaveBeenCalledTimes(2);
  });
  it("takes a large import in runs of 100 videos, not one run for each video", async () => {
    await video("first"); await update(); storage.putWords.mockClear();
    const content = { schema: 1, asset: { name: "Imported", tags: [] }, chunks: [], revision: null };
    const shard = { sourceId: source.id, pending: false, tombstone: false, wordsPending: true, generation: "one",
      identity: shards.sourceIdentity(source, config), ...await storage.put(content) };
    const batch = firestore.batch();
    for (let index = 0; index < 230; index++) batch.set(shardRef(`import-${index}`), shard);
    await batch.commit();
    await update();
    expect(storage.putWords).toHaveBeenCalledTimes(3);
    expect(Object.keys((await file()).videos)).toHaveLength(231);
    expect((await firestore.collection(outbox.SEARCH_SHARDS).where("wordsPending", "==", true).get()).empty).toBe(true);
  });
  it("loses no video when two workers write at the same time", async () => {
    await video("a", ["one"]); await update();
    await video("b", ["two"]);
    const put = storage.putWords.getMockImplementation();
    storage.putWords.mockImplementationOnce(async content => { await video("c", ["three"]); await update(); return put(content); });
    await update();
    expect(Object.keys((await file()).videos).sort()).toEqual(["a", "b", "c"]);
  });
  it("keeps the mark of a video that changed again while its words were saved", async () => {
    await video("a", ["one"]); await update(); await video("a", ["two"]);
    const put = storage.putWords.getMockImplementation();
    storage.putWords.mockImplementationOnce(async content => { await video("a", ["three"]); return put(content); });
    await update();
    expect((await shardRef("a").get()).data().wordsPending).toBe(true);
    await update();
    expect((await search("three")).items).toHaveLength(1);
  });
  it("keeps the mark of a video that finished while the file was built without it", async () => {
    await video("a", ["one"]); await video("b", ["two"]);
    const finished = (await shardRef("b").get()).data();
    await shardRef("b").update({ pending: true });
    const put = storage.putWords.getMockImplementation();
    storage.putWords.mockImplementationOnce(async content => { await shardRef("b").set(finished); return put(content); });
    await update();
    expect(Object.keys((await file()).videos)).toEqual(["a"]);
    expect((await shardRef("b").get()).data().wordsPending).toBe(true);
    await update();
    expect((await search("two")).items).toHaveLength(1);
  });
  it("does not bring back a video that was removed while its words were saved", async () => {
    await video("a", ["one"]); await update(); await video("b", ["two"]);
    const put = storage.putWords.getMockImplementation();
    storage.putWords.mockImplementationOnce(async content => { await shardRef("b").delete(); return put(content); });
    await update();
    expect(Object.keys((await file()).videos)).toEqual(["a"]);
  });
  it("keeps a restored video when its old removal event comes late", async () => {
    await video("a", ["one"]); await video("b", ["one"]); await update();
    await update({ removed: ["a"] });
    expect(storage.putWords).toHaveBeenCalledTimes(1);
    expect((await search("one")).items).toHaveLength(2);
  });
  it("keeps a video that is restored while its removal is saved", async () => {
    await video("a", ["one"]); await video("b", ["one"]); await update();
    await shardRef("a").delete();
    const put = storage.putWords.getMockImplementation();
    storage.putWords.mockImplementationOnce(async content => { await video("a", ["one"]); return put(content); });
    await update({ removed: ["a"] });
    expect((await search("one")).items.map(item => item.asset.id)).toEqual(["a", "b"]);
  });
  it("is built again when it is missing or belongs to another storage place", async () => {
    await video("a", ["one"]); await update();
    objects.delete((await stateRef().get()).data().objectVersion);
    expect((await search("one")).items).toHaveLength(1);
    await stateRef().update({ identity: "old" });
    expect((await search("one")).items).toHaveLength(1);
    expect(storage.putWords).toHaveBeenCalledTimes(3);
  });
  it("leaves one unreadable shard out, and fails for a storage fault that can pass", async () => {
    await video("a", ["one"]); await video("b", ["one"]);
    const { digest } = (await shardRef("a").get()).data();
    const content = objects.get(digest); objects.delete(digest);
    storage.read.mockRejectedValueOnce(new Error("timeout"));
    await expect(update()).rejects.toThrow("timeout");
    await update();
    expect(Object.keys((await file()).videos)).toEqual(["b"]);
    objects.set(digest, content);
  });
  it("is kept current by the shard trigger, also after a removal", async () => {
    storage.putVectors = vi.fn(async () => ({ digest: "vectors", objectVersion: "v1" }));
    const encode = async texts => ({ model: "model", vectors: texts.map(() => null) });
    const run = worker.createSearchShardWorker({ firestore, storage, encode, configFn: () => config, registryFn: () => new Map([[source.id, source]]) });
    await video("a", ["one"]); await video("b", ["one"]);
    const event = async (id, before) => ({ data: { before, after: await shardRef(id).get() } });
    await run(await event("a"));
    expect(Object.keys((await file()).videos)).toEqual(["a", "b"]);
    // The write that clears the mark, and the event of a video that is already in the file, do nothing.
    await run(await event("b"));
    expect(storage.putWords).toHaveBeenCalledTimes(1);
    const before = await shardRef("a").get(); await shardRef("a").delete();
    await run(await event("a", before));
    expect(Object.keys((await file()).videos)).toEqual(["b"]);
  });
});

describe("a search for exact words", () => {
  it("answers with the passage, its time and the text beside it, without storage details", async () => {
    await video("a", ["Good evening", "School funding rises", "Now the weather"], { createdBy: "uploader" });
    await firestore.collection("users").doc("uploader").set({ displayName: "Alex Rivera", email: "private@example.org" });
    const found = await search("funding");
    expect(found).toMatchObject({ schema: 1, more: false, videos: 1, transcripts: 1 });
    expect(found.items[0]).toMatchObject({ matches: 1, reviewed: true, languageCode: "en-US" });
    expect(found.items[0].passages.map(row => row.text)).toEqual(["Good evening", "School funding rises", "Now the weather"]);
    expect(found.items[0].passages[1]).toEqual({ id: "a/transcript/2/1", assetId: "a", transcriptId: "transcript", editRevision: 2,
      segmentIndex: 1, partIndex: 0, startSeconds: 10, endSeconds: 19, text: "School funding rises" });
    expect(found.items[0].asset.uploadedBy).toEqual({ name: "Alex Rivera" });
    expect(JSON.stringify(found)).not.toMatch(/objectKey|digest|private@example|uploader"/);
  });
  it("finds a video by its name, and finds nothing for words nobody said", async () => {
    await video("a", ["one"], { name: "Council meeting" });
    expect((await search("council")).items[0]).toMatchObject({ matches: 0, passages: [] });
    expect((await search("absent")).items).toEqual([]);
  });
  it("never shows a video that changed, waits for its new text, is deleted, or moved", async () => {
    for (const id of ["edited", "waiting", "deleted", "moved", "same"]) await video(id, ["school"]);
    await update();
    await video("edited", ["other"]); await outboxOnly("waiting"); await assetRef("deleted").update({ lifecycle: "deleted" });
    await assetRef("moved").delete();
    expect((await search("school")).items.map(item => item.asset.id)).toEqual(["same"]);
  });
  it("checks access after the search and releases nothing when it is refused", async () => {
    await video("a", ["school"]);
    await expect(search("school", { reauthorize: async () => { throw Object.assign(new Error("denied"), { status: 403 }); } })).rejects.toMatchObject({ status: 403 });
  });
  it("sends at most 100 videos, with all needed passages for the first 12", async () => {
    const texts = Array.from({ length: 20 }, () => `school ${"x".repeat(100)}`);
    for (let index = 100; index < 205; index++) await video(`v${index}`, texts);
    const found = await search("school");
    expect(found.more).toBe(true); expect(found.items).toHaveLength(100);
    expect(found.items.every(item => item.matches === 20)).toBe(true);
    // The passage after the last match comes along as its context.
    expect(found.items[0].passages).toHaveLength(13); expect(found.items[12].passages).toHaveLength(2);
  });
  it.each([undefined, "", " a ", "x".repeat(201), 5])("refuses the search text %s", query => {
    expect(() => delivery.parseShardRequest({ action: "search", sourceId: source.id, query })).toThrow();
  });
  it("refuses other fields and sources", () => {
    expect(() => delivery.parseShardRequest({ action: "search", sourceId: source.id, query: "school", epoch: "x" })).toThrow();
    expect(() => delivery.parseShardRequest({ action: "search", sourceId: "other", query: "school" })).toThrow();
  });
});

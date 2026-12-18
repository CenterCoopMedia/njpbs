// Functions test group: unit
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { memoryMediaStore } from "../helpers/memory-media-store.js";
import thumbnails from "../../functions/lib/media-thumbnails.js";
import job from "../../functions/lib/media-thumbnail-job.js";
import queue from "../../functions/lib/media-thumbnail-queue.js";
import { queueLegacyThumbnailRetries } from "../../scripts/backfill-media-thumbnail-jobs.mjs";

const { addMediaThumbnails } = thumbnails;
const { JOBS, processThumbnailTick, claimThumbnailJob, LEASE_MS, MAX_ATTEMPTS } = job;
const NOW = Date.parse("2026-12-01T22:00:00Z");
const quiet = { warn() {} };
const image = (width, height) => sharp({ create: { width, height, channels: 3, background: "green" } }).png().toBuffer();

function asset(id, overrides = {}) {
  return { kind: "image", width: 2000, height: 1000, category: "news", contentHash: createHash("sha256").update(id).digest("hex"),
    storageKey: `originals/${id}.png`, lifecycle: "active", thumbnailStatus: "retryable", ...overrides };
}

function store(buffers) {
  const writes = [];
  return { writes, get: async (key) => {
    if (!buffers.has(key)) throw new Error("Storage unavailable");
    return buffers.get(key);
  }, putFinal: async (value) => { writes.push(value.key); return { created: true }; }, deleteFinal: async () => {} };
}

const tick = (firestore, storage, options = {}) => processThumbnailTick({ firestore, storageFactory: async () => storage,
  publicOrigin: "https://media.njpbs.org", log: quiet, now: () => NOW, ...options });
const pendingJob = (record, attempts, leaseUntil) =>
  ({ state: "pending", contentHash: record.contentHash, attempts, leaseUntil, lastError: "Error" });
const jobDoc = (firestore, id) => firestore.collection(JOBS).doc(id);
const jobOf = async (firestore, id) => (await jobDoc(firestore, id).get()).data();
async function commitAsset(firestore, id, record) {
  await firestore.runTransaction(async transaction => {
    transaction.set(firestore.collection("media_assets").doc(id), record);
    queue.enqueueThumbnailJob(transaction, jobDoc(firestore, id), record);
  });
}

describe("background thumbnail job", () => {
  it("leaves an image above the request budget retryable, then renders it in the background", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("large");
    const record = asset("large");
    await commitAsset(firestore, ref.id, record);
    const buffer = await image(2000, 1000);
    const storage = store(new Map([[record.storageKey, buffer]]));
    // The request-time attempt runs within a budget this image exceeds.
    await expect(addMediaThumbnails({ firestore, storage, record: { ...record, id: "large" }, buffer,
      publicOrigin: "https://media.njpbs.org", log: quiet, maxInputPixels: 1_000_000 }))
      .resolves.toMatchObject({ thumbnailStatus: "retryable" });
    expect(storage.writes).toEqual([]);

    expect(await tick(firestore, storage)).toEqual([{ assetId: "large", state: "ready" }]);
    const stored = (await ref.get()).data();
    expect(stored.thumbnailStatus).toBe("ready");
    expect(await jobOf(firestore, "large")).toBeUndefined();
    expect(stored.thumbnails.map(entry => entry.width)).toEqual([480, 960, 1600]);
  });

  it("retries a storage failure after 1 minute, 10 minutes, 1, 6 and 24 hours, then moves the asset to failed", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("flaky");
    const record = asset("flaky");
    await commitAsset(firestore, ref.id, record);
    const storage = store(new Map());
    let at = NOW;
    for (const [attempts, wait] of [[1, 60_000], [2, 600_000], [3, 3_600_000], [4, 21_600_000], [5, 86_400_000]]) {
      expect(await tick(firestore, storage, { now: () => at })).toEqual([{ assetId: "flaky", state: "retryable" }]);
      expect(await jobOf(firestore, "flaky")).toEqual(pendingJob(record, attempts, at + wait));
      expect(await tick(firestore, storage, { now: () => at + wait - 1 })).toEqual([]);
      at += wait;
    }
    expect(await tick(firestore, storage, { now: () => at })).toEqual([{ assetId: "flaky", state: "failed" }]);
    expect((await ref.get()).data().thumbnailStatus).toBe("failed");
    expect(await jobOf(firestore, "flaky"))
      .toEqual({ state: "failed", contentHash: record.contentHash, attempts: MAX_ATTEMPTS, lastError: "Error" });
    expect(await tick(firestore, storage, { now: () => at + 86_400_000 })).toEqual([]);
  });

  it("gives a replacement original its own lease and failure count", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("replaced");
    const old = asset("replaced-old");
    const record = asset("replaced");
    // Committing the replacement queues its new hash in the same transaction.
    await jobDoc(firestore, "replaced").set(pendingJob(old, 4, NOW + 480_000));
    await commitAsset(firestore, ref.id, record);
    const storage = store(new Map([[record.storageKey, await image(600, 300)]]));
    await ref.update({ width: 600, height: 300 });
    expect(await tick(firestore, storage)).toEqual([{ assetId: "replaced", state: "ready" }]);
  });

  it("reaches active images behind archived, purged and waiting records", async () => {
    const firestore = memoryMediaStore();
    const media = firestore.collection("media_assets");
    for (let index = 0; index < 30; index++) {
      const id = `a-${String(index).padStart(2, "0")}`;
      await media.doc(id).set(asset(id, { lifecycle: index % 2 ? "archived" : "purged" }));
    }
    for (let index = 0; index < 25; index++) {
      const id = `b-${String(index).padStart(2, "0")}`;
      const record = asset(id);
      await media.doc(id).set(record);
      await jobDoc(firestore, id).set(pendingJob(record, 1, NOW + 60_000));
    }
    const record = asset("z-active", { width: 600, height: 300 });
    await commitAsset(firestore, "z-active", record);
    const storage = store(new Map([[record.storageKey, await image(600, 300)]]));
    expect(await tick(firestore, storage)).toEqual([{ assetId: "z-active", state: "ready" }]);
  });

  it("recovers on a later tick once the original can be read", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("later");
    const record = asset("later", { width: 600, height: 300 });
    await commitAsset(firestore, ref.id, record);
    const buffers = new Map();
    const storage = store(buffers);
    expect(await tick(firestore, storage)).toEqual([{ assetId: "later", state: "retryable" }]);
    buffers.set(record.storageKey, await image(600, 300));
    expect(await tick(firestore, storage, { now: () => NOW + 60_000 })).toEqual([{ assetId: "later", state: "ready" }]);
  });

  it("marks an image the renderer refuses unavailable at once", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("broken");
    const record = asset("broken");
    await commitAsset(firestore, ref.id, record);
    const storage = store(new Map([[record.storageKey, Buffer.from("not an image")]]));
    expect(await tick(firestore, storage)).toEqual([{ assetId: "broken", state: "unavailable" }]);
  });

  it("refuses an image outside the decode bound", async () => {
    const firestore = memoryMediaStore();
    const record = asset("huge", { width: 2000, height: 1000 });
    await commitAsset(firestore, "huge", record);
    const storage = store(new Map([[record.storageKey, await image(2000, 1000)]]));
    expect(await tick(firestore, storage, { maxInputPixels: 1_000_000 }))
      .toEqual([{ assetId: "huge", state: "unavailable" }]);
    expect(storage.writes).toEqual([]);
  });

  it("skips leased, settled, archived and non-image assets", async () => {
    const firestore = memoryMediaStore();
    const media = firestore.collection("media_assets");
    const leased = asset("leased");
    await media.doc("leased").set(leased);
    await jobDoc(firestore, "leased").set({ state: "leased", contentHash: leased.contentHash, attempts: 0, leaseUntil: NOW + LEASE_MS });
    const ineligible = {
      ready: { thumbnailStatus: "ready" },
      failed: { thumbnailStatus: "failed" },
      archived: { lifecycle: "archived" },
      purged: { lifecycle: "purged" },
      document: { kind: "document" },
      legacy: { thumbnailStatus: undefined },
      replaced: { contentHash: "new-original" },
    };
    for (const [id, overrides] of Object.entries(ineligible)) {
      await media.doc(id).set(asset(id, overrides));
      await jobDoc(firestore, id).set(pendingJob(asset(id), 1, NOW));
    }
    const storageFactory = vi.fn();
    expect(await processThumbnailTick({ firestore, storageFactory, log: quiet, now: () => NOW,
      limit: Object.keys(ineligible).length })).toEqual([]);
    expect(storageFactory).not.toHaveBeenCalled();
    for (const id of Object.keys(ineligible)) expect(await jobOf(firestore, id)).toBeUndefined();
    expect((await jobOf(firestore, "leased")).leaseUntil).toBe(NOW + LEASE_MS);
  });

  it("claims without writing the asset, so a staff save in progress sees the record it read", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("editing");
    const record = asset("editing");
    await commitAsset(firestore, ref.id, record);
    expect(await claimThumbnailJob(firestore, ref, NOW)).toMatchObject({ record: { id: "editing" } });
    expect((await ref.get()).data()).toEqual(record);
    expect(await jobOf(firestore, "editing")).toEqual({ state: "leased", contentHash: record.contentHash,
      attempts: 0, leaseUntil: NOW + LEASE_MS });
  });

  it("marks an asset whose thumbnails are already attached ready", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("attached");
    const record = asset("attached", { width: 600, height: 300,
      thumbnails: [{ width: 480, height: 240, storageKey: "thumbs/attached-480.webp", url: "https://media.njpbs.org/a" }] });
    await commitAsset(firestore, ref.id, record);
    const storage = store(new Map([[record.storageKey, await image(600, 300)]]));
    expect(await tick(firestore, storage)).toEqual([{ assetId: "attached", state: "ready" }]);
  });

  it("makes one empty due query and no asset reads with a future retry backlog", async () => {
    const firestore = memoryMediaStore();
    for (let index = 0; index < 30; index++) {
      const id = `waiting-${index}`;
      const record = asset(id);
      await firestore.collection("media_assets").doc(id).set(record);
      await jobDoc(firestore, id).set(pendingJob(record, 1, NOW + 60_000));
    }
    const readCollection = vi.spyOn(firestore, "collection");
    const transact = vi.spyOn(firestore, "runTransaction");
    const getStorage = vi.fn();
    expect(await processThumbnailTick({ firestore, storageFactory: getStorage, log: quiet, now: () => NOW })).toEqual([]);
    expect(readCollection.mock.calls).toEqual([[JOBS]]);
    expect(transact).not.toHaveBeenCalled();
    expect(getStorage).not.toHaveBeenCalled();
  });

  it("queues older retryable originals without changing existing backoff", async () => {
    const firestore = memoryMediaStore();
    const media = firestore.collection("media_assets");
    const orphan = asset("orphan");
    const waiting = asset("waiting");
    await media.doc("orphan").set(orphan);
    await media.doc("waiting").set(waiting);
    await media.doc("withdrawn").set(asset("withdrawn", { lifecycle: "tombstoned" }));
    await jobDoc(firestore, "waiting").set(pendingJob(waiting, 2, NOW + 120_000));

    expect(await queueLegacyThumbnailRetries(firestore)).toEqual({ queued: 1 });
    expect(await queueLegacyThumbnailRetries(firestore)).toEqual({ queued: 0 });
    expect(await jobOf(firestore, "orphan")).toMatchObject({ state: "pending", contentHash: orphan.contentHash, leaseUntil: 0 });
    expect(await jobOf(firestore, "waiting")).toEqual(pendingJob(waiting, 2, NOW + 120_000));
    expect(await jobOf(firestore, "withdrawn")).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { memoryMediaStore } from "../helpers/memory-media-store.js";
import thumbnails from "../../functions/lib/media-thumbnails.js";
import job from "../../functions/lib/media-thumbnail-job.js";

const { addMediaThumbnails } = thumbnails;
const { processThumbnailTick, LEASE_MS, MAX_FAILURES } = job;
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

describe("background thumbnail job", () => {
  it("leaves an image above the request budget retryable, then renders it in the background", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("large");
    const record = asset("large");
    await ref.set(record);
    const buffer = await image(2000, 1000);
    const storage = store(new Map([[record.storageKey, buffer]]));
    // The request-time attempt runs within a budget this image exceeds.
    await expect(addMediaThumbnails({ firestore, storage, record: { ...record, id: "large" }, buffer,
      publicOrigin: "https://media.njpbs.org", log: quiet, maxInputPixels: 1_000_000 }))
      .resolves.toMatchObject({ thumbnailStatus: "retryable" });
    expect(storage.writes).toEqual([]);

    expect(await tick(firestore, storage)).toEqual([{ assetId: "large", state: "ready" }]);
    const stored = (await ref.get()).data();
    expect(stored).toMatchObject({ thumbnailStatus: "ready", thumbnailLeaseUntil: 0 });
    expect(stored.thumbnails.map(entry => entry.width)).toEqual([480, 960, 1600]);
  });

  it("retries after a failed attempt and stops after the last allowed failure", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("flaky");
    await ref.set(asset("flaky"));
    const storage = store(new Map());
    for (let attempt = 1; attempt < MAX_FAILURES; attempt++) {
      expect(await tick(firestore, storage)).toEqual([{ assetId: "flaky", state: "retryable" }]);
      expect((await ref.get()).data()).toMatchObject({ thumbnailFailures: attempt, thumbnailLeaseUntil: 0 });
    }
    expect(await tick(firestore, storage)).toEqual([{ assetId: "flaky", state: "unavailable" }]);
    expect(await tick(firestore, storage)).toEqual([]);
  });

  it("recovers on a later tick once the original can be read", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("later");
    const record = asset("later", { width: 600, height: 300 });
    await ref.set(record);
    const buffers = new Map();
    const storage = store(buffers);
    expect(await tick(firestore, storage)).toEqual([{ assetId: "later", state: "retryable" }]);
    buffers.set(record.storageKey, await image(600, 300));
    expect(await tick(firestore, storage)).toEqual([{ assetId: "later", state: "ready" }]);
  });

  it("marks an image the renderer refuses unavailable at once", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("broken");
    const record = asset("broken");
    await ref.set(record);
    const storage = store(new Map([[record.storageKey, Buffer.from("not an image")]]));
    expect(await tick(firestore, storage)).toEqual([{ assetId: "broken", state: "unavailable" }]);
  });

  it("refuses an image outside the decode bound", async () => {
    const firestore = memoryMediaStore();
    const record = asset("huge", { width: 2000, height: 1000 });
    await firestore.collection("media_assets").doc("huge").set(record);
    const storage = store(new Map([[record.storageKey, await image(2000, 1000)]]));
    expect(await tick(firestore, storage, { maxInputPixels: 1_000_000 }))
      .toEqual([{ assetId: "huge", state: "unavailable" }]);
    expect(storage.writes).toEqual([]);
  });

  it("skips leased, settled, archived and non-image assets", async () => {
    const firestore = memoryMediaStore();
    const media = firestore.collection("media_assets");
    await media.doc("leased").set(asset("leased", { thumbnailLeaseUntil: NOW + LEASE_MS }));
    await media.doc("ready").set(asset("ready", { thumbnailStatus: "ready" }));
    await media.doc("archived").set(asset("archived", { lifecycle: "archived" }));
    await media.doc("document").set(asset("document", { kind: "document" }));
    await media.doc("legacy").set(asset("legacy", { thumbnailStatus: undefined }));
    const storage = store(new Map());
    expect(await tick(firestore, storage)).toEqual([]);
    expect((await media.doc("leased").get()).data().thumbnailLeaseUntil).toBe(NOW + LEASE_MS);
  });

  it("marks an asset whose thumbnails are already attached ready", async () => {
    const firestore = memoryMediaStore();
    const ref = firestore.collection("media_assets").doc("attached");
    const record = asset("attached", { width: 600, height: 300,
      thumbnails: [{ width: 480, height: 240, storageKey: "thumbs/attached-480.webp", url: "https://media.njpbs.org/a" }] });
    await ref.set(record);
    const storage = store(new Map([[record.storageKey, await image(600, 300)]]));
    expect(await tick(firestore, storage)).toEqual([{ assetId: "attached", state: "ready" }]);
  });
});

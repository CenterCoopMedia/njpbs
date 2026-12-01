"use strict";

// Background thumbnail job (#290). An upload or replacement commits the original
// with `thumbnailStatus: "retryable"` and renders thumbnails during the request
// only within the web-copy budget. This job renders every image still marked
// retryable, up to the upload bound, so a large original or a failed request-time
// attempt gets thumbnails without holding an editor's request.
const { MAX_IMAGE_PIXELS } = require("./media-contract");
const { addMediaThumbnails, thumbnailWidths } = require("./media-thumbnails");

const LEASE_MS = 5 * 60 * 1000;
const MAX_FAILURES = 5;
// Each tick renders a few assets one after another and leaves the rest for the next.
const ASSETS_PER_TICK = 3;

const leaseUntil = (document) => Number(document.thumbnailLeaseUntil ?? 0);

async function claimThumbnailJob(firestore, ref, now) {
  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current || current.kind !== "image" || current.lifecycle !== "active" ||
        current.thumbnailStatus !== "retryable" || leaseUntil(current) > now) {
      return null;
    }
    transaction.update(ref, { thumbnailLeaseUntil: now + LEASE_MS });
    return { ...current, id: ref.id };
  });
}

const hasEveryWidth = (document) => Array.isArray(document.thumbnails) && thumbnailWidths(document.width)
  .every(width => document.thumbnails.some(thumbnail => thumbnail.width === width));

// Release the claim. Thumbnails already attached make the asset ready. Otherwise
// an unclassified failure (storage, persistence) leaves it retryable, and after
// MAX_FAILURES attempts it stops, as an image failure does at once. A replaced
// asset keeps its new state.
async function settleThumbnailJob(firestore, ref, record, { outOfBounds = false } = {}) {
  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current) return;
    if (current.thumbnailStatus !== "retryable" || current.contentHash !== record.contentHash) {
      transaction.update(ref, { thumbnailLeaseUntil: 0 });
      return;
    }
    if (outOfBounds) {
      transaction.update(ref, { thumbnailStatus: "unavailable", thumbnailLeaseUntil: 0 });
      return;
    }
    if (hasEveryWidth(current)) {
      transaction.update(ref, { thumbnailStatus: "ready", thumbnailLeaseUntil: 0 });
      return;
    }
    const failures = Number(current.thumbnailFailures ?? 0) + 1;
    transaction.update(ref, { thumbnailFailures: failures, thumbnailLeaseUntil: 0,
      ...(failures >= MAX_FAILURES ? { thumbnailStatus: "unavailable" } : {}) });
  });
}

async function processThumbnailTick({ firestore, storageFactory, publicOrigin, log, now = Date.now,
  limit = ASSETS_PER_TICK, maxInputPixels = MAX_IMAGE_PIXELS }) {
  const due = await firestore.collection("media_assets").where("thumbnailStatus", "==", "retryable")
    .limit(limit * 4).get();
  const results = [];
  let storage;
  for (const snapshot of due.docs) {
    if (results.length >= limit) break;
    if (leaseUntil(snapshot.data()) > now()) continue;
    const record = await claimThumbnailJob(firestore, snapshot.ref, now());
    if (!record) continue;
    // Upload validation admits nothing above this bound; a record that claims more
    // is refused without reading its original.
    const outOfBounds = !(record.width * record.height <= maxInputPixels);
    if (!outOfBounds) {
      try {
        storage ??= await storageFactory();
        const buffer = await storage.get(record.storageKey);
        await addMediaThumbnails({ firestore, storage, record, buffer, publicOrigin,
          log, maxInputPixels });
      } catch (error) {
        log.warn("Background thumbnail attempt failed", { assetId: record.id, error: error?.name || "Error" });
      }
    }
    await settleThumbnailJob(firestore, snapshot.ref, record, { outOfBounds });
    const settled = (await snapshot.ref.get()).data();
    results.push({ assetId: record.id, state: settled?.thumbnailStatus ?? "missing" });
  }
  return results;
}

module.exports = { processThumbnailTick, claimThumbnailJob, settleThumbnailJob, LEASE_MS, MAX_FAILURES };

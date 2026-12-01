"use strict";

// Background thumbnail job (#290). An upload or replacement commits the original
// with `thumbnailStatus: "retryable"` and renders thumbnails during the request
// only within the web-copy budget. This job renders every image still marked
// retryable, up to the upload bound, so a large original or a failed request-time
// attempt gets thumbnails without holding an editor's request.
//
// `thumbnailJob` holds the lease and failure count for one original, named by its
// content hash. A replacement carries the old map over, but its new hash makes
// that map void, so the new original starts with no lease and no failures.
const { randomUUID } = require("node:crypto");
const { FieldPath } = require("firebase-admin/firestore");
const { MAX_IMAGE_PIXELS } = require("./media-contract");
const { addMediaThumbnails, thumbnailWidths } = require("./media-thumbnails");

const LEASE_MS = 5 * 60 * 1000;
const MAX_BACKOFF_MS = 60 * 60 * 1000;
// Each tick renders a few assets one after another and leaves the rest for the next.
const ASSETS_PER_TICK = 3;
const PAGE_SIZE = 20;
const MAX_PAGES = 5;

function jobState(document) {
  const job = document.thumbnailJob;
  return job && job.contentHash === document.contentHash
    ? { leaseUntil: Number(job.leaseUntil ?? 0), failures: Number(job.failures ?? 0) }
    : { leaseUntil: 0, failures: 0 };
}

// The wait after the nth unclassified failure: 1, 2, 4 ... minutes, at most an hour.
const backoffMs = (failures) => Math.min(60 * 1000 * 2 ** (failures - 1), MAX_BACKOFF_MS);

async function claimThumbnailJob(firestore, ref, now) {
  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current || current.kind !== "image" || current.lifecycle !== "active" ||
        current.thumbnailStatus !== "retryable" || jobState(current).leaseUntil > now) {
      return null;
    }
    transaction.update(ref, { thumbnailJob: { contentHash: current.contentHash,
      failures: jobState(current).failures, leaseUntil: now + LEASE_MS } });
    return { ...current, id: ref.id };
  });
}

const hasEveryWidth = (document) => Array.isArray(document.thumbnails) && thumbnailWidths(document.width)
  .every(width => document.thumbnails.some(thumbnail => thumbnail.width === width));

// Release the claim. Thumbnails already attached make the asset ready, and a
// record outside the decode bound is unavailable. Any other failure (storage,
// persistence) stays retryable and waits longer after each attempt, so an
// outage delays thumbnails without abandoning them. A replaced asset keeps the
// state its replacement set.
async function settleThumbnailJob(firestore, ref, record, { now, outOfBounds = false }) {
  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current || current.thumbnailStatus !== "retryable" || current.contentHash !== record.contentHash) return;
    if (outOfBounds) {
      transaction.update(ref, { thumbnailStatus: "unavailable" });
      return;
    }
    if (hasEveryWidth(current)) {
      transaction.update(ref, { thumbnailStatus: "ready" });
      return;
    }
    const failures = jobState(current).failures + 1;
    transaction.update(ref, { thumbnailJob: { contentHash: current.contentHash, failures,
      leaseUntil: now + backoffMs(failures) } });
  });
}

// Equality filters keep archived, purged and non-image records out of the pages,
// and paging steps past assets that are leased or waiting out a backoff. Each
// tick starts at a random asset id and wraps around, so images that keep failing
// at the front of the id order cannot hide the images after them.
async function* retryableImages(firestore, start) {
  const base = firestore.collection("media_assets").where("thumbnailStatus", "==", "retryable")
    .where("lifecycle", "==", "active").where("kind", "==", "image")
    .orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
  let pages = 0;
  for (const [cursor, end] of [[start, null], [null, start]]) {
    let query = cursor === null ? base : base.startAfter(cursor);
    while (pages++ < MAX_PAGES) {
      const snapshot = await query.get();
      const docs = end === null ? snapshot.docs : snapshot.docs.filter(doc => doc.id <= end);
      yield* docs;
      if (snapshot.docs.length < PAGE_SIZE || docs.length < snapshot.docs.length) break;
      query = base.startAfter(snapshot.docs.at(-1).id);
    }
  }
}

async function processThumbnailTick({ firestore, storageFactory, publicOrigin, log, now = Date.now,
  limit = ASSETS_PER_TICK, maxInputPixels = MAX_IMAGE_PIXELS, start = randomUUID() }) {
  const results = [];
  let storage;
  for await (const snapshot of retryableImages(firestore, start)) {
    if (results.length >= limit) break;
    if (jobState(snapshot.data()).leaseUntil > now()) continue;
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
    await settleThumbnailJob(firestore, snapshot.ref, record, { now: now(), outOfBounds });
    const settled = (await snapshot.ref.get()).data();
    results.push({ assetId: record.id, state: settled?.thumbnailStatus ?? "missing" });
  }
  return results;
}

module.exports = { processThumbnailTick, claimThumbnailJob, settleThumbnailJob, LEASE_MS, MAX_BACKOFF_MS };

"use strict";

// Background thumbnail job (#290). An upload or replacement commits the original
// with `thumbnailStatus: "retryable"` and renders thumbnails during the request
// only within the web-copy budget. This job renders every image still marked
// retryable, up to the upload bound, so a large original or a failed request-time
// attempt gets thumbnails without holding an editor's request.
//
// Job states, for one original (named by `thumbnailJob.contentHash`):
// - pending: `thumbnailStatus` is "retryable" and no live lease is held. A
//   replacement carries the old `thumbnailJob` over; its new hash voids it, so
//   the new original is pending with no attempts.
// - leased: a tick claimed it (`thumbnailJob.state` "leased", `leaseUntil` in
//   the future). An expired lease is pending again.
// - done: `thumbnailStatus` is "ready", or "unavailable" when the renderer
//   refuses the image or it is outside the decode bound.
// - failed: after MAX_ATTEMPTS attempts that failed for another reason (storage,
//   persistence), `thumbnailStatus` is "failed" and `thumbnailJob` keeps the last
//   error. It leaves the retryable set; Boardwalk shows "Thumbnail failed" and the
//   original stays usable.
const { MAX_IMAGE_PIXELS } = require("./media-contract");
const { addMediaThumbnails, thumbnailWidths } = require("./media-thumbnails");

const LEASE_MS = 5 * 60 * 1000;
// Waits between attempts. They span about a day, so a storage outage of a few
// hours delays thumbnails instead of failing every upload made during it.
const RETRY_DELAYS_MS = [60 * 1000, 10 * 60 * 1000, 60 * 60 * 1000, 6 * 60 * 60 * 1000, 24 * 60 * 60 * 1000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
// Each tick renders a few assets one after another and leaves the rest for the next.
const ASSETS_PER_TICK = 3;
const PAGE_SIZE = 20;
const MAX_PAGES = 5;

function attemptState(document) {
  const job = document.thumbnailJob;
  return job && job.contentHash === document.contentHash
    ? { leaseUntil: Number(job.leaseUntil ?? 0), attempts: Number(job.attempts ?? 0) }
    : { leaseUntil: 0, attempts: 0 };
}


async function claimThumbnailJob(firestore, ref, now) {
  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current || current.kind !== "image" || current.lifecycle !== "active" ||
        current.thumbnailStatus !== "retryable" || attemptState(current).leaseUntil > now) {
      return null;
    }
    transaction.update(ref, { thumbnailJob: { state: "leased", contentHash: current.contentHash,
      attempts: attemptState(current).attempts, leaseUntil: now + LEASE_MS } });
    return { ...current, id: ref.id };
  });
}

const hasEveryWidth = (document) => Array.isArray(document.thumbnails) && thumbnailWidths(document.width)
  .every(width => document.thumbnails.some(thumbnail => thumbnail.width === width));

// Release the claim and move the record to its next state. A replaced asset
// keeps the state its replacement set.
async function settleThumbnailJob(firestore, ref, record, { now, outOfBounds = false, error = null }) {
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
    const attempts = attemptState(current).attempts + 1;
    const lastError = error ?? "ThumbnailNotSaved";
    // Coordinator ruling (Dec. 1, 2026): "failed" is an end state, reached only
    // after about a day of attempts, so images that never succeed leave the queue
    // and Boardwalk names them.
    transaction.update(ref, attempts >= MAX_ATTEMPTS
      ? { thumbnailStatus: "failed", thumbnailJob: { state: "failed", contentHash: current.contentHash, attempts, lastError } }
      : { thumbnailJob: { state: "pending", contentHash: current.contentHash, attempts, lastError,
        leaseUntil: now + RETRY_DELAYS_MS[attempts - 1] } });
  });
}

// Equality filters keep archived, purged and non-image records out of the pages,
// and paging steps past records that are leased or waiting to retry.
async function* retryableImages(firestore) {
  let query = firestore.collection("media_assets").where("thumbnailStatus", "==", "retryable")
    .where("lifecycle", "==", "active").where("kind", "==", "image").limit(PAGE_SIZE);
  for (let page = 0; page < MAX_PAGES; page++) {
    const snapshot = await query.get();
    yield* snapshot.docs;
    if (snapshot.docs.length < PAGE_SIZE) return;
    query = query.startAfter(snapshot.docs.at(-1));
  }
}

async function processThumbnailTick({ firestore, storageFactory, publicOrigin, log, now = Date.now,
  limit = ASSETS_PER_TICK, maxInputPixels = MAX_IMAGE_PIXELS }) {
  const results = [];
  let storage;
  for await (const snapshot of retryableImages(firestore)) {
    if (results.length >= limit) break;
    if (attemptState(snapshot.data()).leaseUntil > now()) continue;
    const record = await claimThumbnailJob(firestore, snapshot.ref, now());
    if (!record) continue;
    // Upload validation admits nothing above this bound; a record that claims more
    // is refused without reading its original.
    const outOfBounds = !(record.width * record.height <= maxInputPixels);
    let error = null;
    if (!outOfBounds) {
      try {
        storage ??= await storageFactory();
        const buffer = await storage.get(record.storageKey);
        await addMediaThumbnails({ firestore, storage, record, buffer, publicOrigin,
          log, maxInputPixels });
      } catch (caught) {
        error = caught?.name || "Error";
        log.warn("Background thumbnail attempt failed", { assetId: record.id, error });
      }
    }
    await settleThumbnailJob(firestore, snapshot.ref, record, { now: now(), outOfBounds, error });
    const settled = (await snapshot.ref.get()).data();
    results.push({ assetId: record.id, state: settled?.thumbnailStatus ?? "missing" });
  }
  return results;
}

module.exports = { processThumbnailTick, claimThumbnailJob, settleThumbnailJob, LEASE_MS, MAX_ATTEMPTS };

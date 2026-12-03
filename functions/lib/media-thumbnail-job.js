"use strict";

// Background thumbnail job (#290). An upload or replacement commits the original
// with `thumbnailStatus: "retryable"` and renders thumbnails during the request
// only within the web-copy budget. This job renders every image still marked
// retryable, up to the upload bound, so a large original or a failed request-time
// attempt gets thumbnails without holding an editor's request.
//
// The lease and attempt count live in media_thumbnail_jobs/{assetId}, never on
// the asset, so a claim cannot change a record a staff save is about to commit.
// A job names its original by content hash; after a replacement the hash differs
// and the old job counts for nothing.
//
// Job states, for one original:
// - pending: the asset's `thumbnailStatus` is "retryable" and its job holds no
//   live lease (no job, a job for another hash, or `leaseUntil` in the past).
// - leased: a tick claimed it (job `state` "leased", `leaseUntil` in the future).
// - done: the asset's `thumbnailStatus` is "ready", or "unavailable" when the
//   renderer refuses the image or it is outside the decode bound. The job is
//   deleted.
// - failed: after MAX_ATTEMPTS attempts that failed for another reason (storage,
//   persistence), the asset's `thumbnailStatus` is "failed" and the job keeps
//   `state` "failed" with the last error. It leaves the retryable set; Boardwalk
//   shows "Thumbnail failed" and the original stays usable.
const { MAX_IMAGE_PIXELS, thumbnailWidths } = require("./media-contract");
const { addMediaThumbnails } = require("./media-thumbnails");

const JOBS = "media_thumbnail_jobs";
const LEASE_MS = 5 * 60 * 1000;
// Waits between attempts. They span about a day, so a storage outage of a few
// hours delays thumbnails instead of failing every upload made during it.
const RETRY_DELAYS_MS = [60 * 1000, 10 * 60 * 1000, 60 * 60 * 1000, 6 * 60 * 60 * 1000, 24 * 60 * 60 * 1000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
// Each tick renders a few assets one after another and leaves the rest for the next.
const ASSETS_PER_TICK = 3;
const PAGE_SIZE = 20;
const MAX_PAGES = 5;

function attemptState(job, asset) {
  return job && job.contentHash === asset.contentHash
    ? { leaseUntil: Number(job.leaseUntil ?? 0), attempts: Number(job.attempts ?? 0) }
    : { leaseUntil: 0, attempts: 0 };
}

const jobRef = (firestore, assetId) => firestore.collection(JOBS).doc(assetId);
const dataOf = (snapshot) => (snapshot.exists ? snapshot.data() : null);

async function claimThumbnailJob(firestore, ref, now) {
  return firestore.runTransaction(async (transaction) => {
    const job = jobRef(firestore, ref.id);
    const current = dataOf(await transaction.get(ref));
    const state = dataOf(await transaction.get(job));
    if (!current || current.kind !== "image" || current.lifecycle !== "active" ||
        current.thumbnailStatus !== "retryable" || attemptState(state, current).leaseUntil > now) {
      return null;
    }
    transaction.set(job, { state: "leased", contentHash: current.contentHash,
      attempts: attemptState(state, current).attempts, leaseUntil: now + LEASE_MS });
    return { ...current, id: ref.id };
  });
}

const hasEveryWidth = (document) => Array.isArray(document.thumbnails) && thumbnailWidths(document.width)
  .every(width => document.thumbnails.some(thumbnail => thumbnail.width === width));

// Release the claim and move the original to its next state. A replaced asset
// keeps the state its replacement set; its new hash already voids this job.
async function settleThumbnailJob(firestore, ref, record, { now, outOfBounds = false, error = null }) {
  await firestore.runTransaction(async (transaction) => {
    const job = jobRef(firestore, ref.id);
    const current = dataOf(await transaction.get(ref));
    const state = dataOf(await transaction.get(job));
    if (!current || current.contentHash !== record.contentHash) return;
    if (current.thumbnailStatus === "ready" || current.thumbnailStatus === "unavailable") {
      transaction.delete(job);
      return;
    }
    if (current.thumbnailStatus !== "retryable") return;
    if (outOfBounds || hasEveryWidth(current)) {
      transaction.update(ref, { thumbnailStatus: outOfBounds ? "unavailable" : "ready" });
      transaction.delete(job);
      return;
    }
    const attempts = attemptState(state, current).attempts + 1;
    const lastError = error ?? "ThumbnailNotSaved";
    if (attempts >= MAX_ATTEMPTS) {
      // Coordinator ruling (Dec. 1, 2026): "failed" is an end state, reached only
      // after about a day of attempts, so images that never succeed leave the
      // queue and Boardwalk names them.
      transaction.update(ref, { thumbnailStatus: "failed" });
      transaction.set(job, { state: "failed", contentHash: current.contentHash, attempts, lastError });
      return;
    }
    transaction.set(job, { state: "pending", contentHash: current.contentHash, attempts, lastError,
      leaseUntil: now + RETRY_DELAYS_MS[attempts - 1] });
  });
}

// Equality filters keep archived, purged and non-image records out of the pages,
// and paging steps past records that are leased or waiting to retry.
// Each page reads its jobs in one batch and yields only records whose retry
// time has come, so a waiting image costs no claim transaction (#1140).
async function* retryableImages(firestore, now) {
  let query = firestore.collection("media_assets").where("thumbnailStatus", "==", "retryable")
    .where("lifecycle", "==", "active").where("kind", "==", "image").limit(PAGE_SIZE);
  for (let page = 0; page < MAX_PAGES; page++) {
    const snapshot = await query.get();
    if (!snapshot.docs.length) return;
    const jobs = await firestore.getAll(...snapshot.docs.map(row => jobRef(firestore, row.id)));
    const at = now();
    yield* snapshot.docs.filter((row, index) => attemptState(dataOf(jobs[index]), row.data()).leaseUntil <= at);
    if (snapshot.docs.length < PAGE_SIZE) return;
    query = query.startAfter(snapshot.docs.at(-1));
  }
}

async function processThumbnailTick({ firestore, storageFactory, publicOrigin, log, now = Date.now,
  limit = ASSETS_PER_TICK, maxInputPixels = MAX_IMAGE_PIXELS }) {
  const results = [];
  let storage;
  for await (const snapshot of retryableImages(firestore, now)) {
    if (results.length >= limit) break;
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

module.exports = { JOBS, processThumbnailTick, claimThumbnailJob, settleThumbnailJob, LEASE_MS, MAX_ATTEMPTS };

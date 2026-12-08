"use strict";

// Keep scheduling state on a separate document so thumbnail claims do not
// interfere with a staff save of the media asset.
const JOBS = "media_thumbnail_jobs";
const jobRef = (firestore, assetId) => firestore.collection(JOBS).doc(assetId);

function isRetryableThumbnailAsset(asset) {
  return asset?.kind === "image" && asset.lifecycle === "active" && asset.thumbnailStatus === "retryable";
}

function enqueueThumbnailJob(transaction, ref, asset, eligibleAt = 0) {
  transaction.set(ref, { state: "pending", contentHash: asset.contentHash, attempts: 0, leaseUntil: eligibleAt });
}

async function ensureThumbnailJob(transaction, ref, asset, eligibleAt) {
  if (!isRetryableThumbnailAsset(asset)) return false;
  const job = (await transaction.get(ref)).data();
  if (job?.contentHash === asset.contentHash && Number.isFinite(job.leaseUntil)) return false;
  enqueueThumbnailJob(transaction, ref, asset, eligibleAt);
  return true;
}

module.exports = { JOBS, jobRef, isRetryableThumbnailAsset, enqueueThumbnailJob, ensureThumbnailJob };

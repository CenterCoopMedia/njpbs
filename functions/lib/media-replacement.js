"use strict";

// One deterministic server-only document serializes binary replacement against every other
// asset mutation. The content-hash owner keeps the attempt that wrote the stored object.

function mediaReplacementRef(firestore, assetId) {
  return firestore.collection("system/media/replacements").doc(assetId);
}

/** True until the lease of this claim ends. A claim without a readable lease counts as running. */
function mediaClaimRuns(claim, now = Date.now()) {
  return Boolean(claim) && !(Date.parse(claim.leaseExpiresAt) <= now);
}

/**
 * True while a request replaces the file. A request that fails removes its claim. One that was stopped, for example at
 * its time limit, leaves the claim behind: it can never commit after its lease, so the image is free again.
 */
function mediaReplacementRuns(snapshot) {
  return mediaClaimRuns(snapshot?.data());
}

module.exports = { mediaClaimRuns, mediaReplacementRef, mediaReplacementRuns };

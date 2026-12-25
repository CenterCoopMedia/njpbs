"use strict";

// One deterministic server-only document serializes binary replacement against every other
// asset mutation.

const REPLACEMENTS = "system/media/replacements";

function mediaReplacementRef(firestore, assetId) {
  return firestore.collection(REPLACEMENTS).doc(assetId);
}

/** True until the lease of this claim ends. A claim without a readable lease counts as running. */
function mediaClaimRuns(claim, now = Date.now()) {
  return Boolean(claim) && !(Date.parse(claim.leaseExpiresAt) <= now);
}

/** True when the attempt that reserved a file ended without a result. A purge never ends this way: it needs its receipt. */
function mediaReservationEnded(owner, now) {
  return ["reserved", "object_ready", "capacity_cleanup"].includes(owner.state) && !mediaClaimRuns(owner, now);
}

/**
 * True while a request replaces the file. A request that fails removes its claim. One that was stopped, for example at
 * its time limit, leaves the claim behind: it can never commit after its lease, so the image is free again.
 */
function mediaReplacementRuns(snapshot) {
  return Boolean(snapshot?.exists) && mediaClaimRuns(snapshot.data());
}

const pendingReads = new WeakMap();

/** The active claims in one transaction. The public lists can check many images in this small collection at once.
 * @returns {Promise<Set<string>>} */
function pendingMediaReplacements(firestore, transaction) {
  let pending = pendingReads.get(transaction);
  if (!pending) {
    pending = transaction
      .get(firestore.collection(REPLACEMENTS).select("leaseExpiresAt"))
      .then(({ docs }) => new Set(docs.filter(mediaReplacementRuns).map((row) => row.id)));
    pendingReads.set(transaction, pending);
  }
  return pending;
}

module.exports = {
  mediaClaimRuns,
  mediaReplacementRef,
  mediaReplacementRuns,
  mediaReservationEnded,
  pendingMediaReplacements,
};

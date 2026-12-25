"use strict";

// One deterministic server-only document serializes binary replacement against every other
// asset mutation. The content-hash owner remains the durable cross-service recovery receipt.

const REPLACEMENTS = "system/media/replacements";

function mediaReplacementRef(firestore, assetId) {
  return firestore.collection(REPLACEMENTS).doc(assetId);
}

const pendingReads = new WeakMap();

/** The ids of the files that are being replaced now, from one query for each transaction. A record exists only during
 * a replacement, so one read for each image of a public list asked for hundreds of records that do not exist.
 * @returns {Promise<Set<string>>} */
function pendingMediaReplacements(firestore, transaction) {
  let pending = pendingReads.get(transaction);
  if (!pending) {
    pending = transaction
      .get(firestore.collection(REPLACEMENTS).select())
      .then(({ docs }) => new Set(docs.map((row) => row.id)));
    pendingReads.set(transaction, pending);
  }
  return pending;
}

module.exports = { mediaReplacementRef, pendingMediaReplacements };

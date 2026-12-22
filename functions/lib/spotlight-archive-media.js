"use strict";

// The files of the NJ Spotlight archive. The media library holds at most 5,000 active files and
// the archive has more than 50,000, so each file has its record here and its original in the media
// store. "Edit" adds the files of one story to the library.
//
// Development only until management approves the move (#1395).

const { mediaProjection } = require("./media-contract");
const { bumpMediaDiscoveryRevision, readMediaAdmission } = require("./media-discovery");
const { ownerRef } = require("./media-hash-owner");
const { enqueueThumbnailJob, isRetryableThumbnailAsset, jobRef } = require("./media-thumbnail-queue");

const ARCHIVE_MEDIA = "spotlightArchiveMedia";

/** Each file as the public reader expects it: from the library, else from the archive. */
async function readArchiveMedia(firestore, assetIds) {
  if (!assetIds.length) return [];
  const read = (collection) => firestore.getAll(...assetIds.map((id) => firestore.doc(`${collection}/${id}`)));
  const [library, projections, archive] = await Promise.all(
    ["media_assets", "media_assets_public", ARCHIVE_MEDIA].map(read),
  );
  return assetIds.map((_, index) => {
    if (library[index].exists || !archive[index].exists)
      return { privateSnapshot: library[index], publicSnapshot: projections[index] };
    const { record } = archive[index].data();
    const snapshot = (value) => ({ exists: true, data: () => value });
    return { privateSnapshot: snapshot(record), publicSnapshot: snapshot(mediaProjection(record)) };
  });
}

/** Add the files that the library lacks. Returns false, and adds none, when the library is full. */
function addToLibrary(firestore, assetIds, now) {
  return firestore.runTransaction(async (tx) => {
    if (!assetIds.length) return true;
    const read = (collection) => tx.getAll(...assetIds.map((id) => firestore.doc(`${collection}/${id}`)));
    const library = await read("media_assets");
    const archive = await read(ARCHIVE_MEDIA);
    const added = archive.filter((doc, index) => doc.exists && !library[index].exists).map((doc) => doc.data());
    if (!added.length) return true;
    const admission = await readMediaAdmission(tx, firestore);
    if (admission.activeCount + added.length > admission.limit) return false;
    for (const { record, claim } of added) {
      tx.create(firestore.doc(`media_assets/${record.id}`), record);
      tx.create(firestore.doc(`media_assets_public/${record.id}`), mediaProjection(record));
      tx.set(ownerRef(firestore, record.contentHash, record.id), {
        ...claim,
        state: "committed",
        committedAt: now,
        updatedAt: now,
      });
      if (isRetryableThumbnailAsset(record))
        enqueueThumbnailJob(tx, jobRef(firestore, record.id), record, Date.parse(now));
    }
    bumpMediaDiscoveryRevision(tx, firestore, {
      admissionCount: admission.activeCount + added.length,
      admissionRevision: admission.revision + 1,
    });
    return true;
  });
}

module.exports = { ARCHIVE_MEDIA, addToLibrary, readArchiveMedia };

"use strict";

/**
 * Public copies that a new file, a new viewing copy or a restore took out of use.
 *
 * Each swap leaves one row with the exact public addresses it replaced. While the video
 * is still public, those addresses keep working for 14 days, because a page that a reader
 * has open can still play them. The row then has no `expiresAt` while the withdrawal owner
 * in public-video-withdrawal.js proves that nothing uses the addresses and deletes them. The
 * row goes when the copies are gone. An address that is still in use gets another day.
 *
 * The rows hold public addresses only. The original file, its viewing copies and its
 * transcripts are private, and nothing here deletes them.
 */
const { publicVideoUrls } = require("./video-block");

const RETIRED_COPIES = "mediaRetiredVideoCopies";
const PUBLIC_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

const RECHECK_MS = 24 * 60 * 60 * 1000;

function retirePublicCopy({ firestore, transaction, assetId, sessionId, media, now }) {
  const urls = media ? publicVideoUrls(media).filter(Boolean) : [];
  if (!urls.length) return;
  transaction.set(firestore.collection(RETIRED_COPIES).doc(`${assetId}-${sessionId}`), {
    assetId,
    urls,
    expiresAt: now + PUBLIC_RETENTION_MS,
  });
}

/** `docs` are all rows of the video. `releasing` rows wait for their deletion. `held` rows were not released yet. */
async function retiredCopies({ firestore, transaction, assetId }) {
  const { docs } = await transaction.get(firestore.collection(RETIRED_COPIES).where("assetId", "==", assetId));
  return {
    docs,
    held: docs.filter((row) => row.data().expiresAt !== null),
    releasing: docs.filter((row) => row.data().expiresAt === null),
  };
}

module.exports = {
  RETIRED_COPIES,
  PUBLIC_RETENTION_MS,
  RECHECK_MS,
  retirePublicCopy,
  retiredCopies,
};

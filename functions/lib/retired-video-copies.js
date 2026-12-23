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
const RETIRED_COPIES = "mediaRetiredVideoCopies";
const PUBLIC_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

const RECHECK_MS = 24 * 60 * 60 * 1000;

const mediaUrls = (media) => [media?.url, media?.posterUrl].filter(Boolean);

function retirePublicCopy({ firestore, transaction, assetId, sessionId, media, now }) {
  const urls = mediaUrls(media);
  if (!urls.length) return;
  transaction.set(firestore.collection(RETIRED_COPIES).doc(`${assetId}-${sessionId}`), {
    assetId,
    urls,
    expiresAt: now + PUBLIC_RETENTION_MS,
  });
}

const assetRows = (firestore, assetId) => firestore.collection(RETIRED_COPIES).where("assetId", "==", assetId);
const urlsOf = (rows) => rows.flatMap((row) => row.data().urls);

/** `docs` are all rows of the video. `held` addresses are still inside their 14 days. `releasing` rows wait for their deletion. */
async function retiredCopies({ firestore, transaction, assetId, now }) {
  const { docs } = await transaction.get(assetRows(firestore, assetId));
  return {
    docs,
    held: new Set(urlsOf(docs.filter((row) => row.data().expiresAt > now))),
    releasing: docs.filter((row) => row.data().expiresAt === null),
  };
}

/** The addresses that need a proof before their deletion. */
async function releasingUrls({ firestore, assetId }) {
  return urlsOf((await assetRows(firestore, assetId).where("expiresAt", "==", null).get()).docs);
}

module.exports = {
  RETIRED_COPIES,
  PUBLIC_RETENTION_MS,
  RECHECK_MS,
  retirePublicCopy,
  retiredCopies,
  releasingUrls,
};

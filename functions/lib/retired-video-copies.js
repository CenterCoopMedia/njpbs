"use strict";

/**
 * Public copies that a new file, a new viewing copy or a restore took out of use.
 *
 * Each swap leaves one row with the exact public addresses it replaced. While the video
 * is still public, those addresses keep working for 14 days, because a page that a reader
 * has open can still play them. The withdrawal owner in public-video-withdrawal.js then
 * deletes them, after its own check that no page or Post uses them.
 *
 * The rows hold public addresses only. The original file, its viewing copies and its
 * transcripts are private, and nothing here deletes them.
 */
const RETIRED_COPIES = "mediaRetiredVideoCopies";
const PUBLIC_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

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

/** The addresses of one video that are still inside their 14 days. */
async function heldPublicUrls({ firestore, transaction, assetId, now }) {
  const rows = await transaction.get(firestore.collection(RETIRED_COPIES).where("assetId", "==", assetId));
  return new Set(rows.docs.flatMap((row) => (row.data().expiresAt > now ? row.data().urls : [])));
}

module.exports = { RETIRED_COPIES, PUBLIC_RETENTION_MS, retirePublicCopy, heldPublicUrls };

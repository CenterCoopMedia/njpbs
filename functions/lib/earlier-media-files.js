"use strict";

const { publicMediaUrl } = require("./media-contract");
const { ownerRef } = require("./media-hash-owner");

// Far more than staff replace one image within the 30 days that an earlier file is kept.
const MAX_EARLIER_FILES = 50;

/**
 * The earlier files of a replaced image that are still stored, newest first. The purge queue knows
 * which files are left and how long each stays. A file in use again, or deleted, is not listed.
 */
async function readEarlierMediaFiles({ firestore, transaction, assetId, stored }) {
  const { url, storageKey } = stored;
  if (stored.kind !== "image" || !storageKey || !url?.endsWith(`/${storageKey}`)) return [];
  const origin = url.slice(0, -storageKey.length);
  const prefix = `version:${assetId}:`;
  const queued = await transaction.get(
    firestore
      .collection("mediaPurgeQueue")
      .where("assetId", "==", assetId)
      .where("state", "==", "pending")
      .limit(MAX_EARLIER_FILES),
  );
  const files = queued.docs.flatMap((document) => {
    const entry = document.data();
    const hash = document.id.startsWith(prefix) ? document.id.slice(prefix.length) : null;
    if (!hash || hash === stored.contentHash) return [];
    // The file itself is named by its hash. Its thumbnails have their own folder.
    const key = entry.objects.find((object) => object.store === "public" && object.key.includes(`/${hash}.`))?.key;
    return key ? [{ hash, key, replacedAt: entry.queuedAt, keptUntil: entry.eligibleAt }] : [];
  });
  if (files.length === 0) return [];
  const receipts = await transaction.getAll(...files.map(({ hash }) => ownerRef(firestore, hash, assetId)));
  return files
    .map(({ key, replacedAt, keptUntil }, index) => {
      const receipt = receipts[index].data();
      const known = receipt?.assetId === assetId && receipt.finalKey === key;
      return {
        name: (known && receipt.recordSeed?.originalName) || null,
        sizeBytes: (known && receipt.sizeBytes) || null,
        url: publicMediaUrl(origin, key),
        replacedAt,
        keptUntil,
      };
    })
    .sort((a, b) => b.replacedAt.localeCompare(a.replacedAt));
}

module.exports = { readEarlierMediaFiles };

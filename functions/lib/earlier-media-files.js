"use strict";

const { publicMediaUrl } = require("./media-contract");
const { ownerRef } = require("./media-hash-owner");

/**
 * The earlier files of a replaced image that are still stored, each with its owner receipt. The purge
 * queue knows which files are left and how long each stays. A file in use again, or deleted, is not
 * listed. Each one takes a replacement by hand and stays 30 days, so the list is short and is read whole.
 */
async function storedEarlierFiles({ firestore, transaction, assetId, stored }) {
  const { url, storageKey } = stored;
  if (stored.kind !== "image" || !storageKey || !url?.endsWith(`/${storageKey}`)) return [];
  const origin = url.slice(0, -storageKey.length);
  const prefix = `version:${assetId}:`;
  const queued = await transaction.get(
    firestore.collection("mediaPurgeQueue").where("assetId", "==", assetId).where("state", "==", "pending"),
  );
  const files = queued.docs.flatMap((document) => {
    const entry = document.data();
    const hash = document.id.startsWith(prefix) ? document.id.slice(prefix.length) : null;
    if (!hash || hash === stored.contentHash) return [];
    // The file itself is named by its hash. Its thumbnails have their own folder.
    const key = entry.objects.find((object) => object.store === "public" && object.key.includes(`/${hash}.`))?.key;
    return key
      ? [{ hash, key, url: publicMediaUrl(origin, key), replacedAt: entry.queuedAt, keptUntil: entry.eligibleAt }]
      : [];
  });
  if (files.length === 0) return [];
  const receipts = await transaction.getAll(...files.map(({ hash }) => ownerRef(firestore, hash, assetId)));
  return files.map((file, index) => {
    const receipt = receipts[index].data();
    return { ...file, receipt: receipt?.assetId === assetId && receipt.finalKey === file.key ? receipt : null };
  });
}

/** What staff see of each earlier file, newest first. */
async function readEarlierMediaFiles(request) {
  return (await storedEarlierFiles(request))
    .map(({ receipt, url, replacedAt, keptUntil }) => ({
      name: receipt?.recordSeed?.originalName || null,
      sizeBytes: receipt?.sizeBytes || null,
      url,
      replacedAt,
      keptUntil,
    }))
    .sort((a, b) => b.replacedAt.localeCompare(a.replacedAt));
}

/** The earlier file at this address, or null when it is no longer kept. */
async function findEarlierMediaFile({ firestore, transaction, assetId, stored, url }) {
  const files = await storedEarlierFiles({ firestore, transaction, assetId, stored });
  return files.find((file) => file.url === url) ?? null;
}

module.exports = { findEarlierMediaFile, readEarlierMediaFiles };

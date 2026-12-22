"use strict";

const { AUDIT_COLLECTIONS } = require("./audit");
const { dateString } = require("./media-library");
const { publicMediaUrl } = require("./media-contract");
const { ownerRef } = require("./media-hash-owner");
const { requesterName } = require("./video-processing-status");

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
    const data = receipts[index].data();
    const receipt = data?.assetId === assetId && data.finalKey === file.key ? data : null;
    return { ...file, receipt, name: receipt?.recordSeed?.originalName || null };
  });
}

/**
 * Every file an image has shown, newest first, with the time each was in use and who put it there. The
 * audit log records each change with both files. Only a file that is still stored has an address, and
 * a file that was in use twice has it on its last use.
 */
async function readImageFileHistory({ firestore, transaction, assetId, stored }) {
  const [files, logs] = await Promise.all([
    storedEarlierFiles({ firestore, transaction, assetId, stored }),
    transaction.get(
      firestore
        .collection(AUDIT_COLLECTIONS.adminLogs)
        .where("target", "==", `media_assets/${assetId}`)
        .where("action", "==", "media.binary.replace"),
    ),
  ]);
  const changes = logs.docs.map((document) => document.data()).sort((a, b) => b.at.localeCompare(a.at));
  const people = [...new Set([stored.createdBy, ...changes.map(({ actorUid }) => actorUid)])].filter(
    (uid) => typeof uid === "string" && uid && !uid.includes("/") && !uid.startsWith("system:"),
  );
  const users = people.length
    ? await transaction.getAll(...people.map((uid) => firestore.collection("users").doc(uid)))
    : [];
  const names = new Map(users.map((user) => [user.id, requesterName(user.data()?.displayName)]));
  const waiting = new Map(files.map((file) => [file.hash, file]));
  return [stored, ...changes.map(({ before }) => before)].map((binary, index, all) => {
    const start = changes[index];
    const file = index > 0 ? waiting.get(binary.contentHash) : undefined;
    if (file) waiting.delete(file.hash);
    return {
      // Staff can rename a file after its upload. Putting it back restores the name on its own record.
      name: file?.name || binary.originalName || null,
      sizeBytes: binary.sizeBytes || null,
      from: start?.at ?? dateString(stored.createdAt),
      to: index > 0 ? changes[index - 1].at : null,
      by: names.get(start ? start.actorUid : stored.createdBy) ?? null,
      restored: all.slice(index + 1).some(({ contentHash }) => contentHash === binary.contentHash),
      usedAgain: all.slice(0, index).some(({ contentHash }) => contentHash === binary.contentHash),
      url: index === 0 ? stored.url : (file?.url ?? null),
      keptUntil: file?.keptUntil ?? null,
      // Putting a file back needs the name on its own record.
      reusable: Boolean(file?.name),
    };
  });
}

/** The earlier file at this address, or null when it is no longer kept. */
async function findEarlierMediaFile({ firestore, transaction, assetId, stored, url }) {
  const files = await storedEarlierFiles({ firestore, transaction, assetId, stored });
  return files.find((file) => file.url === url) ?? null;
}

module.exports = { findEarlierMediaFile, readImageFileHistory };

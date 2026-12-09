"use strict";

const { hasGlobalCapability } = require("./rbac");
const { thumbnailObjectKey, thumbnailWidths } = require("./media-contract");

const MEDIA_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MEDIA_PURGE_CONTROL_PATH = "system/mediaPurge";

function isImmediatePurgeDelegate({ uid, principal }, control) {
  return (
    hasGlobalCapability(principal, "users.manage") &&
    typeof uid === "string" &&
    uid.length > 0 &&
    Array.isArray(control?.immediateDeleteDelegates) &&
    control.immediateDeleteDelegates.includes(uid)
  );
}

function purgeAfterFor(timestamp) {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) throw new Error("A valid bin timestamp is required");
  return new Date(time + MEDIA_RETENTION_MS).toISOString();
}

function mediaPurgeRef(firestore, assetId) {
  return firestore.collection("mediaPurgeQueue").doc(`asset:${assetId}`);
}

function derivedThumbnailKeys(assetId, stored) {
  try {
    return thumbnailWidths(stored.width).map((width) =>
      thumbnailObjectKey({
        category: stored.category,
        assetId,
        contentHash: stored.contentHash,
        width,
      }),
    );
  } catch {
    // A record without a usable width, category or hash has no derivable keys;
    // its attached thumbnails above still enter the purge.
    return [];
  }
}

function createImagePurgeEntry(assetId, stored, queuedAt, eligibleAt = purgeAfterFor(queuedAt)) {
  if (stored.kind !== "image") throw new Error("Only images can enter the media bin");
  if (typeof stored.storageKey !== "string" || !stored.storageKey) {
    throw new Error("The image has no stored object key");
  }
  const publicKeys = new Set([stored.storageKey]);
  for (const thumbnail of stored.thumbnails ?? []) {
    if (typeof thumbnail.storageKey !== "string" || !thumbnail.storageKey) {
      throw new Error("An image thumbnail has no stored object key");
    }
    publicKeys.add(thumbnail.storageKey);
  }
  // Thumbnail keys derive from the asset, so a width that was written but never
  // attached (a render that failed at a later width) is purged with the rest.
  for (const key of derivedThumbnailKeys(assetId, stored)) publicKeys.add(key);
  const masterKey = stored.master?.key ?? null;
  if (masterKey !== null && (typeof masterKey !== "string" || !masterKey)) {
    throw new Error("The image master has no stored object key");
  }
  return {
    kind: "image",
    assetId,
    reason: "deleted",
    queuedAt,
    eligibleAt,
    objects: [
      ...[...publicKeys].map((key) => ({ store: "public", key })),
      ...(masterKey ? [{ store: "masters", key: masterKey }] : []),
    ],
    masterKey,
    state: "pending",
    attempts: 0,
    lastError: null,
    leaseExpiresAt: null,
    runId: null,
    purgedAt: null,
  };
}

module.exports = {
  MEDIA_RETENTION_MS,
  MEDIA_PURGE_CONTROL_PATH,
  isImmediatePurgeDelegate,
  purgeAfterFor,
  mediaPurgeRef,
  createImagePurgeEntry,
  derivedThumbnailKeys,
};

"use strict";

const { hasCapability } = require("./rbac");
const { canonicalMediaAssetRef, parseMediaAssetRef } = require("./media-asset-ref");
const { mediaAssetSummary } = require("./media-library");
const {
  MediaSourceAccessError,
  authorizeMediaSource,
  hasActiveArchiveCategory,
  objectKeyWithinSource,
} = require("./media-sources");
const { parseSourceMediaAsset, sourceMediaAssetSummary } = require("./source-media-contract");
const { enrichSourceMediaUploaders } = require("./source-media-uploader");
const { isAudioReadAdmitted, mayUseMedia } = require("./media-access");

const { originalStatusRef } = require("./source-original-status");
const { originalAvailability } = require("./source-original-state");

const MEDIA_ASSET_UNAVAILABLE_MESSAGE = "Media asset is unavailable";
// The caller verifies the approved active actor once before resolving its sources.
const alreadyApprovedAccount = async () => true;

function defaultRegistry() {
  return require("../source-media").runtimeRegistry();
}

class MediaAssetUnavailableError extends Error {
  constructor(message = MEDIA_ASSET_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "MediaAssetUnavailableError";
    this.status = 404;
  }
}

function isMediaSourceDenial(error) {
  return (
    (error instanceof MediaSourceAccessError || error?.name === "MediaSourceAccessError") &&
    Number.isInteger(error?.status) &&
    error.status >= 400 &&
    error.status < 500
  );
}

async function readSnapshots(firestore, references) {
  if (references.length === 0) return [];
  if (typeof firestore.getAll === "function") {
    return firestore.getAll(...references);
  }
  return Promise.all(references.map((reference) => reference.get()));
}

async function sourceAccessById({ firestore, actor, refs, registry, authorizeFn }) {
  const sourceIds = [...new Set(refs.filter((ref) => ref.backend === "s3").map((ref) => ref.sourceId))];
  const entries = await Promise.all(
    sourceIds.map(async (sourceId) => {
      const source = registry.get(sourceId);
      try {
        await authorizeFn({
          firestore,
          actor,
          source,
          operation: "browse",
          isApprovedActiveAccountFn: alreadyApprovedAccount,
        });
        return [sourceId, source];
      } catch (error) {
        if (isMediaSourceDenial(error)) return [sourceId, null];
        throw error;
      }
    }),
  );
  return new Map(entries);
}

/** Names of deleted videos the actor may restore, keyed by canonical ref. Restore needs delete access to the source. */
async function binnedVideoNames({ firestore, actor, snapshotsByRef, readableRefs, accessBySource, authorizeFn }) {
  const candidates = readableRefs.flatMap((ref) => {
    if (ref.backend !== "s3") return [];
    const snapshot = snapshotsByRef.get(canonicalMediaAssetRef(ref));
    const stored = snapshot?.exists ? snapshot.data() : null;
    const source = accessBySource.get(ref.sourceId);
    if (stored?.lifecycle !== "deleted" || !source || stored.sourceId !== source.id) return [];
    if (!objectKeyWithinSource(source, stored.objectKey)) return [];
    const asset = parseSourceMediaAsset(snapshot.id, { ...stored, lifecycle: "active" });
    return asset ? [{ ref, source, name: asset.name }] : [];
  });
  const sources = [...new Map(candidates.map(({ source }) => [source.id, source])).values()];
  const deletable = new Set();
  await Promise.all(
    sources.map(async (source) => {
      try {
        await authorizeFn({
          firestore,
          actor,
          source,
          operation: "delete",
          isApprovedActiveAccountFn: alreadyApprovedAccount,
        });
        deletable.add(source.id);
      } catch (error) {
        if (!isMediaSourceDenial(error)) throw error;
      }
    }),
  );
  return new Map(
    candidates
      .filter(({ source }) => deletable.has(source.id))
      .map(({ ref, name }) => [canonicalMediaAssetRef(ref), name]),
  );
}

async function resolveMediaAssets({
  firestore,
  actor,
  refs,
  registryFn = defaultRegistry,
  authorizeFn = authorizeMediaSource,
}) {
  const parsedRefs = refs.map(parseMediaAssetRef);
  const registry = parsedRefs.some((ref) => ref.backend === "s3") ? registryFn() : new Map();
  const accessBySource = await sourceAccessById({
    firestore,
    actor,
    refs: parsedRefs,
    registry,
    authorizeFn,
  });
  const readableRefs = parsedRefs.filter((ref) => ref.backend === "r2" || accessBySource.get(ref.sourceId));
  const references = readableRefs.map((ref) =>
    ref.backend === "r2"
      ? firestore.collection("media_assets").doc(ref.id)
      : firestore.collection("mediaSourceAssets").doc(ref.id),
  );
  const originalRefs = readableRefs.filter((ref) => ref.backend === "s3");
  const snapshots = await readSnapshots(firestore, [
    ...references,
    ...originalRefs.map((ref) => originalStatusRef(firestore, ref.id)),
  ]);
  const originalStatuses = new Map(
    originalRefs.map((ref, index) => [ref.id, snapshots[references.length + index]?.data()]),
  );
  const snapshotsByRef = new Map(readableRefs.map((ref, index) => [canonicalMediaAssetRef(ref), snapshots[index]]));
  const canViewUsers = hasCapability(actor.principal, "users.view");
  const audioReadAdmitted = isAudioReadAdmitted(actor);
  const binnedVideos = await binnedVideoNames({
    firestore,
    actor,
    snapshotsByRef,
    readableRefs,
    accessBySource,
    authorizeFn,
  });
  const canManageImages = hasCapability(actor.principal, "media.manage");
  const resolved = parsedRefs.map((ref) => {
    const snapshot = snapshotsByRef.get(canonicalMediaAssetRef(ref));
    if (!snapshot?.exists) return { ref, available: false };
    if (ref.backend === "r2") {
      const summary = mediaAssetSummary(snapshot.id, snapshot.data());
      if (summary && mayUseMedia(actor.principal, summary.category, summary.kind, audioReadAdmitted))
        return { ref, available: true, summary };
      const stored = snapshot.data();
      // Only a user who may restore it learns that a missing item waits in the recycle bin.
      return canManageImages && stored?.lifecycle === "tombstoned" && typeof stored.name === "string" && stored.name
        ? { ref, available: false, binned: { name: stored.name } }
        : { ref, available: false };
    }
    const source = accessBySource.get(ref.sourceId);
    const binnedName = binnedVideos.get(canonicalMediaAssetRef(ref));
    if (binnedName) return { ref, available: false, binned: { name: binnedName } };
    const asset = parseSourceMediaAsset(snapshot.id, snapshot.data());
    if (!source || !asset || asset.sourceId !== source.id || !objectKeyWithinSource(source, asset.objectKey))
      return { ref, available: false };
    const original = originalAvailability(originalStatuses.get(asset.id), asset);
    return { ref, available: true, summary: { ...sourceMediaAssetSummary(asset), ...(original ? { original } : {}) } };
  });
  const availableSourceAssets = resolved.flatMap((record) =>
    record.available && record.ref.backend === "s3" ? [record.summary] : [],
  );
  const presentedSourceAssets = await enrichSourceMediaUploaders(firestore, availableSourceAssets, canViewUsers);
  let sourceIndex = 0;
  return resolved.map((record) => {
    if (!record.available || record.ref.backend !== "s3") return record;
    return { ...record, summary: presentedSourceAssets[sourceIndex++] };
  });
}

async function assertMediaAssetAvailable({
  firestore,
  actor,
  ref,
  transaction = null,
  registryFn = defaultRegistry,
  authorizeFn = authorizeMediaSource,
}) {
  const parsedRef = parseMediaAssetRef(ref);
  if (parsedRef.backend === "r2") {
    const reference = firestore.collection("media_assets").doc(parsedRef.id);
    const snapshot = await (transaction ? transaction.get(reference) : reference.get());
    const summary = snapshot.exists ? mediaAssetSummary(snapshot.id, snapshot.data()) : null;
    if (!summary || !mayUseMedia(actor.principal, summary.category, summary.kind, isAudioReadAdmitted(actor))) {
      throw new MediaAssetUnavailableError();
    }
    return;
  }
  const source = registryFn().get(parsedRef.sourceId);
  try {
    await authorizeFn({
      firestore,
      actor,
      source,
      operation: "browse",
      isApprovedActiveAccountFn: alreadyApprovedAccount,
      ...(transaction ? { archiveCategoryActiveFn: () => hasActiveArchiveCategory(firestore, transaction) } : {}),
    });
  } catch (error) {
    if (isMediaSourceDenial(error)) throw new MediaAssetUnavailableError();
    throw error;
  }
  const reference = firestore.collection("mediaSourceAssets").doc(parsedRef.id);
  const snapshot = await (transaction ? transaction.get(reference) : reference.get());
  const asset = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
  if (!source || !asset || asset.sourceId !== source.id || !objectKeyWithinSource(source, asset.objectKey)) {
    throw new MediaAssetUnavailableError();
  }
}

/** What a list row shows about an item. Only images have a stored thumbnail to show. */
function mediaItemFacts(ref, summary) {
  const smallest = [...(summary.thumbnails ?? [])].sort((a, b) => a.width - b.width)[0];
  return {
    itemName: summary.name,
    itemKind: ref.backend === "s3" ? "video" : summary.kind,
    itemThumbnail: smallest?.url ?? null,
  };
}

module.exports = {
  MEDIA_ASSET_UNAVAILABLE_MESSAGE,
  MediaAssetUnavailableError,
  assertMediaAssetAvailable,
  isMediaSourceDenial,
  mediaItemFacts,
  resolveMediaAssets,
};

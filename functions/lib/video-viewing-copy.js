"use strict";

/**
 * Makes a new viewing copy from the original file a video already has.
 *
 * It uses the file replacement flow with the "viewing_copy" scope: the new copy is
 * converted beside the current one, promoted by the same scheduler, and the old copy
 * stays restorable for the same 14 days. The scope changes three things. The job
 * document is named by its attempt, promotion changes only the rendition, and a retired
 * version names only that attempt.
 */
const { randomUUID } = require("node:crypto");
const {
  parseSourceMediaAsset,
  sourceMediaAssetDetail,
  SourceMediaValidationError,
} = require("./source-media-contract");
const { PREVIEW_JOBS, VIEWING_COPY, pendingPreview, previewJobKey, renditionState } = require("./video-preview-job");
const {
  pendingRecord,
  replacementBusy,
  replacementRef,
  replacementSummary,
  requireNoPendingReplacement,
  requirePublicationPermission,
  requireReplacePermission,
} = require("./source-video-replacement");

function refuse(message, status = 409) {
  throw new SourceMediaValidationError(message, status);
}

async function requestViewingCopy({ firestore, actor, source, assetId, expectedVersion, now = Date.now() }) {
  requireReplacePermission(actor, source);
  const {
    advancePreviewAdmissionLocks,
    assertPreviewCapacity,
    readPreviewAdmission,
  } = require("../source-media-uploads");
  const sessionId = randomUUID();
  return firestore.runTransaction(async (tx) => {
    const ref = replacementRef(firestore, assetId);
    const assetRef = firestore.collection("mediaSourceAssets").doc(assetId);
    const [assetRow, row, publicRow] = await tx.getAll(assetRef, ref, firestore.doc(`cmsPublicVideos/${assetId}`));
    const asset = assetRow.exists ? parseSourceMediaAsset(assetRow.id, assetRow.data()) : null;
    if (!asset || asset.sourceId !== source.id) refuse("This video is no longer in the library.", 404);
    const existing = row.data();
    // A repeated or concurrent request joins the conversion that is already running.
    if (existing?.scope === VIEWING_COPY && !existing.rollbackPreviousId && replacementBusy(existing, now))
      return sourceMediaAssetDetail(asset);
    if (asset.version !== expectedVersion) refuse("This video changed. Reload it, then try again.");
    requireNoPendingReplacement(existing, now);
    if (asset.rendition?.state !== "ready") refuse("This video has no ready viewing copy to replace");
    await requirePublicationPermission({
      firestore,
      transaction: tx,
      actor,
      assetId,
      publicRecord: publicRow.data(),
    });
    const admission = await readPreviewAdmission(tx, firestore, actor.uid);
    assertPreviewCapacity(admission.actorPreviews, admission.globalPreviews);

    const job = {
      ...pendingPreview(asset, now),
      actorUid: actor.uid,
      replacementSessionId: sessionId,
      scope: VIEWING_COPY,
    };
    const pending = pendingRecord({ asset, existing, actor, sessionId, requestedAt: new Date(now).toISOString() });
    const record = {
      ...pending,
      scope: VIEWING_COPY,
      state: "processing",
      candidate: { ...pending.base, rendition: renditionState(job, "processing") },
      jobId: previewJobKey(job),
    };
    const replacement = replacementSummary(record);
    advancePreviewAdmissionLocks(tx, admission.locks, admission.lockSnapshots);
    tx.create(firestore.collection(PREVIEW_JOBS).doc(record.jobId), job);
    tx.set(ref, record);
    tx.update(assetRef, { replacement });
    // The audit log gets one entry, when the new copy goes into use and both versions are known.
    tx.create(ref.collection("history").doc(sessionId), {
      scope: VIEWING_COPY,
      action: "replace.request",
      at: record.requestedAt,
      by: record.actor.name,
      originalName: asset.originalName ?? null,
    });
    return sourceMediaAssetDetail(parseSourceMediaAsset(assetId, { ...assetRow.data(), replacement }));
  });
}

module.exports = { requestViewingCopy };

"use strict";

/**
 * Makes a new viewing copy from the original file a video already has.
 *
 * It uses the file replacement flow with the "viewing_copy" scope: the new copy is
 * converted beside the current one, promoted by the same scheduler, and the old copy
 * stays restorable for the same 14 days. The scope changes three things. The job
 * document is named by its attempt, promotion changes only the rendition, and a retired
 * version names only that attempt.
 *
 * A video without a ready copy has nothing to replace, so it gets its first copy in the
 * same way as after its upload.
 */
const { randomUUID } = require("node:crypto");
const {
  parseSourceMediaAsset,
  sourceMediaAssetDetail,
  SourceMediaValidationError,
} = require("./source-media-contract");
const { AUDIT_COLLECTIONS, adminLogEntry } = require("./audit");
const { enqueueVideoSearchShard } = require("./video-search-outbox");
const {
  PREVIEW_JOBS,
  VIEWING_COPY,
  pendingPreview,
  previewIdentity,
  previewJobKey,
  renditionState,
} = require("./video-preview-job");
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

/**
 * The first copy of the current original. A job that stopped without an answer keeps its
 * attempt, so a conversion that finished in the meantime is found and not paid for again.
 */
function firstCopyJob(asset, previous, actor, now) {
  if (previous?.phase !== "needs_reconciliation") return { ...pendingPreview(asset, now), actorUid: actor.uid };
  return {
    ...previous,
    actorUid: actor.uid,
    active: true,
    phase: previous.executionArn ? "running" : "pending",
    failures: 0,
    leaseUntil: 0,
    updatedAt: new Date(now).toISOString(),
  };
}

async function requestViewingCopy({ firestore, actor, source, assetId, expectedVersion, firstCopy, now = Date.now() }) {
  requireReplacePermission(actor, source);
  const {
    advancePreviewAdmissionLocks,
    assertPreviewCapacity,
    readPreviewAdmission,
  } = require("../source-media-uploads");
  const sessionId = randomUUID();
  return firestore.runTransaction(async (tx) => {
    // The last read of the transaction, because it writes too.
    const admit = async () => {
      const admission = await readPreviewAdmission(tx, firestore, actor.uid);
      assertPreviewCapacity(admission.actorPreviews, admission.globalPreviews);
      advancePreviewAdmissionLocks(tx, admission.locks, admission.lockSnapshots);
    };
    const ref = replacementRef(firestore, assetId);
    const assetRef = firestore.collection("mediaSourceAssets").doc(assetId);
    const [assetRow, row, publicRow] = await tx.getAll(assetRef, ref, firestore.doc(`cmsPublicVideos/${assetId}`));
    const asset = assetRow.exists ? parseSourceMediaAsset(assetRow.id, assetRow.data()) : null;
    if (!asset || asset.sourceId !== source.id) refuse("This video is no longer in the library.", 404);
    const ready = asset.rendition?.state === "ready";
    const firstJobRef = firestore.collection(PREVIEW_JOBS).doc(previewIdentity(asset));
    const firstJob = ready ? null : (await tx.get(firstJobRef)).data();
    const existing = row.data();
    // A repeated or concurrent request joins the conversion that is already running.
    if (
      firstJob?.active ||
      (existing?.scope === VIEWING_COPY && !existing.rollbackPreviousId && replacementBusy(existing, now))
    )
      return sourceMediaAssetDetail(asset);
    if (asset.version !== expectedVersion) refuse("This video changed. Reload it, then try again.");
    // A first-copy request can be repeated after the job finishes and before its answer reaches Boardwalk.
    if (firstCopy && ready) return sourceMediaAssetDetail(asset);
    requireNoPendingReplacement(existing, now);
    if (!ready) {
      await admit();
      const job = firstCopyJob(asset, firstJob, actor, now);
      const rendition = renditionState(job, "processing");
      tx.set(firstJobRef, job);
      tx.update(assetRef, { rendition });
      enqueueVideoSearchShard(tx, firestore, assetId, asset.sourceId);
      tx.create(
        firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
        adminLogEntry({
          actorUid: actor.uid,
          actorEmail: actor.email ?? null,
          action: "media.video.viewing_copy.request",
          target: assetRef.path,
          before: { state: asset.rendition?.state ?? "not_prepared" },
          after: { attemptId: job.attemptId },
        }),
      );
      return sourceMediaAssetDetail(parseSourceMediaAsset(assetId, { ...assetRow.data(), rendition }));
    }
    await requirePublicationPermission({
      firestore,
      transaction: tx,
      actor,
      assetId,
      publicRecord: publicRow.data(),
    });
    await admit();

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

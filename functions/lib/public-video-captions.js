"use strict";

/**
 * Approved captions of a public library video.
 *
 * Staff approve the captions of a private transcript. Readers get them as a WebVTT file beside the public
 * MP4, and `cmsPublicVideos/{assetId}.media.captions` names one file for each language.
 *
 * An approval, a publication and a replacement leave a mark in `cmsPublicVideoCaptions/{assetId}`.
 * The committed mark wakes the caption worker. It copies the file, records it, and
 * refreshes the published Posts and Pages with the video. So one owner writes caption files, and an
 * approval or a publication never waits for storage.
 *
 * - The last approved file stays public until a new approval, also while staff correct the transcript.
 * - Captions belong to one original file. Another original starts without them.
 * - Each approval gets its own address, so an address that a withdrawal deletes is never used again.
 */

const { createHash, randomUUID } = require("node:crypto");
const { PutObjectCommand } = require("@aws-sdk/client-s3");
const { CAPTION_LANGUAGES, isPublicVideoData, publicVideoUrls } = require("./video-block");
const {
  IMMUTABLE_CACHE,
  PUBLIC_VIDEO_COLLECTION,
  PublicVideoCopyBusyError,
  PublicVideoError,
  acquirePublicVideoCopy,
  publicUrl,
  samePublicVideoSource,
} = require("./public-video");
const { REQUEST_COLLECTION, releaseWithdrawalOwnership, withdrawalRequest } = require("./public-video-withdrawal");
const { migrateVideoReferences } = require("./source-video-replacement-publication");
const { pendingPublicRevision, publicCopies } = require("./public-video-references");
const { parseSourceMediaAsset } = require("./source-media-contract");
const { sameOriginal } = require("./video-preview-job");
const { approvedCaptionFile } = require("./video-transcript-contract");

const CAPTION_MARKS = "cmsPublicVideoCaptions";
const TRANSCRIPT_JOBS = "mediaSourceTranscriptJobs";

/** Asks the worker to compare the public captions with the approvals. Call it in the transaction of the change. */
function markCaptions({ firestore, transaction, assetId }) {
  transaction.set(
    firestore.collection(CAPTION_MARKS).doc(assetId),
    { revision: randomUUID(), compare: true },
    { merge: true },
  );
}

function wakeCaptionMark(transaction, snapshot) {
  const mark = snapshot?.data();
  if (mark?.compare || mark?.refresh) transaction.update(snapshot.ref, { revision: randomUUID() });
}

/** A publication settlement can unblock caption work whose original delivery expired. */
async function wakeCaptionsAfterPublication(firestore, event) {
  const before = event.data?.before?.data();
  const after = event.data?.after?.data();
  if (!pendingPublicRevision(before) || pendingPublicRevision(after)) return;
  const assets = new Set(publicCopies(after).map(({ assetId }) => assetId));
  if (!assets.size) return;
  const refs = [...assets].map((assetId) => firestore.collection(CAPTION_MARKS).doc(assetId));
  await firestore.runTransaction(async (transaction) => {
    const marks = await transaction.getAll(...refs);
    for (const mark of marks) wakeCaptionMark(transaction, mark);
  });
}

/**
 * The newest approval of each language, for the original file that the video has now.
 * `asset` comes from parseSourceMediaAsset, which returns only active videos and leaves out that state.
 */
async function currentApprovals(firestore, asset) {
  const { docs } = await firestore.collection(TRANSCRIPT_JOBS).where("assetId", "==", asset.id).get();
  const approvals = new Map();
  for (const row of docs) {
    const job = { ...row.data(), id: row.id };
    const { contentHash, approvedAt } = job.captionApproval ?? {};
    if (typeof contentHash !== "string" || !Object.hasOwn(CAPTION_LANGUAGES, job.languageCode)) continue;
    if (job.phase !== "ready" || !sameOriginal({ ...asset, lifecycle: "active" }, job)) continue;
    if ((approvals.get(job.languageCode)?.approvedAt ?? "") < approvedAt)
      approvals.set(job.languageCode, { transcriptId: job.id, contentHash, approvedAt, job });
  }
  return approvals;
}

/** The captions of the present public copy that stay valid for `asset`, or none when its original differs. */
function keptCaptions(record, asset) {
  const captions = record?.revoked === true ? undefined : record?.media?.captions;
  if (
    !captions ||
    record.captionSources?.originalKey !== asset.objectKey ||
    record.captionSources?.originalVersionId !== asset.objectVersionId
  )
    return {};
  return { captions, captionSources: record.captionSources };
}

/** The languages whose approval is newer than the public file. */
function newApprovals(record, asset, approvals) {
  const languages = keptCaptions(record, asset).captionSources?.languages ?? {};
  return [...approvals].filter(([language, { approvedAt }]) => (languages[language]?.approvedAt ?? "") < approvedAt);
}

function captionKey(assetId, { transcriptId, contentHash, approvedAt }, generation) {
  const name = createHash("sha256")
    .update(JSON.stringify([transcriptId, contentHash, approvedAt, generation]))
    .digest("hex");
  return `cms-media/video/${assetId}/${name}.vtt`;
}

async function copyCaptions({ firestore, asset, revision, readTranscript, r2, publicOrigin, now }) {
  const approvals = await currentApprovals(firestore, asset);
  const markRef = firestore.collection(CAPTION_MARKS).doc(asset.id);
  const copyRef = firestore.collection(PUBLIC_VIDEO_COLLECTION).doc(asset.id);
  const requestRef = firestore.collection(REQUEST_COLLECTION).doc(asset.id);
  const present = (await copyRef.get()).data();
  if (!newApprovals(present, asset, approvals).length) {
    await firestore.runTransaction(async (tx) => {
      if ((await tx.get(markRef)).data()?.revision === revision) tx.update(markRef, { compare: false });
    });
    return;
  }
  const copy = await acquirePublicVideoCopy({ firestore, assetId: asset.id, asset, now });
  try {
    const { previous } = copy;
    if (!previous?.media || previous.revoked) throw new PublicVideoError("This video is no longer public.");
    const kept = keptCaptions(previous, asset);
    const languages = { ...kept.captionSources?.languages };
    const files = [];
    for (const [language, approval] of newApprovals(previous, asset, approvals)) {
      const { job, ...source } = approval;
      const key = captionKey(asset.id, source, copy.publicGeneration);
      // This refuses a text that differs from the approved one.
      files.push({ key, language, body: approvedCaptionFile(job, await readTranscript(job), "vtt-approved") });
      languages[language] = source;
    }
    const added = files.map(({ key, language }) => ({ url: publicUrl(publicOrigin, key), language }));
    const captions = Object.keys(CAPTION_LANGUAGES).flatMap(
      (language) => [...added, ...(kept.captions ?? [])].find((item) => item.language === language) ?? [],
    );
    const media = { ...previous.media, captions };
    if (!isPublicVideoData(media))
      throw new PublicVideoError("The public media origin is not configured for captions.", 503);
    const urls = added.map(({ url }) => url);
    const keptUrls = new Set(publicVideoUrls(media));
    const replaced = publicVideoUrls(previous.media).filter((url) => !keptUrls.has(url));
    await firestore.runTransaction(async (tx) => {
      const [current, request] = await tx.getAll(copyRef, requestRef);
      if (current.data()?.operation?.id !== copy.operationId)
        throw new PublicVideoError("The public video copy changed while its captions were being prepared.");
      // Own the cleanup before the first public byte, as the video copy does.
      tx.set(requestRef, withdrawalRequest(request.data(), urls, now));
    });
    const { client, bucket } = r2();
    for (const { key, body } of files)
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: "text/vtt; charset=utf-8",
          CacheControl: IMMUTABLE_CACHE,
        }),
      );
    const recorded = await firestore.runTransaction(async (tx) => {
      const [currentAsset, current, request, mark] = await tx.getAll(
        firestore.collection("mediaSourceAssets").doc(asset.id),
        copyRef,
        requestRef,
        markRef,
      );
      if (current.data()?.operation?.id !== copy.operationId || !samePublicVideoSource(currentAsset.data(), asset))
        throw new PublicVideoError("The video changed while its captions were being prepared.");
      if (!releaseWithdrawalOwnership(tx, requestRef, request, urls)) return false;
      // The withdrawal deletes an earlier file when no published version has its address any more.
      if (replaced.length) {
        const others = request.data().urls.filter((url) => !urls.includes(url));
        tx.set(requestRef, withdrawalRequest({ ...request.data(), urls: others }, replaced, now));
      }
      tx.set(copyRef, {
        ...previous,
        media,
        captionSources: { originalKey: asset.objectKey, originalVersionId: asset.objectVersionId, languages },
      });
      // A newer approval changed the revision, so the worker compares again.
      tx.set(
        markRef,
        { refresh: true, ...(mark.data()?.revision === revision ? { compare: false } : {}) },
        { merge: true },
      );
      return true;
    });
    if (!recorded) throw new PublicVideoError("The cleanup of the captions changed while they were being copied.", 503);
  } catch (error) {
    await copy.release();
    throw error;
  }
}

async function processCaptionMark({
  firestore,
  assetId,
  revision,
  readTranscript,
  r2,
  publicOrigin,
  log,
  now = Date.now(),
  migrate = migrateVideoReferences,
}) {
  const markRef = firestore.collection(CAPTION_MARKS).doc(assetId);
  const read = async () => {
    const [mark, copy, asset] = await firestore.getAll(
      markRef,
      firestore.collection(PUBLIC_VIDEO_COLLECTION).doc(assetId),
      firestore.collection("mediaSourceAssets").doc(assetId),
    );
    return { mark: mark.data(), record: copy.data(), asset };
  };
  const finish = (revision) =>
    firestore.runTransaction(async (tx) => {
      if ((await tx.get(markRef)).data()?.revision === revision) tx.delete(markRef);
    });
  let state = await read();
  if (state.mark?.revision !== revision) return;
  // Replay this delivery when the in-flight copy or withdrawal releases ownership.
  if (state.record?.operation?.expiresAt > now) return "caption_public_copy_busy";
  const asset = state.asset.exists ? parseSourceMediaAsset(state.asset.id, state.asset.data()) : null;
  const gone = () => !state.record?.media || state.record.revoked === true || !asset;
  if (gone()) {
    await finish(state.mark.revision);
    return;
  }
  if (state.mark.compare) {
    await copyCaptions({ firestore, asset, revision: state.mark.revision, now, readTranscript, r2, publicOrigin });
    state = await read();
    if (state.mark?.revision !== revision || gone()) return;
  }
  if (state.mark.refresh) {
    const { media } = state.record;
    const { deferred, failedOwners } = await migrate({ firestore, assetId, media });
    if (failedOwners.length)
      log.warn("Captions wait for a publication that needs repair", {
        reason: "caption_publication_needs_repair",
        assetId,
        owners: failedOwners,
      });
    // The publish queues own work already enqueued. Retry only for a page
    // that could not accept a refresh, including one with another pending publish.
    if (deferred) return "caption_publication_deferred";
  }
  if (!state.mark.compare) await finish(state.mark.revision);
}

function createPublicCaptionHandler({
  firestore,
  readTranscript,
  r2,
  publicOrigin,
  log,
  now = undefined,
  migrate = undefined,
}) {
  return async (event) => {
    const revision = event.data?.after.data()?.revision;
    if (!revision || event.data.before.data()?.revision === revision) return;
    const { assetId } = event.params;
    let reason;
    try {
      reason = await processCaptionMark({
        firestore,
        readTranscript,
        r2,
        publicOrigin,
        assetId,
        revision,
        log,
        now,
        migrate,
      });
    } catch (error) {
      if (!(error instanceof PublicVideoCopyBusyError)) {
        // Provider errors may contain private addresses or transcript text.
        log.error("Public caption event will retry", { assetId });
        throw new Error("caption_delivery_retry");
      }
      reason = "caption_public_copy_busy";
    }
    if (!reason) return;
    log.warn("Public caption event will retry", { assetId, reason });
    throw new Error("caption_delivery_retry");
  };
}

module.exports = {
  CAPTION_MARKS,
  captionKey,
  currentApprovals,
  keptCaptions,
  markCaptions,
  newApprovals,
  processCaptionMark,
  createPublicCaptionHandler,
  wakeCaptionMark,
  wakeCaptionsAfterPublication,
};

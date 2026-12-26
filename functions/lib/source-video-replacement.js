"use strict";

const { FieldValue } = require("firebase-admin/firestore");
const { randomUUID } = require("node:crypto");
const { can } = require("./rbac");
const { AUDIT_COLLECTIONS, adminLogEntry } = require("./audit");
const {
  SourceMediaValidationError,
  parseSourceMediaAsset,
  sourceMediaAssetDetail,
  sourceMediaFileVersion,
} = require("./source-media-contract");
const { deleteVideoVersionAlert, writeVideoVersionAlert } = require("./media-alerts");
const { enqueueVideoSearchShard } = require("./video-search-outbox");
const { REQUEST_COLLECTION } = require("./public-video-withdrawal");
const { retirePublicCopy } = require("./retired-video-copies");
const { publicVideoUrls } = require("./video-block");
const { VIEWING_COPY, previewJobKey } = require("./video-preview-job");
const { viewingCopyUse } = require("./video-viewing-copy-use");
const { cancelDraft } = require("./video-transcript-local-queue");

const REPLACEMENTS = "mediaSourceReplacements";
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const BUSY_STATES = ["uploading", "processing", "review", "ready", "promoting"];
const BINARY_FIELDS = [
  "originalName",
  "mimeType",
  "sizeBytes",
  "checksumSha256",
  "preview",
  "objectKey",
  "objectVersionId",
  "rendition",
];
const replacementRef = (db, id) => db.collection(REPLACEMENTS).doc(id);
const replacementBusy = (record, now) =>
  BUSY_STATES.includes(record?.state) && (record.state !== "uploading" || !(Date.parse(record.expiresAt) <= now));
function refuse(message, status = 409) {
  throw new SourceMediaValidationError(message, status);
}
function binary(asset) {
  return Object.fromEntries(BINARY_FIELDS.map((field) => [field, asset[field] ?? null]));
}
function sameBinary(left, right) {
  return (
    left?.objectKey === right?.objectKey &&
    left?.objectVersionId === right?.objectVersionId &&
    left?.sizeBytes === right?.sizeBytes
  );
}
function requireReplacePermission(actor, source) {
  if (source.id !== "video-library" || !source.writable || !can(actor.principal, "media.video.manage", {})) {
    refuse("You do not have permission to replace video files", 403);
  }
}
// A binary replacement also republishes every live/scheduled use of this stable ID.
// Include these reads in the write transaction so admission and promotion use the
// same scoped content policy as the ordinary publication endpoint.
async function requirePublicationPermission({ firestore, transaction, actor, assetId, publicRecord }) {
  const { publicCopies, scheduledVideoAssetIds } = require("./public-video-references");
  const { contentResource } = require("./content-authorization");
  const { contentRows } = require("./source-video-replacement-publication");
  let affected = false;
  const refused = [];
  for await (const row of contentRows(firestore, transaction)) {
    const stored = row.data();
    const live = publicCopies(stored).some((copy) => copy.assetId === assetId);
    if (!live && !scheduledVideoAssetIds(stored).includes(assetId)) continue;
    affected = true;
    const resources = [stored, ...(live ? [{ ...stored, ...stored.published?.metadata }] : [])];
    if (
      resources.some(
        (content) =>
          !can(
            actor.principal,
            "content.publish",
            contentResource({
              collection: row.ref.parent.id,
              documentId: row.id,
              stored: content,
            }),
          ),
      )
    ) {
      refused.push(row.ref);
    }
  }
  if (refused.length) {
    // The scan leaves titles out to stay small, so read the one that the message names.
    const { title } = (await (transaction ? transaction.get(refused[0]) : refused[0].get())).data() ?? {};
    const named = typeof title === "string" && title.trim() ? `“${title.trim().slice(0, 200)}”` : "an untitled item";
    const more = refused.length > 1 ? ` and ${refused.length - 1} more` : "";
    refuse(
      `This video is used in ${named}${more}, which you do not have permission to publish. Ask someone who can publish all of its uses to make this change.`,
      403,
    );
  }
  if (!affected && publicRecord?.media && !publicRecord.revoked && !can(actor.principal, "content.publish", {})) {
    refuse("You do not have permission to publish this video", 403);
  }
}
// A viewing-copy scope limits promotion and rollback to one conversion
// attempt. Records without a scope replace the original file.
const scopeOf = (value) => (value?.scope === VIEWING_COPY ? { scope: VIEWING_COPY } : {});
function replacementSummary(record) {
  return {
    ...scopeOf(record),
    state: record.state,
    requestedAt: record.requestedAt,
    requestedBy: record.actor.name,
    ...(record.errorCode ? { errorCode: record.errorCode } : {}),
  };
}

function requireNoPendingReplacement(existing, now) {
  if (existing?.migrationPending && existing.migrationError) {
    refuse(
      "Published players could not all be updated. Restore the previous file, or ask an administrator to repair the published content before replacing again.",
    );
  }
  if (existing?.migrationPending || replacementBusy(existing, now)) {
    refuse("A replacement is already in progress for this video");
  }
}
/** The person who made the change. The paid transcript backup needs their sign-in time. */
function replacementActor(actor) {
  return {
    uid: actor.uid,
    email: actor.email ?? null,
    name: actor.displayName || "Staff member",
    authTime: actor.authTime ?? null,
  };
}

/** A new pending change keeps the last completed change's rollback version and transcript request. */
function pendingRecord({ asset, existing, actor, sessionId, requestedAt }) {
  return {
    assetId: asset.id,
    sourceId: asset.sourceId,
    sessionId,
    base: binary(asset),
    actor: replacementActor(actor),
    requestedAt,
    previousId: existing?.previousId ?? null,
    transcriptPending: Boolean(existing?.transcriptPending),
    transcriptError: existing?.transcriptError ?? null,
    transcriptSettings: existing?.transcriptSettings ?? null,
    promotedAt: existing?.promotedAt ?? null,
    lastAction: existing?.lastAction ?? null,
  };
}

/** Called in the upload-session transaction: one pending binary per stable asset ID. */
async function reserveReplacement({ firestore, transaction, session, actor, source, now }) {
  requireReplacePermission(actor, source);
  const ref = replacementRef(firestore, session.assetId);
  const assetRef = firestore.collection("mediaSourceAssets").doc(session.assetId);
  const [row, pending] = await transaction.getAll(assetRef, ref);
  const asset = row.exists ? parseSourceMediaAsset(row.id, row.data()) : null;
  if (!asset || asset.sourceId !== source.id) refuse("This video is no longer in the library.", 404);
  if (asset.version !== session.replacement.expectedVersion)
    refuse("This video changed. Reload it, then confirm the new file again.");
  const publicRecord = (await transaction.get(firestore.doc(`cmsPublicVideos/${asset.id}`))).data();
  await requirePublicationPermission({ firestore, transaction, actor, assetId: asset.id, publicRecord });
  const existing = pending.data();
  requireNoPendingReplacement(existing, Date.parse(now));
  const record = {
    ...pendingRecord({ asset, existing, actor, sessionId: session.id, requestedAt: now }),
    state: "uploading",
    expiresAt: session.expiresAt,
  };
  transaction.set(ref, record);
  transaction.update(assetRef, { replacement: replacementSummary(record) });
}

function alertFailure(transaction, firestore, assetId, record, errorCode) {
  writeVideoVersionAlert({ firestore, transaction, assetId, record, outcome: "failed", errorCode });
}

async function cancelReplacement({ firestore, session }) {
  if (!session.replacement) return;
  await firestore.runTransaction(async (tx) => {
    const ref = replacementRef(firestore, session.assetId);
    const current = (await tx.get(ref)).data();
    const assetRef = firestore.collection("mediaSourceAssets").doc(session.assetId);
    const asset = (await tx.get(assetRef)).data();
    if (current?.sessionId !== session.id || current.state !== "uploading") return;
    tx.update(ref, { state: "canceled" });
    if (asset) tx.update(assetRef, { replacement: FieldValue.delete() });
  });
}

async function storeReplacementCandidate({ firestore, session, candidate, actor, audit = adminLogEntry }) {
  const { pendingPreview, PREVIEW_JOBS, renditionState } = require("./video-preview-job");
  const summary = await firestore.runTransaction(async (tx) => {
    const ref = replacementRef(firestore, session.assetId);
    const assetRef = firestore.collection("mediaSourceAssets").doc(session.assetId);
    const sessionRef = firestore.collection("mediaSourceUploads").doc(session.id);
    const failedId = `failed-${session.id}`;
    const failedRef = ref.collection("versions").doc(failedId);
    const [row, assetRow, sessionRow, holdRow, failedRow] = await tx.getAll(
      ref,
      assetRef,
      sessionRef,
      firestore.collection(PREVIEW_JOBS).doc(`hold-${session.id}`),
      failedRef,
    );
    const record = row.data(),
      asset = assetRow.data(),
      current = sessionRow.data();
    // A concurrent retry may reach this transaction after the first acceptance
    // or refusal. It must not queue an accepted candidate or rewrite purge leases.
    if (current?.status === "completed") {
      const parsed = parseSourceMediaAsset(assetRow.id, asset);
      return parsed ? sourceMediaAssetDetail(parsed) : null;
    }
    if (current?.status === "canceled") return null;
    if (
      record?.sessionId !== session.id ||
      record.state !== "uploading" ||
      !asset ||
      asset.lifecycle !== "active" ||
      !sameBinary(asset, record.base) ||
      current?.status !== "completing" ||
      !holdRow.data()?.active
    ) {
      const now = Date.now();
      if (holdRow.data()?.active) tx.update(holdRow.ref, { active: false, phase: "released" });
      if (current)
        tx.update(sessionRef, {
          status: "canceled",
          version: current.version + 1,
          canceledAt: new Date(now).toISOString(),
        });
      if (!failedRow.exists) {
        tx.set(failedRef, {
          assetId: session.assetId,
          sourceId: session.sourceId,
          binary: binary(candidate),
          state: "superseded",
        });
      }
      if (record?.sessionId === session.id && record.state === "uploading") {
        tx.update(ref, { state: "failed", errorCode: "replacement_video_changed" });
        if (asset?.lifecycle === "active") {
          tx.update(assetRef, { "replacement.state": "failed", "replacement.errorCode": "replacement_video_changed" });
          alertFailure(tx, firestore, session.assetId, record, "replacement_video_changed");
        }
      }
      return null;
    }
    const job = { ...pendingPreview(candidate), actorUid: actor.uid, replacementSessionId: session.id };
    // Firestore may invoke this callback again; keep the source identity input
    // intact for the next attempt and persist only its binary fields.
    const storedCandidate = { ...binary(candidate), rendition: renditionState(job, "processing") };
    const next = { ...record, state: "processing", candidate: storedCandidate, jobId: job.id };
    tx.create(firestore.collection(PREVIEW_JOBS).doc(job.id), job);
    tx.update(holdRow.ref, { active: false, phase: "consumed" });
    tx.update(ref, next);
    tx.update(assetRef, { replacement: replacementSummary(next) });
    tx.update(sessionRef, { status: "completed", version: current.version + 1, completedAt: new Date().toISOString() });
    const event = {
      action: "replace.request",
      at: record.requestedAt,
      by: record.actor.name,
      originalName: storedCandidate.originalName,
    };
    tx.create(ref.collection("history").doc(session.id), event);
    tx.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      audit({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: "media.video.replace.request",
        target: assetRef.path,
        before: binary(asset),
        after: { sessionId: session.id, originalName: storedCandidate.originalName },
      }),
    );
    return sourceMediaAssetDetail(
      parseSourceMediaAsset(assetRow.id, { ...asset, replacement: replacementSummary(next) }),
    );
  });
  // Throw only after the cleanup/terminal state commits. Throwing inside the
  // transaction would roll those writes back and leak the preview quota hold.
  if (!summary) refuse("Replacement upload is no longer active. Reload the video to start again.", 410);
  return summary;
}

/** Processing reads the isolated candidate; every existing reader still sees the old asset. */
async function previewReplacementTarget(tx, db, job, rendition, changes) {
  const assetRef = db.collection("mediaSourceAssets").doc(job.assetId);
  const [row, current] = await tx.getAll(replacementRef(db, job.assetId), assetRef);
  const record = row.data(),
    asset = current.data();
  if (record?.sessionId !== job.replacementSessionId || record.state !== "processing") return null;
  if (asset?.lifecycle !== "active" || !sameBinary(asset, record.base)) {
    // Let an already submitted workflow settle, so that the retired record names
    // the files that it wrote.
    if ((job.phase === "running" || changes?.phase === "running") && !["ready", "failed"].includes(rendition?.state)) {
      return {
        ...record.candidate,
        id: job.assetId,
        sourceId: job.sourceId,
        lifecycle: "active",
        replacementUnavailable: true,
      };
    }
    const versionId = `failed-${previewJobKey(job)}`;
    const ref = replacementRef(db, job.assetId);
    tx.set(ref.collection("versions").doc(versionId), {
      ...scopeOf(job),
      assetId: job.assetId,
      sourceId: job.sourceId,
      binary: binary({ ...record.candidate, ...(rendition ? { rendition } : {}) }),
      state: "superseded",
    });
    tx.update(ref, { state: "failed", errorCode: "replacement_video_changed", candidate: FieldValue.delete() });
    if (asset?.lifecycle === "active") {
      tx.update(assetRef, {
        "replacement.state": "failed",
        "replacement.errorCode": "replacement_video_changed",
      });
      alertFailure(tx, db, job.assetId, record, "replacement_video_changed");
    }
    return null;
  }
  return { ...record.candidate, id: job.assetId, sourceId: job.sourceId, lifecycle: "active" };
}
function saveReplacementPreview(tx, db, job, rendition, candidate) {
  const failed = rendition.state === "failed";
  const state = failed ? "failed" : rendition.state === "ready" ? "ready" : "processing";
  tx.update(replacementRef(db, job.assetId), {
    "candidate.rendition": rendition,
    state,
    ...(failed ? { errorCode: rendition.errorCode || "processing_failed" } : {}),
  });
  tx.update(db.collection("mediaSourceAssets").doc(job.assetId), {
    "replacement.state": state,
    ...(failed ? { "replacement.errorCode": rendition.errorCode || "processing_failed" } : {}),
  });
  if (failed) {
    const request = {
      ...scopeOf(job),
      sourceId: job.sourceId,
      sessionId: job.replacementSessionId,
      actor: { uid: job.actorUid },
    };
    alertFailure(tx, db, job.assetId, request, rendition.errorCode || "processing_failed");
    const versionId = `failed-${previewJobKey(job)}`;
    tx.set(replacementRef(db, job.assetId).collection("versions").doc(versionId), {
      ...scopeOf(job),
      assetId: job.assetId,
      sourceId: job.sourceId,
      binary: binary({ ...candidate, rendition }),
      state: "superseded",
    });
  }
}

/** The settings of the newest transcript that this file has or is getting, or null when nobody asked for one. */
async function fileTranscriptSettings(tx, firestore, assetId, asset) {
  const jobs = await tx.get(firestore.collection("mediaSourceTranscriptJobs").where("assetId", "==", assetId));
  const newest = jobs.docs
    .map((row) => row.data())
    .filter(
      (job) =>
        // The new file gets its own automatic draft. Staff did not ask for this one.
        !job.automatic &&
        (job.active || job.phase === "ready") &&
        job.sourceObjectKey === asset.objectKey &&
        job.sourceObjectVersionId === asset.objectVersionId,
    )
    .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))[0];
  return newest ? { languageCode: newest.languageCode, maxSpeakers: newest.maxSpeakers } : null;
}

/** Readers can open this video on the site now, or a scheduled publication already has its public copy. */
const hasPublicCopy = (publicRecord) => Boolean(publicRecord?.media && !publicRecord.revoked);
const needsChoice = (record) => !record.rollbackPreviousId && !record.chosen;
const choiceRequired = () =>
  Object.assign(Error("replacement_choice_required"), { code: "replacement_choice_required" });

/**
 * Stops a ready replacement of a public video until staff watch it and choose it. Readers keep the
 * current copy. Returns false when the video needs no choice, so the replacement can go into use.
 */
async function holdForReview({ firestore, ref, sessionId }) {
  return firestore.runTransaction(async (tx) => {
    const assetRef = firestore.doc(`mediaSourceAssets/${ref.id}`);
    const [row, assetRow, publicRow] = await tx.getAll(ref, assetRef, firestore.doc(`cmsPublicVideos/${ref.id}`));
    const record = row.data();
    if (record?.sessionId !== sessionId || !["ready", "promoting"].includes(record.state)) return false;
    if (!needsChoice(record) || !hasPublicCopy(publicRow.data())) return false;
    // A deleted video or a changed file is refused with the other promotion failures.
    if (assetRow.data()?.lifecycle !== "active" || !sameBinary(assetRow.data(), record.base)) return false;
    tx.update(ref, { state: "review", leaseUntil: 0, errorCode: FieldValue.delete() });
    tx.update(assetRef, { replacement: replacementSummary({ ...record, state: "review", errorCode: null }) });
    writeVideoVersionAlert({ firestore, transaction: tx, assetId: ref.id, record, outcome: "review" });
    return true;
  });
}

/** Staff watched the waiting replacement of a public video. They put it into use, or discard it. */
async function chooseReplacement({ firestore, actor, source, assetId, replacementId, action, now = Date.now() }) {
  requireReplacePermission(actor, source);
  return firestore.runTransaction(async (tx) => {
    const ref = replacementRef(firestore, assetId);
    const assetRef = firestore.collection("mediaSourceAssets").doc(assetId);
    const [row, assetRow, publicRow] = await tx.getAll(ref, assetRef, firestore.doc(`cmsPublicVideos/${assetId}`));
    const record = row.data();
    const asset = assetRow.data();
    if (asset?.lifecycle !== "active" || asset.sourceId !== source.id)
      refuse("This video is no longer in the library.", 404);
    const detail = (changes) => sourceMediaAssetDetail(parseSourceMediaAsset(assetId, { ...asset, ...changes }));
    const waiting = record?.sessionId === replacementId && record.state === "review";
    if (!waiting) {
      // A repeated request gets the answer of the first one.
      const repeated =
        record?.sessionId === replacementId && (action === "use" ? record.chosen : record.state === "canceled");
      if (repeated) return detail({});
      refuse("This file is no longer waiting for a choice. Reload the video to see its current file.");
    }
    if (action === "use") {
      await requirePublicationPermission({
        firestore,
        transaction: tx,
        actor,
        assetId,
        publicRecord: publicRow.data(),
      });
      // The person who chooses it publishes it, so the promotion checks their permission again.
      const next = {
        ...record,
        state: "ready",
        chosen: true,
        actor: replacementActor(actor),
        requesterUid: record.actor.uid,
      };
      const replacement = replacementSummary(next);
      tx.set(ref, next);
      tx.update(assetRef, { replacement });
      return detail({ replacement });
    }
    const at = new Date(now).toISOString();
    const copyOnly = record.scope === VIEWING_COPY;
    tx.set(ref.collection("versions").doc(`failed-${replacementId}`), {
      ...scopeOf(record),
      assetId,
      sourceId: record.sourceId,
      binary: record.candidate,
      state: "superseded",
    });
    tx.update(ref, { state: "canceled", candidate: FieldValue.delete() });
    tx.update(assetRef, { replacement: FieldValue.delete() });
    deleteVideoVersionAlert({ firestore, transaction: tx, assetId, record });
    tx.create(ref.collection("history").doc(), {
      ...scopeOf(record),
      action: "discard",
      at,
      by: replacementActor(actor).name,
      originalName: record.candidate.originalName,
    });
    tx.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: copyOnly ? "media.video.viewing_copy.discard" : "media.video.discard",
        target: assetRef.path,
        before: binary(record.candidate),
        after: binary(asset),
      }),
    );
    return detail({ replacement: null });
  });
}

/** Promotion and rollback change binary pointers only. Staff edits and placements stay intact. */
async function promoteReplacement({ firestore, assetId, sessionId, now = Date.now(), publicCopy, previousChecksum }) {
  return firestore.runTransaction(async (tx) => {
    const ref = replacementRef(firestore, assetId),
      assetRef = firestore.collection("mediaSourceAssets").doc(assetId);
    const [row, assetRow] = await tx.getAll(ref, assetRef);
    const record = row.data(),
      asset = assetRow.data();
    if (!record || asset?.lifecycle !== "active") refuse("This video is no longer in the library.", 404);
    if (record.sessionId === sessionId && record.state === "complete") return asset;
    const rollback = Boolean(record.rollbackPreviousId);
    const previousRef = record.previousId ? ref.collection("versions").doc(record.previousId) : null;
    const previous = previousRef ? (await tx.get(previousRef)).data() : null;
    if (rollback && (!previous || previous.state !== "restoring" || previousRef.id !== record.rollbackPreviousId))
      refuse("The previous file can no longer be restored.");
    if (record.sessionId !== sessionId || record.state !== "promoting" || !sameBinary(asset, record.base))
      refuse("Replacement changed before promotion");
    // The video became public after its replacement was ready, so staff did not watch it yet.
    if (publicCopy?.record && needsChoice(record)) throw choiceRequired();
    const copyOnly = record.scope === VIEWING_COPY;
    const use = copyOnly ? await viewingCopyUse(firestore, assetId, tx) : { inUse: false, drafts: [] };
    if (use.inUse) throw Object.assign(Error("viewing_copy_in_use"), { code: "viewing_copy_in_use" });
    // A new viewing copy must not end the 14 days in which staff can restore a
    // replaced file. Its version remembers that file, and restoring the old copy
    // makes the file the next one to restore again.
    const replacedFile = copyOnly && !rollback && previous && previous.scope !== VIEWING_COPY;
    const earlierFileId = copyOnly ? (replacedFile ? previousRef.id : previous?.earlierFileId) : null;
    const earlierFile = earlierFileId ? (await tx.get(ref.collection("versions").doc(earlierFileId))).data() : null;
    const keptFileId = earlierFile?.state === "retained" && earlierFile.expiresAt > now ? earlierFileId : null;
    const publicRef = firestore.doc(`cmsPublicVideos/${assetId}`);
    const publicRow = (await tx.get(publicRef)).data();
    const withdrawalRef = publicCopy?.record ? firestore.collection(REQUEST_COLLECTION).doc(assetId) : null;
    const withdrawal = withdrawalRef ? (await tx.get(withdrawalRef)).data() : null;
    if (
      publicCopy
        ? publicRow?.operation?.id !== publicCopy.operationId
        : publicRow?.operation || (publicRow?.media && !publicRow.revoked)
    ) {
      refuse("The public video copy changed during replacement");
    }
    const user = (await tx.get(firestore.doc(`users/${record.actor.uid}`))).data();
    const principal = await require("./principal").registeredPrincipalFromUserDoc(
      firestore,
      record.actor.uid,
      user,
      tx,
    );
    if (!can(principal, "media.video.manage", {})) refuse("You do not have permission to replace video files", 403);
    await requirePublicationPermission({
      firestore,
      transaction: tx,
      actor: { principal },
      assetId,
      publicRecord: publicRow,
    });
    const transcriptSettings =
      copyOnly || rollback ? null : await fileTranscriptSettings(tx, firestore, assetId, asset);
    const target = rollback ? previous.binary : record.candidate;
    previousChecksum ??= asset.checksumSha256 ? { algorithm: "SHA256", value: asset.checksumSha256 } : null;
    const retainedBinary = {
      ...binary(asset),
      checksumSha256:
        asset.checksumSha256 ?? (previousChecksum?.algorithm === "SHA256" ? previousChecksum.value : null),
    };
    const id = copyOnly ? `copy-${asset.rendition.attemptId}` : sourceMediaFileVersion(asset.objectVersionId),
      at = new Date(now).toISOString();
    if (previous && !replacedFile && (!rollback || previousRef.id !== id)) {
      tx.update(previousRef, { state: rollback ? "restored" : "superseded" });
    }
    if (publicCopy?.record) {
      // A new viewing copy of the same file keeps its captions, so their addresses stay in use.
      const { captions, ...replaced } = publicCopy.previous.media;
      const left = (captions ?? []).filter(({ url }) => !publicVideoUrls(publicCopy.record.media).includes(url));
      const media = left.length ? { ...replaced, captions: left } : replaced;
      retirePublicCopy({ firestore, transaction: tx, assetId, sessionId, media, now });
    }
    tx.set(ref.collection("versions").doc(id), {
      ...scopeOf(record),
      ...(keptFileId ? { earlierFileId: keptFileId } : {}),
      binary: retainedBinary,
      checksum: previousChecksum,
      assetId,
      sourceId: asset.sourceId,
      state: "retained",
      retainedAt: at,
      expiresAt: now + RETENTION_MS,
    });
    const updated = {
      ...asset,
      ...(copyOnly ? { rendition: target.rendition } : binary(target)),
      replacement: { ...scopeOf(record), state: "complete", requestedAt: at, requestedBy: record.actor.name },
      version: asset.version + 1,
      updatedAt: at,
      updatedAtSort: at,
      updatedBy: record.actor.uid,
    };
    tx.update(assetRef, updated);
    // The new viewing copy gets a draft of its own.
    for (const draft of use.drafts) cancelDraft(tx, firestore, draft, now);
    tx.update(ref, {
      state: "complete",
      previousId: rollback && keptFileId ? keptFileId : id,
      promotedAt: at,
      lastAction: rollback ? "rollback" : "replace",
      candidate: FieldValue.delete(),
      migrationPending: Boolean(publicCopy?.record),
      // Saved transcripts stay valid for the same original, so staff choose when to transcribe again.
      // A new file is transcribed when the file before it had a transcript or still waited for one.
      transcriptPending: copyOnly
        ? Boolean(record.transcriptPending)
        : !rollback && Boolean(transcriptSettings || record.transcriptPending),
      ...(copyOnly ? {} : { transcriptError: null }),
      ...(transcriptSettings ? { transcriptSettings } : {}),
      errorCode: FieldValue.delete(),
      migrationError: FieldValue.delete(),
      migrationFailedOwners: FieldValue.delete(),
      rollbackPreviousId: FieldValue.delete(),
      leaseUntil: 0,
    });
    if (publicCopy?.record) {
      tx.set(publicRef, publicCopy.record);
      // A restored original can have approved captions of its own.
      require("./public-video-captions").markCaptions({ firestore, transaction: tx, assetId });
    } else if (publicCopy?.previous) tx.set(publicRef, publicCopy.previous);
    else if (publicCopy) tx.delete(publicRef);
    if (withdrawal) {
      // This copy reserved only its binary URLs. A retained caption can still
      // have a withdrawal request from content that stopped using it.
      const { url, posterUrl } = publicCopy.record.media;
      const remaining = withdrawal.urls.filter((candidate) => candidate !== url && candidate !== posterUrl);
      if (remaining.length) tx.set(withdrawalRef, { ...withdrawal, revision: randomUUID(), urls: remaining });
      else tx.delete(withdrawalRef);
    }
    enqueueVideoSearchShard(tx, firestore, assetId, asset.sourceId);
    writeVideoVersionAlert({ firestore, transaction: tx, assetId, record, outcome: "in_use" });
    const action = rollback ? "rollback" : "replace";
    tx.create(ref.collection("history").doc(), {
      ...scopeOf(record),
      action,
      at,
      by: record.actor.name,
      originalName: target.originalName,
      previousSizeBytes: asset.sizeBytes,
      previousChecksumSha256: retainedBinary.checksumSha256,
      previousChecksum,
    });
    tx.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: record.actor.uid,
        actorEmail: record.actor.email,
        action: copyOnly ? `media.video.viewing_copy.${action}` : `media.video.${action}`,
        target: assetRef.path,
        before: { ...retainedBinary, checksum: previousChecksum },
        after: { ...binary(target), previousExpiresAt: new Date(now + RETENTION_MS).toISOString() },
      }),
    );
    return updated;
  });
}

/** Permanent admission failures release the candidate/rollback without changing live bytes. */
async function failReplacementPromotion({ firestore, ref, sessionId, errorCode }) {
  await firestore.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    const assetRef = firestore.doc(`mediaSourceAssets/${ref.id}`),
      asset = (await tx.get(assetRef)).data();
    if (current?.sessionId !== sessionId || current.state !== "promoting") return;
    const previousRef = current.rollbackPreviousId ? ref.collection("versions").doc(current.rollbackPreviousId) : null;
    const previous = previousRef ? (await tx.get(previousRef)).data() : null;
    if (previous?.state === "restoring") tx.update(previousRef, { state: "retained" });
    if (!current.rollbackPreviousId && current.candidate) {
      const versionId = `failed-${sessionId}`;
      tx.set(ref.collection("versions").doc(versionId), {
        ...scopeOf(current),
        assetId: ref.id,
        sourceId: current.sourceId,
        binary: current.candidate,
        state: "superseded",
      });
    }
    // A refused rollback leaves the completed replacement's owner refresh in
    // progress. Keep its retry owner and the existing rollback controls reachable.
    const resumeMigration = Boolean(current.rollbackPreviousId && current.migrationPending);
    const state = resumeMigration ? "complete" : "failed";
    const visibleError = resumeMigration ? (current.migrationError ?? "publication_refresh_failed") : errorCode;
    tx.update(ref, {
      state,
      errorCode: resumeMigration ? FieldValue.delete() : errorCode,
      ...(resumeMigration ? { migrationError: visibleError } : {}),
      candidate: FieldValue.delete(),
      rollbackPreviousId: FieldValue.delete(),
      leaseUntil: 0,
    });
    if (asset?.lifecycle === "active") {
      tx.update(assetRef, { "replacement.state": state, "replacement.errorCode": visibleError });
      alertFailure(tx, firestore, ref.id, current, errorCode);
    }
  });
}

async function requestVideoRollback({
  firestore,
  actor,
  source,
  assetId,
  expectedVersion,
  confirmed,
  now = Date.now(),
  sessionId,
}) {
  requireReplacePermission(actor, source);
  if (confirmed !== true) refuse("Confirm the rollback first", 400);
  return firestore.runTransaction(async (tx) => {
    const ref = replacementRef(firestore, assetId),
      assetRef = firestore.collection("mediaSourceAssets").doc(assetId);
    const [row, assetRow] = await tx.getAll(ref, assetRef);
    const record = row.data(),
      asset = assetRow.data();
    if (asset?.lifecycle !== "active" || asset.sourceId !== "video-library")
      refuse("This video is no longer in the library.", 404);
    if (asset.version !== expectedVersion)
      refuse("This video changed. Reload it, then restore the previous file again.");
    if (replacementBusy(record, now) || (record?.migrationPending && !record.migrationError))
      refuse("Wait for the current replacement to finish");
    const previousRef = record?.previousId ? ref.collection("versions").doc(record.previousId) : null;
    const previous = previousRef ? (await tx.get(previousRef)).data() : null;
    if (!previous || previous.state !== "retained" || previous.expiresAt <= now)
      refuse("The previous file can no longer be restored.");
    if (previous.binary?.rendition?.state !== "ready")
      refuse("The previous file has no ready viewing copy and cannot be restored");
    const publicRecord = (await tx.get(firestore.doc(`cmsPublicVideos/${assetId}`))).data();
    await requirePublicationPermission({ firestore, transaction: tx, actor, assetId, publicRecord });
    const next = {
      ...record,
      scope: previous.scope ?? null,
      state: "ready",
      sessionId,
      candidate: previous.binary,
      base: binary(asset),
      rollbackPreviousId: previousRef.id,
      actor: replacementActor(actor),
      // A choice belongs to the replacement before this restore, and so does the person who asked for it.
      chosen: false,
      requesterUid: null,
      requestedAt: new Date(now).toISOString(),
      leaseUntil: 0,
    };
    tx.update(previousRef, { state: "restoring" });
    tx.set(ref, next);
    tx.update(assetRef, { replacement: replacementSummary(next) });
    return sourceMediaAssetDetail(parseSourceMediaAsset(assetId, { ...asset, replacement: replacementSummary(next) }));
  });
}

module.exports = {
  REPLACEMENTS,
  RETENTION_MS,
  BUSY_STATES,
  BINARY_FIELDS,
  binary,
  sameBinary,
  replacementRef,
  requireReplacePermission,
  requirePublicationPermission,
  replacementBusy,
  replacementSummary,
  requireNoPendingReplacement,
  pendingRecord,
  reserveReplacement,
  cancelReplacement,
  storeReplacementCandidate,
  previewReplacementTarget,
  saveReplacementPreview,
  promoteReplacement,
  failReplacementPromotion,
  requestVideoRollback,
  holdForReview,
  needsChoice,
  choiceRequired,
  chooseReplacement,
};

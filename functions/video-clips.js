"use strict";
const { processingChanges } = require("./lib/video-processing-status");
const { randomUUID, createHash } = require("node:crypto");
const { defineString } = require("firebase-functions/params");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const logger = require("firebase-functions/logger");
const { SFNClient, StartExecutionCommand, DescribeExecutionCommand } = require("@aws-sdk/client-sfn");
const { S3Client, HeadObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { db } = require("./lib/firebase");
const { assertBillingEnabled } = require("./lib/billing-state");
const { cmsOnRequest } = require("./lib/cms-edge");
const { requirePrincipal, verifyAppCheckToken } = require("./lib/auth");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { authorizeMediaSource, objectKeyWithinSource } = require("./lib/media-sources");
const { parseSourceMediaAsset, sourceMediaFileVersion } = require("./lib/source-media-contract");
const { MAX_VIDEO_BYTES, VIDEO_MIME_EXTENSIONS } = require("./lib/source-media-upload-contract");
const { createS3MediaUploader } = require("./lib/s3-media-upload");
const {
  completedAsset,
  createIndexedVideo,
  objectKey,
  assertPreviewCapacity,
  readPreviewAdmission,
  advancePreviewAdmissionLocks,
} = require("./source-media-uploads");
const { PREVIEW_JOBS, pendingPreview, renditionState } = require("./lib/video-preview-job");
const { runtimeRegistry, runtimeAwsConfig, FUNCTION_SERVICE_ACCOUNT } = require("./source-media");
const { previewProcessorConfig } = require("./video-previews");
const { createAwsRoleCredentialProvider } = require("./lib/aws-workload-credentials");
const { cloudClientConfig } = require("./lib/cloud-client-limits");
const { adminLogEntry, AUDIT_COLLECTIONS } = require("./lib/audit");
const { WAIT_FOR_TURN } = require("./lib/wait-for-turn");
const { executionName, executionArn } = require("./lib/video-preview-processor");
const {
  CLIP_JOBS,
  CLIP_TTL_MS,
  SOURCE_EXPORT_MAX_DURATION_SECONDS,
  problem,
  parseClipRequest,
  clipSettings,
  editorAllowanceSeconds,
  OUTPUT_FRAME_RATES,
  EDITOR_FORMATS,
  jobScope,
  jobFormat,
  validateClipResolution,
  clipIdentity,
  sameClipOriginal,
  sameClipSource,
  clipFileVersion,
  clipSummary,
  encodeClipHistoryCursor,
  validateClipOutput,
  validateClipRange,
} = require("./lib/video-clip-contract");
const { createOriginalStorage } = require("./lib/source-originals");
const { assertOriginalReadable, safeStorageDiagnostic } = require("./lib/source-original-state");
const ENABLED = defineString("CMS_MEDIA_CLIP_PROCESSING_ENABLED", { default: "false" });
const EDITOR_EXPORTS_ENABLED = defineString("CMS_MEDIA_EDITOR_EXPORTS_ENABLED", { default: "false" });
const ORIGINAL_COPIES_ENABLED = defineString("CMS_MEDIA_ORIGINAL_COPIES_ENABLED", { default: "false" });
// Web MP4 clips use no editor time, so a daily count bounds them. Every other format is bounded by editor time only.
const USER_WEB_CLIPS_PER_DAY = 300;
const GLOBAL_WEB_CLIPS_PER_DAY = 1200;
// Exports and viewing copies share one converter that does one job at a time, in order of arrival. So the exports of
// one person start five at a time and the others wait here. Without this, the viewing copy of a colleague's new video
// waits behind all of them.
const USER_STARTED_EXPORTS = 5;
const CLIP_TICK_PAGE_SIZE = 120;
const USER_EDITOR_SECONDS_PER_DAY = 24 * 60 * 60;
const GLOBAL_EDITOR_SECONDS_PER_DAY = 4 * USER_EDITOR_SECONDS_PER_DAY;
// The station passing this much editor time in one UTC day writes one log line. It refuses nothing.
const EDITOR_SECONDS_NOTICE = 10 * 60 * 60;
// For an editor format, these worker codes come only from inspecting the pinned original, so a retry fails again.
// Rate and scan codes are left out: the output check raises them too. A source-export length mismatch is left out:
// that job's identity excludes the web copy, so a corrected web copy must be able to retry it.
const EDITOR_INPUT_CODES = {
  broadcast_video_track_unsupported: "editor_video_track_unsupported",
  broadcast_duration_unsupported: "editor_duration_unsupported",
  broadcast_video_format_unsupported: "editor_video_unsupported",
  broadcast_audio_layout_unsupported: "editor_audio_unsupported",
  prores_video_format_unsupported: "prores_video_unsupported",
  avid_video_format_unsupported: "avid_video_unsupported",
  clip_range_outside_input: "export_source_mismatch",
};
// The container of an original-range copy stops itself after 3600 seconds, also when the workflow is
// gone. This is that limit with the margin that the workflow uses.
const COPY_CONTAINER_LIMIT_MS = 3900 * 1000;
/** Stopping a workflow asks its container to stop, but AWS does not promise that it does. */
function copyContainerEnded(result, cause, now) {
  // The service reports the stopped container, or the check that runs only after it.
  if (result.status === "FAILED" && (cause?.LastStatus === "STOPPED" || typeof cause?.errorMessage === "string"))
    return true;
  const stoppedAt = new Date(result.stopDate ?? NaN).getTime();
  return now - stoppedAt >= COPY_CONTAINER_LIMIT_MS;
}
function workflowFailure(result, job, now) {
  let cause = null;
  try {
    cause = JSON.parse(result.cause ?? "null");
  } catch {
    cause = null;
  }
  const reason = cause?.errorMessage;
  if (jobFormat(job) === "original_copy") {
    if (
      result.status === "FAILED" &&
      ["original_media_unsupported", "original_timing_unsupported", "original_output_limit"].includes(reason)
    ) {
      return { retryable: false, errorCode: reason };
    }
    if (!copyContainerEnded(result, cause, now))
      return { phase: "needs_reconciliation", retryable: false, errorCode: "processing_unconfirmed" };
    return { retryable: true, errorCode: "conversion_failed" };
  }
  const editor = jobFormat(job) !== "web_mp4";
  // MP4 retries reuse the same pinned web copy and range, so this rejection is final too.
  // Keep the general conversion code: export_source_mismatch describes the original.
  if (!editor && reason === "clip_range_outside_input") {
    return { retryable: false, errorCode: "conversion_failed" };
  }
  const errorCode =
    editor && typeof reason === "string" && Object.hasOwn(EDITOR_INPUT_CODES, reason)
      ? EDITOR_INPUT_CODES[reason]
      : null;
  return errorCode ? { retryable: false, errorCode } : { retryable: true, errorCode: "conversion_failed" };
}
function clipConfig() {
  return ENABLED.value() === "true" ? previewProcessorConfig() : null;
}
function editorExportsEnabled() {
  return EDITOR_EXPORTS_ENABLED.value() === "true";
}
function originalCopiesEnabled() {
  return ORIGINAL_COPIES_ENABLED.value() === "true";
}
function durationLabel(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const part = (value, unit) => (value ? [`${value} ${unit}${value === 1 ? "" : "s"}`] : []);
  return [...part(hours, "hour"), ...part(minutes, "minute")].join(" ") || "less than 1 minute";
}
function resetLabel(resetAt) {
  const format = (options) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", ...options });
  const time = format({ hour: "numeric", minute: "2-digit" }).format(resetAt);
  return `${time} ET on ${format({ month: "long", day: "numeric" }).format(resetAt)}`;
}
function quotaProblem(scope, unit, limit, used, now, needed) {
  const resetAt = new Date(now);
  resetAt.setUTCHours(24, 0, 0, 0);
  const remaining = Math.max(0, limit - used);
  const person = scope === "person";
  // Round the need up and the rest down, so the text never shows enough time for a refused export.
  const message =
    unit === "exports"
      ? `${person ? "You have" : "The station has"} reached the daily limit for web video clips.`
      : `This export needs ${durationLabel(Math.ceil(needed / 60))} of ${person ? "your" : "the station's"} daily export time. Time left today: ${durationLabel(Math.floor(remaining / 60))}. ProRes and Avid exports use more time than their length because they cost more to convert.`;
  return Object.assign(problem(429, `${message} The limit resets at ${resetLabel(resetAt)}.`), {
    code: "clip_export_quota",
    quota: { scope, unit, limit, remaining, resetAt: resetAt.toISOString() },
  });
}
function actorClipSummary(job, actor, asset, now = Date.now()) {
  const summary = clipSummary(job, now);
  return {
    ...summary,
    matchesCurrentFile: sameClipOriginal(asset, job),
    canCancel: summary.canCancel && job.requestedBy === actor.uid,
  };
}
function readAsset(snapshot, source) {
  const asset = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
  if (!asset || asset.sourceId !== source.id || !objectKeyWithinSource(source, asset.objectKey))
    throw problem(404, "Video is no longer available");
  return asset;
}
async function requestClip({ firestore, actor, source, request, originalStorage, now = Date.now() }) {
  const assetRef = firestore.collection("mediaSourceAssets").doc(request.assetId);
  const limitRef = firestore
    .collection("mediaSourceClipLimits")
    .doc(createHash("sha256").update(actor.uid).digest("hex"));
  const day = new Date(now).toISOString().slice(0, 10);
  const dayRef = firestore.collection("mediaSourceClipLimits").doc(`day-${day}`);
  let stationPassedNotice = false;
  const admit = (checkedOriginal) =>
    firestore.runTransaction(async (tx) => {
      // A transaction can run again, so only its last run decides.
      stationPassedNotice = false;
      const [assetSnapshot, limitSnapshot, daySnapshot] = await Promise.all([
        tx.get(assetRef),
        tx.get(limitRef),
        tx.get(dayRef),
      ]);
      const asset = readAsset(assetSnapshot, source);
      const web = asset.rendition?.state === "ready" ? asset.rendition.web : null;
      if (
        !web ||
        !Number.isFinite(web.durationSeconds) ||
        web.durationSeconds <= 0 ||
        web.durationSeconds > SOURCE_EXPORT_MAX_DURATION_SECONDS
      ) {
        throw problem(409, "Use a ready video no longer than 24 hours");
      }
      const scope = jobScope(request);
      if (scope === "clip" && request.outMs > Math.floor(web.durationSeconds * 1000)) {
        throw problem(409, "Choose a range within a ready web viewing copy");
      }
      const settings =
        jobFormat(request) === "web_mp4"
          ? clipSettings(request)
          : request.frameRateMode === undefined
            ? {}
            : { frameRateMode: request.frameRateMode };
      if (jobFormat(request) === "broadcast_mp4") {
        const n = web.sourceFrameRateNumerator;
        const d = web.sourceFrameRateDenominator;
        if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n <= 0 || d <= 0) {
          throw problem(
            409,
            "The original frame rate has not been measured. Ask a CMS administrator to prepare its metadata",
          );
        }
        if (n / d < 1 || n / d > 60) {
          throw problem(409, "Frame rate copies support originals from 1 through 60 fps");
        }
        const target =
          request.frameRateMode === "source" ? [n, d] : OUTPUT_FRAME_RATES[request.frameRateMode ?? "broadcast"];
        if (!target || n * target[1] === d * target[0]) {
          throw problem(
            409,
            "This original already uses the chosen frame rate. Download the original without conversion",
          );
        }
      }
      validateClipResolution(request, web);
      const identity = {
        ...settings,
        kind: "clip",
        scope,
        format: jobFormat(request),
        sourceId: source.id,
        assetId: asset.id,
        ...(web.sourceFrameRateNumerator === undefined
          ? {}
          : {
              sourceFrameRateNumerator: web.sourceFrameRateNumerator,
              sourceFrameRateDenominator: web.sourceFrameRateDenominator,
            }),
        sourceObjectKey: asset.objectKey,
        sourceObjectVersionId: asset.objectVersionId,
        sourceSizeBytes: asset.sizeBytes,
        inMs: scope === "source" ? 0 : request.inMs,
        outMs: scope === "source" ? Math.ceil(web.durationSeconds * 1000) : request.outMs,
        ...(scope === "clip"
          ? { inputObjectKey: web.objectKey, inputObjectVersionId: web.objectVersionId, inputSizeBytes: web.sizeBytes }
          : {}),
      };
      const id = clipIdentity(identity);
      const ref = firestore.collection(CLIP_JOBS).doc(id);
      const existing = (await tx.get(ref)).data();
      if (existing && sameClipSource(asset, existing)) {
        const expired = existing.phase === "ready" && Date.parse(existing.expiresAt) <= now;
        if (!expired && existing.phase !== "cancelled" && !(request.retry && clipSummary(existing, now).canRetry)) {
          return actorClipSummary(existing, actor, asset, now);
        }
      }
      if (
        request.retry &&
        !["web_mp4", "original_copy"].includes(jobFormat(request)) &&
        request.frameRateMode === undefined &&
        !(
          existing &&
          sameClipSource(asset, existing) &&
          existing.frameRateMode === undefined &&
          clipSummary(existing, now).canRetry
        )
      ) {
        throw problem(409, "A saved retryable export is required for a legacy frame rate retry");
      }
      const limit = limitSnapshot.data() ?? {};
      const webClips = jobFormat(request) === "web_mp4" ? 1 : 0;
      const userCount = limit.day === day ? (limit.count ?? 0) : 0;
      let originalLimitRef = null;
      if (jobFormat(request) === "original_copy") {
        // One container for the station. When its result is unknown, it may still run and cost money, so a second one does
        // not start until a person has checked the first. Boardwalk has no button for this format.
        originalLimitRef = firestore.collection("mediaSourceClipLimits").doc("original-active");
        const originalLimit = (await tx.get(originalLimitRef)).data();
        if (originalLimit?.activeId && originalLimit.activeId !== id) {
          const active = (await tx.get(firestore.collection(CLIP_JOBS).doc(originalLimit.activeId))).data();
          if (active?.active || active?.phase === "needs_reconciliation")
            throw problem(429, "Wait for the current original-range extraction to finish");
        }
      }
      const userEditorSeconds = limit.day === day ? (limit.editorSeconds ?? 0) : 0;
      const dayLimit = daySnapshot.data() ?? {};
      const globalCount = dayLimit.count ?? 0;
      const globalEditorSeconds = dayLimit.editorSeconds ?? 0;
      const editorSeconds = editorAllowanceSeconds(
        jobFormat(request),
        scope === "source" ? web.durationSeconds : (request.outMs - request.inMs) / 1000,
      );
      if (webClips && userCount >= USER_WEB_CLIPS_PER_DAY)
        throw quotaProblem("person", "exports", USER_WEB_CLIPS_PER_DAY, userCount, now);
      if (webClips && globalCount >= GLOBAL_WEB_CLIPS_PER_DAY)
        throw quotaProblem("station", "exports", GLOBAL_WEB_CLIPS_PER_DAY, globalCount, now);
      if (userEditorSeconds + editorSeconds > USER_EDITOR_SECONDS_PER_DAY)
        throw quotaProblem("person", "seconds", USER_EDITOR_SECONDS_PER_DAY, userEditorSeconds, now, editorSeconds);
      if (globalEditorSeconds + editorSeconds > GLOBAL_EDITOR_SECONDS_PER_DAY)
        throw quotaProblem(
          "station",
          "seconds",
          GLOBAL_EDITOR_SECONDS_PER_DAY,
          globalEditorSeconds,
          now,
          editorSeconds,
        );
      if (originalStorage && jobFormat(request) !== "web_mp4") {
        if (!checkedOriginal) return { originalCheck: asset };
        if (
          asset.objectKey !== checkedOriginal.objectKey ||
          asset.objectVersionId !== checkedOriginal.objectVersionId ||
          asset.sizeBytes !== checkedOriginal.sizeBytes
        )
          throw problem(409, "The original changed. Reopen the video and try again.");
      }
      const attempts = existing?.phase === "failed" ? existing.attempts + 1 : 1;
      const job = {
        ...identity,
        id,
        attempts,
        attemptId: randomUUID(),
        requestedBy: actor.uid,
        requestedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + CLIP_TTL_MS).toISOString(),
        phase: "pending",
        active: true,
        leaseUntil: 0,
        failures: 0,
      };
      tx.set(ref, job);
      tx.set(limitRef, {
        day,
        count: userCount + webClips,
        editorSeconds: userEditorSeconds + editorSeconds,
      });
      tx.set(dayRef, { count: globalCount + webClips, editorSeconds: globalEditorSeconds + editorSeconds });
      stationPassedNotice =
        globalEditorSeconds <= EDITOR_SECONDS_NOTICE && globalEditorSeconds + editorSeconds > EDITOR_SECONDS_NOTICE;
      if (originalLimitRef) tx.set(originalLimitRef, { activeId: id });
      tx.create(
        firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
        adminLogEntry({
          actorUid: actor.uid,
          actorEmail: actor.email ?? null,
          action: "media.clip.request",
          target: `mediaSourceAssets/${asset.id}`,
          before: null,
          after: {
            clipId: id,
            scope,
            format: identity.format,
            ...settings,
            inMs: identity.inMs,
            outMs: identity.outMs,
            sourceVersion: asset.version,
            sourceObjectVersionId: asset.objectVersionId,
            ...(scope === "clip" ? { inputObjectVersionId: web.objectVersionId } : {}),
            attempt: attempts,
          },
        }),
      );
      return actorClipSummary(job, actor, asset, now);
    });
  let result = await admit();
  if (result.originalCheck) {
    // Do not hold shared quota locks during S3 authentication or HEAD. Admission rechecks the asset and limits.
    assertOriginalReadable(await originalStorage.head(source, result.originalCheck));
    result = await admit(result.originalCheck);
  }
  // The jawn-ops log watch reads this exact message and tells the coordinator once per day.
  if (stationPassedNotice) logger.warn("Station passed 10 paid video export hours", { day });
  return result;
}
// Completed exports own their output bytes for seven days, independently of
// later replacements. Running/cancel/retry operations still bind to current input.
function clipBelongsToAsset(asset, source, job) {
  return (
    job?.kind === "clip" &&
    job.assetId === asset.id &&
    job.sourceId === source.id &&
    (sameClipSource(asset, job) || (objectKeyWithinSource(source, job.sourceObjectKey) && job.id === clipIdentity(job)))
  );
}
function availableClip(asset, source, job, now) {
  return (
    clipBelongsToAsset(asset, source, job) && (sameClipOriginal(asset, job) || clipSummary(job, now).state === "ready")
  );
}
async function getClip(firestore, source, request, now = Date.now(), read = (ref) => ref.get()) {
  const [assetSnapshot, jobSnapshot] = await Promise.all([
    read(firestore.collection("mediaSourceAssets").doc(request.assetId)),
    read(firestore.collection(CLIP_JOBS).doc(request.clipId)),
  ]);
  const asset = readAsset(assetSnapshot, source);
  const job = jobSnapshot.data();
  if (!availableClip(asset, source, job, now)) throw problem(404, "Clip is no longer available");
  return { asset, job };
}
async function recentClips(firestore, source, request, actor, now = Date.now()) {
  const assetRef = firestore.collection("mediaSourceAssets").doc(request.assetId);
  const before = readAsset(await assetRef.get(), source);
  let cursorSnapshot = null;
  if (request.cursor) {
    cursorSnapshot = await firestore.collection(CLIP_JOBS).doc(request.cursor.id).get();
    const cursorJob = cursorSnapshot.data();
    if (
      !cursorSnapshot.exists ||
      cursorJob?.kind !== "clip" ||
      cursorJob.id !== cursorSnapshot.id ||
      cursorJob.requestedBy !== actor.uid ||
      cursorJob.requestedAt !== request.cursor.requestedAt ||
      !clipBelongsToAsset(before, source, cursorJob)
    ) {
      throw problem(400, "Video export cursor is invalid or the video changed");
    }
  }
  // Scan a bounded page across source versions; older completed outputs remain
  // downloadable until their own expiry. Scope is filtered below for legacy jobs
  // whose stored scope predates the explicit field.
  let query = firestore
    .collection(CLIP_JOBS)
    .where("requestedBy", "==", actor.uid)
    .where("assetId", "==", request.assetId);
  query = query.orderBy("requestedAt", "desc");
  if (cursorSnapshot) query = query.startAfter(cursorSnapshot);
  const snapshot = await query.limit(51).get();
  const documents = snapshot.docs.slice(0, 50);
  // Recheck the stable asset/source after the query; deletion still hides every export.
  const asset = readAsset(await assetRef.get(), source);
  const eligible = documents.filter((document) => {
    const job = document.data();
    return (
      job.requestedBy === actor.uid && jobScope(job) === jobScope(request) && availableClip(asset, source, job, now)
    );
  });
  const page = eligible.slice(0, 10);
  const last = eligible.length > 10 ? page.at(-1) : snapshot.docs.length > 50 ? documents.at(-1) : null;
  return {
    clips: page.map((document) => actorClipSummary(document.data(), actor, asset, now)),
    nextCursor: last ? encodeClipHistoryCursor({ id: last.id, requestedAt: last.data().requestedAt }) : null,
  };
}
async function cancelClip(firestore, source, request, actor, now = Date.now()) {
  const jobRef = firestore.collection(CLIP_JOBS).doc(request.clipId);
  const assetRef = firestore.collection("mediaSourceAssets").doc(request.assetId);
  return firestore.runTransaction(async (tx) => {
    const [assetSnapshot, jobSnapshot] = await Promise.all([tx.get(assetRef), tx.get(jobRef)]);
    const asset = readAsset(assetSnapshot, source);
    const job = jobSnapshot.data();
    if (!job || job.requestedBy !== actor.uid || !sameClipSource(asset, job)) {
      throw problem(404, "Clip is no longer available");
    }
    if (job.attemptId !== request.attemptId) {
      throw problem(409, "This export changed; reload it before cancelling");
    }
    if (job.phase === "cancelled") return clipSummary(job, now);
    if (job.phase !== "pending" || job.leaseOwner || job.executionArn) {
      throw problem(409, "This export is already being processed, so it cannot be canceled.");
    }
    const cancelled = {
      ...job,
      phase: "cancelled",
      active: false,
      retryable: false,
      purgeAt: new Date(now + 30 * 86400 * 1000),
      completedAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      errorCode: null,
    };
    tx.update(jobRef, cancelled);
    tx.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: "media.clip.cancel",
        target: `mediaSourceAssets/${asset.id}`,
        before: { clipId: job.id, phase: job.phase },
        after: { clipId: job.id, phase: "cancelled" },
      }),
    );
    return clipSummary(cancelled, now);
  });
}
async function clipRead(config, source, job, now = Date.now(), deps = {}) {
  if (clipSummary(job, now).state !== "ready") throw problem(409, "The clip is not ready or has expired");
  const editorSpec = EDITOR_FORMATS[jobFormat(job)] ?? null;
  const original = jobFormat(job) === "original_copy";
  const output = validateClipOutput(job, {
    id: job.id,
    attemptId: job.attemptId,
    [original ? "original" : (editorSpec?.resultKey ?? "web")]: job.output,
  });
  const client =
    deps.client ??
    new S3Client(
      cloudClientConfig({
        region: config.region,
        credentials: createAwsRoleCredentialProvider({
          roleArn: source.roleArn,
          audience: config.audience,
          region: config.region,
        }),
      }),
    );
  const target = {
    Bucket: config.renditionBucket,
    Key: output.objectKey,
    VersionId: output.objectVersionId,
    ExpectedBucketOwner: source.expectedBucketOwner,
  };
  const head = await client.send(new HeadObjectCommand(target));
  if (head.VersionId !== output.objectVersionId || head.ContentLength !== output.sizeBytes)
    throw problem(409, "The clip output is no longer available");
  const ttl = Math.min(300, Math.floor((Date.parse(job.expiresAt) - now) / 1000));
  if (ttl < 10) throw problem(409, "The clip has expired; request it again");
  const extension = original ? "mov" : (editorSpec?.filename.split(".").at(-1) ?? "mp4");
  const label = original ? "original" : editorSpec ? jobFormat(job).replaceAll("_", "-") : "web";
  const name = jobScope(job) === "source" ? `video-${job.assetId}-${label}` : `clip-${job.inMs}-${job.outMs}-${label}`;
  const url = await (deps.sign ?? getSignedUrl)(
    client,
    new GetObjectCommand({
      ...target,
      ResponseContentType: output.mimeType,
      ResponseContentDisposition: `attachment; filename="${name}.${extension}"`,
    }),
    { expiresIn: ttl },
  );
  return { url, expiresAt: new Date(now + ttl * 1000).toISOString() };
}

async function registerClip(firestore, source, request, actor, uploader, now = Date.now()) {
  // An export attempt has one library identity, even after its job expires.
  const assetId = `clip-${createHash("sha256")
    .update(JSON.stringify([request.clipId, request.attemptId]))
    .digest("hex")}`;
  const ref = firestore.collection("mediaSourceAssets").doc(assetId);
  const jobRef = firestore.collection(CLIP_JOBS).doc(request.clipId);
  function registered(snapshot) {
    if (!snapshot.exists) return null;
    if (snapshot.data()?.lifecycle === "deleted") {
      throw problem(
        409,
        "This saved clip was deleted. Save a new export of the range after this export expires, or change its export settings.",
      );
    }
    const asset = parseSourceMediaAsset(snapshot.id, snapshot.data());
    if (
      !asset ||
      asset.sourceId !== source.id ||
      asset.parentSource?.assetId !== request.assetId ||
      !asset.parentSource.fileVersion ||
      !objectKeyWithinSource(source, asset.objectKey)
    ) {
      throw problem(409, "The registered clip is no longer available");
    }
    return { id: asset.id, name: asset.name };
  }
  const existing = registered(await ref.get());
  if (existing) return existing;
  const { asset: parent, job } = await getClip(firestore, source, request, now);
  if (
    job.id !== request.clipId ||
    jobScope(job) !== "clip" ||
    job.attemptId !== request.attemptId ||
    job.phase !== "ready" ||
    !(Date.parse(job.expiresAt) > now)
  ) {
    throw problem(409, "The selected clip changed, is unfinished, or has expired");
  }
  validateClipRange(job.inMs, job.outMs);
  const resultKey =
    jobFormat(job) === "original_copy" ? "original" : (EDITOR_FORMATS[jobFormat(job)]?.resultKey ?? "web");
  let output;
  try {
    output = validateClipOutput(job, { id: job.id, attemptId: job.attemptId, [resultKey]: job.output });
  } catch {
    throw problem(409, "The clip output is no longer available");
  }
  if (output.objectVersionId === "null" || output.sizeBytes > MAX_VIDEO_BYTES) {
    throw problem(409, "This clip output cannot be saved in the video library");
  }
  const fileVersion = sourceMediaFileVersion(job.sourceObjectVersionId);
  const name = `${parent.name.slice(0, 440).toWellFormed()} — Clip ${job.inMs / 1000}–${job.outMs / 1000}s`;
  const session = {
    id: job.attemptId,
    assetId,
    sourceId: source.id,
    actorUid: actor.uid,
    objectKey: objectKey(source, assetId, output.mimeType),
    mimeType: output.mimeType,
    originalName: `${name}${VIDEO_MIME_EXTENSIONS[output.mimeType]}`,
    sizeBytes: output.sizeBytes,
    parentSource: { sourceId: source.id, assetId: parent.id, fileVersion, inMs: job.inMs, outMs: job.outMs },
    metadata: { name, description: null, license: null, credit: null, tags: [], rightsStatus: "pending" },
  };
  const capacity = await readPreviewAdmission({ get: (item) => item.get() }, firestore, actor.uid);
  assertPreviewCapacity(capacity.actorPreviews, capacity.globalPreviews);
  // The render bucket expires these objects. Copy the exact output before indexing a library original.
  const head = await uploader.copyClip(source, session, output, {
    uploadId: job.registrationUploadId,
    claimUpload: (uploadId) =>
      firestore.runTransaction(async (tx) => {
        const current = (await tx.get(jobRef)).data();
        if (
          current?.attemptId !== job.attemptId ||
          current.phase !== "ready" ||
          !(Date.parse(current.expiresAt) > now)
        ) {
          throw problem(409, "The selected clip changed while it was being saved");
        }
        if (current.registrationUploadId) return current.registrationUploadId;
        tx.update(jobRef, { registrationUploadId: uploadId });
        return uploadId;
      }),
    clearUpload: (uploadId) =>
      firestore.runTransaction(async (tx) => {
        const current = (await tx.get(jobRef)).data();
        if (current?.attemptId === job.attemptId && current.registrationUploadId === uploadId) {
          tx.update(jobRef, { registrationUploadId: null });
        }
      }),
  });
  if (!head) return null;
  if (head.VersionId === "null") throw problem(409, "The saved video copy is unavailable");
  const asset = completedAsset(
    session,
    head,
    new Date(now).toISOString(),
    "The clip could not be saved. Save a new export of the range after this export expires, or change its export settings.",
  );
  return firestore.runTransaction(async (tx) => {
    const replay = registered(await tx.get(ref));
    if (replay) return replay;
    const { job: current } = await getClip(firestore, source, request, now, (clipRef) => tx.get(clipRef));
    if (
      current.phase !== "ready" ||
      current.attemptId !== job.attemptId ||
      current.output?.objectVersionId !== output.objectVersionId
    ) {
      throw problem(409, "The selected clip changed while it was being saved");
    }
    const previewJobs = firestore.collection(PREVIEW_JOBS);
    const [stats, { actorPreviews, globalPreviews, locks, lockSnapshots }] = await Promise.all([
      tx.get(firestore.collection("mediaSourceStats").doc(source.id)),
      readPreviewAdmission(tx, firestore, actor.uid),
    ]);
    assertPreviewCapacity(actorPreviews, globalPreviews);
    advancePreviewAdmissionLocks(tx, locks, lockSnapshots);
    const preview = { ...pendingPreview(asset, now), actorUid: actor.uid };
    tx.create(previewJobs.doc(preview.id), preview);
    createIndexedVideo(
      tx,
      firestore,
      { ...asset, rendition: renditionState(preview, "processing") },
      stats.data(),
      adminLogEntry({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: "media.clip.register",
        target: `mediaSourceAssets/${asset.id}`,
        before: null,
        after: { name: asset.name, parentSource: asset.parentSource },
      }),
    );
    return { id: asset.id, name: asset.name };
  });
}

function clipHandler(action, deps = {}) {
  let defaultOriginalStorage;
  let defaultUploader;
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      if (req.method !== "POST") {
        res.status(405).json({ error: "Method not allowed" });
        return;
      }
      validateBoundedJsonRequest(req, 4096);
      await (deps.verifyAppCheck ?? verifyAppCheckToken)(req.headers?.["x-firebase-appcheck"]);
      const actor = await (deps.requirePrincipal ?? requirePrincipal)(req);
      const request = parseClipRequest(req.body, action);
      const firestore = deps.firestore ?? db;
      const source = (deps.registry ?? runtimeRegistry)().get(request.sourceId);
      await (deps.authorize ?? authorizeMediaSource)({
        firestore,
        actor,
        source,
        operation: action === "register" ? "upload" : "browse",
      });
      if (action === "register") {
        const uploader = deps.uploader ?? (defaultUploader ??= createS3MediaUploader(runtimeAwsConfig()));
        const asset = await registerClip(firestore, source, request, actor, uploader);
        res.status(200).json(asset ? { success: true, asset } : { success: true, pending: true });
        return;
      }
      const getEditorExportsEnabled = deps.editorExportsEnabled ?? editorExportsEnabled;
      const getOriginalCopiesEnabled = deps.originalCopiesEnabled ?? originalCopiesEnabled;
      if (action === "request") {
        if (!(deps.config ?? clipConfig)()) throw problem(503, "Clip exports are not enabled");
        if (jobFormat(request) === "original_copy" && !getOriginalCopiesEnabled()) {
          throw problem(503, "Original-range extraction is not enabled");
        }
        if (!["web_mp4", "original_copy"].includes(jobFormat(request)) && !getEditorExportsEnabled()) {
          throw problem(503, "Editor exports are not enabled");
        }
        const originalStorage =
          deps.originalStorage ?? (defaultOriginalStorage ??= createOriginalStorage(runtimeAwsConfig()));
        const clip = await requestClip({ firestore, actor, source, request, originalStorage });
        res.status(200).json({ success: true, clip });
        return;
      }
      if (action === "get" && request.clipId === undefined) {
        const history = await recentClips(firestore, source, request, actor);
        res.status(200).json({ success: true, editorExportsEnabled: getEditorExportsEnabled(), ...history });
        return;
      }
      const { asset, job } = await getClip(firestore, source, request);
      if (action === "cancel") {
        const clip = await (deps.cancelClip ?? cancelClip)(firestore, source, request, actor);
        res.status(200).json({ success: true, clip });
        return;
      }
      if (action === "read") {
        const fileVersion = clipFileVersion(job);
        if (request.fileVersion !== undefined && request.fileVersion !== fileVersion) {
          throw problem(409, "The clip changed; request it again");
        }
        const access = await (deps.clipRead ?? clipRead)((deps.readConfig ?? runtimeAwsConfig)(), source, job);
        const current = (await getClip(firestore, source, request)).job;
        if (
          current.attemptId !== job.attemptId ||
          clipFileVersion(current) !== fileVersion ||
          clipSummary(current).state !== "ready"
        ) {
          throw problem(409, "The clip changed; request it again");
        }
        res.status(200).json({ success: true, access: { ...access, fileVersion } });
        return;
      }
      res.status(200).json({
        success: true,
        editorExportsEnabled: getEditorExportsEnabled(),
        clip: actorClipSummary(job, actor, asset),
      });
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : 500;
      const wait = error?.details === WAIT_FOR_TURN;
      if (action === "register" && status >= 500 && !wait)
        logger.warn("Clip registration failed", safeStorageDiagnostic(error));
      if (error?.reason) logger.warn("Clip request refused", { action, status, reason: error.reason });
      res.status(status).json({
        ...(wait ? WAIT_FOR_TURN : {}),
        error:
          status < 500 || wait
            ? error.message
            : action === "register"
              ? "The clip could not be saved to the video library. Try again."
              : "Clip export request failed",
        ...(status === 429 && error.code === "clip_export_quota" ? { code: error.code, quota: error.quota } : {}),
        ...(["original_archived", "original_restoring"].includes(error?.code) ? { code: error.code } : {}),
      });
    }
  };
}
function providerInput(job) {
  const fields = [
    "id",
    "attemptId",
    "kind",
    "scope",
    "format",
    "sourceId",
    "assetId",
    "sourceObjectKey",
    "sourceObjectVersionId",
    "sourceSizeBytes",
    "inputObjectKey",
    "inputObjectVersionId",
    "inputSizeBytes",
    "inMs",
    "outMs",
    "resolution",
    "quality",
    "frameRateMode",
  ];
  return Object.fromEntries(fields.flatMap((key) => (job[key] === undefined ? [] : [[key, job[key]]])));
}
// Nobody can use or repeat an export in "needs_reconciliation", and an original-range copy keeps the one
// place of all staff. So each one is asked about again until the workflow says how it ended (#2350). The time below is only the pace of the questions; it decides nothing.
const UNCONFIRMED_CHECK_MS = 15 * 60 * 1000;
async function unconfirmedExports(firestore, now) {
  const rows = await firestore.collection(CLIP_JOBS).where("phase", "==", "needs_reconciliation").get();
  return rows.docs.filter((row) => (row.data().leaseUntil ?? 0) <= now);
}
async function settledExport(aws, config, job, now) {
  let result;
  try {
    result = await aws.send(new DescribeExecutionCommand({ executionArn: executionArn(config.workflowArn, job) }));
  } catch (error) {
    if (error.name !== "ExecutionDoesNotExist") throw error;
    // The start never arrived, or the end is so old that the service forgot it. Nothing runs.
    return { phase: "failed", active: false, retryable: true, errorCode: "conversion_failed" };
  }
  if (result.status === "SUCCEEDED") {
    try {
      const output = validateClipOutput(job, JSON.parse(result.output ?? "null"));
      return { phase: "ready", active: false, output, failures: 0, errorCode: null };
    } catch {
      return { phase: "failed", active: false, retryable: true, errorCode: "conversion_failed" };
    }
  }
  if (!["FAILED", "TIMED_OUT", "ABORTED"].includes(result.status)) return null;
  const ended = { phase: "failed", active: false, ...workflowFailure(result, job, now) };
  return ended.phase === "needs_reconciliation" ? null : ended;
}
async function settleUnconfirmedExport({ firestore, aws, config, now, snapshot }) {
  const job = snapshot.data();
  let changes = null;
  try {
    changes = await settledExport(aws, config, job, now());
  } catch (error) {
    logger.warn("Video export is still unconfirmed", { clipId: job.id, error: error.name });
  }
  await firestore.runTransaction(async (tx) => {
    const current = (await tx.get(snapshot.ref)).data();
    if (current?.phase !== "needs_reconciliation" || current.attemptId !== job.attemptId) return;
    if (!changes) {
      tx.update(snapshot.ref, { leaseUntil: now() + UNCONFIRMED_CHECK_MS });
      return;
    }
    const row = await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId));
    const asset = row.exists ? parseSourceMediaAsset(row.id, row.data()) : null;
    // A finished file stays good when only the viewing copy changed in between.
    const sameSource = changes.phase === "ready" ? sameClipOriginal : sameClipSource;
    const ended = sameSource(asset, job)
      ? changes
      : { phase: "failed", active: false, retryable: false, errorCode: "source_unavailable" };
    tx.update(snapshot.ref, {
      ...processingChanges(current, ended, now()),
      completedAt: new Date(now()).toISOString(),
      leaseUntil: 0,
      leaseOwner: null,
      purgeAt: new Date(now() + 30 * 86400 * 1000),
    });
  });
}
function neverDispatched(job) {
  return job.phase === "pending" && !job.leaseOwner && !job.executionArn && (job.failures ?? 0) === 0;
}
/** The exports of one person that may start now: the oldest ones, up to the places that are free. */
async function nextExports(firestore, requestedBy) {
  const { docs } = await firestore
    .collection(CLIP_JOBS)
    .where("requestedBy", "==", requestedBy)
    .where("active", "==", true)
    .get();
  const waiting = docs
    .filter((document) => neverDispatched(document.data()))
    .sort((left, right) => Date.parse(left.data().requestedAt) - Date.parse(right.data().requestedAt));
  const free = Math.max(0, USER_STARTED_EXPORTS - (docs.length - waiting.length));
  return new Set(waiting.slice(0, free).map(({ id }) => id));
}
async function processClipTick({
  firestore = db,
  config = clipConfig(),
  client,
  originalClient,
  now = Date.now,
  assertBillingEnabledFn = assertBillingEnabled,
} = {}) {
  if (!config) return;
  const cursorRef = firestore.collection("system").doc("videoClipScheduler");
  const { after, afterLeaseUntil } = (await cursorRef.get()).data() ?? {};
  const query = firestore
    .collection(CLIP_JOBS)
    .where("active", "==", true)
    .where("leaseUntil", "<=", now())
    .orderBy("leaseUntil")
    .orderBy("__name__")
    .limit(CLIP_TICK_PAGE_SIZE);
  const hasCursor = after && Number.isFinite(afterLeaseUntil);
  let snapshots = await (hasCursor ? query.startAfter(afterLeaseUntil, after) : query).get();
  if (hasCursor && snapshots.docs.length === 0) snapshots = await query.get();
  const unconfirmed = await unconfirmedExports(firestore, now());
  if (snapshots.docs.length === 0 && unconfirmed.length === 0) return;
  const aws =
    client ??
    new SFNClient(
      cloudClientConfig({
        region: config.region,
        credentials: createAwsRoleCredentialProvider({
          roleArn: config.controlRoleArn,
          audience: config.audience,
          region: config.region,
        }),
      }),
    );
  const originalStorage = createOriginalStorage(config, { client: originalClient });
  // Stop leasing well inside the 240-second timeout; the next tick resumes after the last visited job.
  const deadline = now() + 180000;
  for (const snapshot of unconfirmed) {
    if (now() > deadline) break;
    await settleUnconfirmedExport({ firestore, aws, config, now, snapshot });
  }
  const next = new Map();
  let skipped = null;
  for (const snapshot of snapshots.docs) {
    if (now() > deadline) break;
    const listed = snapshot.data();
    if (neverDispatched(listed)) {
      if (!next.has(listed.requestedBy)) next.set(listed.requestedBy, await nextExports(firestore, listed.requestedBy));
      if (!next.get(listed.requestedBy).has(snapshot.id)) {
        skipped = { after: snapshot.id, afterLeaseUntil: listed.leaseUntil };
        continue;
      }
    }
    skipped = null;
    const owner = randomUUID();
    const job = await firestore.runTransaction(async (tx) => {
      const current = (await tx.get(snapshot.ref)).data();
      // Save the query position before provider work so a timeout does not pin the scan.
      tx.set(cursorRef, { after: snapshot.id, afterLeaseUntil: snapshot.data().leaseUntil });
      if (!current?.active || current.leaseUntil > now()) return null;
      tx.update(snapshot.ref, {
        leaseUntil: now() + 300000,
        leaseOwner: owner,
        // The storage deletes the file seven days after it is made, so the days count from the start, not from the request.
        ...(neverDispatched(current)
          ? { dispatchedAt: new Date(now()).toISOString(), expiresAt: new Date(now() + CLIP_TTL_MS).toISOString() }
          : {}),
      });
      return current;
    });
    if (!job) continue;
    let dispatchAttempted = false;
    const save = async (changes, clearLeaseOwner = false) =>
      firestore.runTransaction(async (tx) => {
        const current = (await tx.get(snapshot.ref)).data();
        const snap = await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId));
        const asset = snap.exists ? parseSourceMediaAsset(snap.id, snap.data()) : null;
        if (current?.attemptId !== job.attemptId || current.leaseOwner !== owner) return false;
        const matches = sameClipSource(asset, job);
        if (!matches) {
          const originalMayBeRunning =
            jobFormat(current) === "original_copy" &&
            (dispatchAttempted ||
              current.phase === "running" ||
              current.executionArn ||
              job.leaseOwner ||
              (job.failures ?? 0) > 0);
          changes = {
            phase: originalMayBeRunning ? "needs_reconciliation" : "failed",
            active: false,
            retryable: false,
            errorCode: originalMayBeRunning ? "processing_unconfirmed" : "source_unavailable",
          };
        }
        const completed = changes.active === false && ["ready", "failed", "cancelled"].includes(changes.phase);
        tx.update(snapshot.ref, {
          ...processingChanges(current, changes, now()),
          leaseUntil: 0,
          ...(completed ? { purgeAt: new Date(now() + 30 * 86400 * 1000) } : {}),
          ...(clearLeaseOwner ? { leaseOwner: null } : {}),
        });
        return matches;
      });
    try {
      await getClip(firestore, config.source, { assetId: job.assetId, clipId: job.id });
      // The workflow stops by itself after 48 hours. An export that waits to start has no time limit. One that may have
      // started must not start again later: the provider forgets its name, and the conversion is paid twice.
      const age = now() - Date.parse(job.startedAt ?? job.dispatchedAt ?? job.requestedAt);
      if (!neverDispatched(job) && !(age <= 49 * 60 * 60 * 1000)) {
        await save(
          { phase: "needs_reconciliation", active: false, retryable: false, errorCode: "processing_timeout" },
          true,
        );
        continue;
      }
      const arn = executionArn(config.workflowArn, job);
      if (job.phase === "pending") {
        const knownNeverDispatched = neverDispatched(job);
        try {
          await assertBillingEnabledFn(firestore);
        } catch {
          await save({ errorCode: "billing_unavailable" }, knownNeverDispatched);
          continue;
        }
        if (knownNeverDispatched && jobFormat(job) !== "web_mp4") {
          try {
            assertOriginalReadable(
              await originalStorage.head(config.source, {
                objectKey: job.sourceObjectKey,
                objectVersionId: job.sourceObjectVersionId,
                sizeBytes: job.sourceSizeBytes,
              }),
            );
          } catch (error) {
            if (["original_archived", "original_restoring"].includes(error?.code)) {
              await save({ phase: "failed", active: false, retryable: true, errorCode: "original_archived" }, true);
            } else if ([404, 409].includes(error?.status)) {
              await save({ phase: "failed", active: false, retryable: false, errorCode: "source_unavailable" }, true);
            } else {
              logger.warn("Original export check failed", { clipId: job.id, ...safeStorageDiagnostic(error) });
              await save({ errorCode: "original_check_failed" }, true);
            }
            continue;
          }
        }
        dispatchAttempted = true;
        try {
          await aws.send(
            new StartExecutionCommand({
              stateMachineArn: config.workflowArn,
              name: executionName(job),
              input: JSON.stringify(providerInput(job)),
            }),
          );
        } catch (error) {
          if (error.name !== "ExecutionAlreadyExists") throw error;
        }
        await save(
          {
            phase: "running",
            processingStage: "processing",
            executionArn: arn,
            startedAt: job.startedAt ?? new Date(now()).toISOString(),
            failures: 0,
            errorCode: null,
          },
          true,
        );
      } else {
        if (job.executionArn !== arn) throw new Error("clip_execution_mismatch");
        const result = await aws.send(new DescribeExecutionCommand({ executionArn: arn }));
        if (["RUNNING", "PENDING_REDRIVE"].includes(result.status)) {
          await save({ failures: 0 }, true);
          continue;
        }
        if (result.status === "SUCCEEDED") {
          const output = validateClipOutput(job, JSON.parse(result.output ?? "null"));
          await save({ phase: "ready", active: false, output, failures: 0 }, true);
        } else if (["FAILED", "TIMED_OUT", "ABORTED"].includes(result.status)) {
          await save({ phase: "failed", active: false, ...workflowFailure(result, job, now()) }, true);
        } else throw new Error("clip_execution_status_unknown");
      }
    } catch {
      const failures = (job.failures ?? 0) + 1;
      await save({
        failures,
        ...(failures >= 5
          ? { phase: "needs_reconciliation", active: false, retryable: false, errorCode: "processing_unconfirmed" }
          : {}),
      });
    }
  }
  if (skipped) await cursorRef.set(skipped);
}
const options = { cors: true, timeoutSeconds: 60, maxInstances: 10, serviceAccount: FUNCTION_SERVICE_ACCOUNT };
const cmsRequestVideoClip = cmsOnRequest(options, clipHandler("request"));
const cmsGetVideoClip = cmsOnRequest(options, clipHandler("get"));
const cmsCreateVideoClipRead = cmsOnRequest(options, clipHandler("read"));
const cmsCancelVideoClip = cmsOnRequest(options, clipHandler("cancel"));
const cmsRegisterVideoClip = cmsOnRequest({ ...options, timeoutSeconds: 120 }, clipHandler("register"));
const onVideoClipTick = onSchedule(
  {
    schedule: "every 1 minutes",
    region: "us-central1",
    timeoutSeconds: 240,
    memory: "256MiB",
    maxInstances: 1,
    concurrency: 1,
    serviceAccount: FUNCTION_SERVICE_ACCOUNT,
  },
  () => processClipTick(),
);
module.exports = {
  USER_WEB_CLIPS_PER_DAY,
  GLOBAL_WEB_CLIPS_PER_DAY,
  USER_STARTED_EXPORTS,
  cmsRequestVideoClip,
  cmsGetVideoClip,
  cmsCreateVideoClipRead,
  cmsCancelVideoClip,
  onVideoClipTick,
  cmsRegisterVideoClip,
  requestClip,
  getClip,
  recentClips,
  cancelClip,
  clipRead,
  clipHandler,
  processClipTick,
  providerInput,
};

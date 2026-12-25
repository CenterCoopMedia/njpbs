"use strict";

// The states of a video upload, and who ends each one (#2340):
// - active: parts can be sent. After its time limit the sweep cancels it, or does the last step if a person asked for it.
// - completing: the last step runs, or it stopped. It keeps a viewing-copy place, so it must never
//   stay. The sweep does the last step again. That is safe beside a request that still runs it:
//   both end with the same file and the same library row. So no clock decides if that request died.
// - canceling: a cancellation started. The sweep finishes it.
// - completed and canceled: the end. Both give the viewing-copy place back.
// A finished new video wins over a cancellation: it is saved. A finished replacement file does not
// replace the current video after a cancellation; it is only recorded for the normal file cleanup.

const { enqueueVideoSearchShard } = require("./lib/video-search-outbox");

const { PREVIEW_JOBS, pendingPreview, renditionState } = require("./lib/video-preview-job");

const { randomUUID } = require("node:crypto");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { isDeepStrictEqual } = require("node:util");
const logger = require("firebase-functions/logger");
const { WAIT_FOR_TURN } = require("./lib/wait-for-turn");
const { cmsOnRequest } = require("./lib/cms-edge");
const { db } = require("./lib/firebase");
const { requirePrincipal, verifyAppCheckToken } = require("./lib/auth");
const { AUDIT_COLLECTIONS, adminLogEntry } = require("./lib/audit");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { can, hasCapability } = require("./lib/rbac");
const { presentSourceMediaAsset } = require("./lib/source-media-uploader");
const { authorizeMediaSource, objectKeyWithinSource } = require("./lib/media-sources");
const {
  normalizeSourceMediaNameSort,
  parseSourceMediaAsset,
  sourceMediaAssetDetail,
} = require("./lib/source-media-contract");
const {
  VIDEO_MIME_EXTENSIONS,
  choosePartSize,
  expectedPartSize,
  parseDeleteSourceMediaRequest,
  parseMetadataUpdateRequest,
  parseSessionRequest,
  parseStoppedUploadRequest,
  parseSignUploadPartsRequest,
  parseStartUploadRequest,
} = require("./lib/source-media-upload-contract");
const { PART_URL_TTL_SECONDS, compositeSha256, createS3MediaUploader } = require("./lib/s3-media-upload");
const { MediaCollectionRejection, placeUploadedVideo, requireActiveUploadCollection } = require("./media-collections");
const { FUNCTION_SERVICE_ACCOUNT, runtimeAwsConfig, runtimeRegistry } = require("./source-media");

const { WRITE_SECRETS } = require("./lib/private-video-runtime");

const KIB = 1024;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const COLLECTION = "mediaSourceUploads";
const ABANDONED_UPLOAD_PAGE = 50;
// Signing stops at expiry, but a part URL signed just before it stays valid for
// PART_URL_TTL_SECONDS and a part (64 MiB at most) can still be in flight after
// that. S3 can keep a part that lands after the abort, so the sweep waits until
// no signed part request can still be running.
const ABANDONED_UPLOAD_GRACE_MS = PART_URL_TTL_SECONDS * 1000 + 45 * 60 * 1000;
const PREVIEW_ADMISSION_LOCKS = "mediaSourcePreviewAdmissionLocks";
const MAX_ACTIVE_PREVIEWS_PER_ACTOR = 2;
const MAX_ACTIVE_PREVIEWS_GLOBAL = 20;

function previewHoldId(sessionId) {
  return `hold-${sessionId}`;
}

function assertPreviewCapacity(actorPreviews, globalPreviews) {
  if (actorPreviews.size >= MAX_ACTIVE_PREVIEWS_PER_ACTOR) {
    throw new SourceUploadError(
      429,
      "Your other videos are still being processed. Try again in a few minutes.",
      WAIT_FOR_TURN,
    );
  }
  if (globalPreviews.size >= MAX_ACTIVE_PREVIEWS_GLOBAL) {
    throw new SourceUploadError(503, "Many videos are being processed now. Try again in a few minutes.", WAIT_FOR_TURN);
  }
}

function previewAdmissionLocks(firestore, actorUid) {
  const locks = firestore.collection(PREVIEW_ADMISSION_LOCKS);
  return [locks.doc("global"), locks.doc(`actor-${encodeURIComponent(actorUid)}`)];
}

function advancePreviewAdmissionLocks(transaction, refs, snapshots) {
  refs.forEach((ref, index) =>
    transaction.set(ref, {
      revision: (snapshots[index].data()?.revision ?? 0) + 1,
    }),
  );
}

async function readPreviewAdmission(transaction, firestore, actorUid) {
  const jobs = firestore.collection(PREVIEW_JOBS);
  const locks = previewAdmissionLocks(firestore, actorUid);
  const [actorPreviews, globalPreviews, ...lockSnapshots] = await Promise.all([
    transaction.get(
      jobs.where("actorUid", "==", actorUid).where("active", "==", true).limit(MAX_ACTIVE_PREVIEWS_PER_ACTOR),
    ),
    transaction.get(jobs.where("active", "==", true).limit(MAX_ACTIVE_PREVIEWS_GLOBAL)),
    ...locks.map((lock) => transaction.get(lock)),
  ]);
  return { actorPreviews, globalPreviews, locks, lockSnapshots };
}

async function reservePreviewAdmission(transaction, firestore, session) {
  if (session.sourceId !== "video-library") return;
  const previewJobs = firestore.collection(PREVIEW_JOBS);
  const holdRef = previewJobs.doc(previewHoldId(session.id));
  const [holdSnapshot, { actorPreviews, globalPreviews, locks, lockSnapshots }] = await Promise.all([
    transaction.get(holdRef),
    readPreviewAdmission(transaction, firestore, session.actorUid),
  ]);
  if (holdSnapshot.exists && holdSnapshot.data()?.active === true) return;
  assertPreviewCapacity(actorPreviews, globalPreviews);
  advancePreviewAdmissionLocks(transaction, locks, lockSnapshots);
  transaction.set(holdRef, {
    active: true,
    actorUid: session.actorUid,
    phase: "reserved",
    sessionId: session.id,
  });
}

async function releasePreviewReservation(firestore, session, { reopen = true } = {}) {
  if (session.sourceId !== "video-library") return;
  const sessionRef = firestore.collection(COLLECTION).doc(session.id);
  const holdRef = firestore.collection(PREVIEW_JOBS).doc(previewHoldId(session.id));
  await firestore.runTransaction(async (transaction) => {
    const [sessionSnapshot, holdSnapshot] = await Promise.all([transaction.get(sessionRef), transaction.get(holdRef)]);
    const current = sessionSnapshot.exists ? validSession(sessionSnapshot.id, sessionSnapshot.data()) : null;
    if (holdSnapshot.exists && holdSnapshot.data()?.active === true) {
      transaction.update(holdRef, { active: false, phase: "released" });
    }
    if (reopen && current?.status === "completing") {
      transaction.update(sessionRef, {
        status: "active",
        version: current.version + 1,
      });
    }
  });
}

// Staff read the message in the upload list and beside Replace file, so it names no button that only one of them has.
// The technical reason goes only to the log.
const UPLOAD_GONE = "This upload is no longer available. Upload the video again.";
const UPLOAD_CHANGED = "This upload changed. Try again.";
const UPLOAD_INCOMPLETE = "Part of this video did not upload. Try again.";
const UPLOAD_DAMAGED = "This video did not upload correctly. Upload the video again.";

class SourceUploadError extends Error {
  constructor(status, message, details = {}, reason = undefined) {
    super(message);
    this.reason = reason;
    this.name = "SourceUploadError";
    this.status = status;
    this.details = details;
  }
}

function objectKey(source, assetId, mimeType) {
  const prefix = source.prefix && !source.prefix.endsWith("/") ? `${source.prefix}/` : source.prefix;
  return `${prefix}objects/${assetId}${VIDEO_MIME_EXTENSIONS[mimeType]}`;
}

function publicUpload(session, completedParts = []) {
  return {
    sessionId: session.id,
    assetId: session.assetId,
    sourceId: session.sourceId,
    originalName: session.originalName,
    mimeType: session.mimeType,
    sizeBytes: session.sizeBytes,
    lastModified: session.lastModified,
    partSize: session.partSize,
    totalParts: session.totalParts,
    completedParts,
    expiresAt: session.expiresAt,
    version: session.version,
  };
}

function validSession(id, data) {
  return data &&
    typeof data === "object" &&
    data.id === id &&
    typeof data.actorUid === "string" &&
    typeof data.sourceId === "string" &&
    typeof data.assetId === "string" &&
    typeof data.objectKey === "string" &&
    typeof data.s3UploadId === "string" &&
    Number.isSafeInteger(data.version) &&
    ["active", "canceling", "completing", "completed", "canceled"].includes(data.status)
    ? data
    : null;
}

async function loadSession(firestore, sessionId) {
  const snapshot = await firestore.collection(COLLECTION).doc(sessionId).get();
  const session = snapshot.exists ? validSession(snapshot.id, snapshot.data()) : null;
  if (!session) throw new SourceUploadError(404, UPLOAD_GONE, {}, "Upload session not found");
  return session;
}

function requireOwnedSession(
  session,
  actor,
  request,
  { checkExpiry = true, checkVersion = true, nowMs = Date.now() } = {},
) {
  if (!session) {
    throw new SourceUploadError(409, UPLOAD_CHANGED, {}, "Upload session changed; resume it and try again");
  }
  if (session.actorUid !== actor.uid || session.sourceId !== request.sourceId) {
    throw new SourceUploadError(404, UPLOAD_GONE, {}, "Upload session not found");
  }
  if (session.replacement && !can(actor.principal, "media.video.manage", {})) {
    throw new SourceUploadError(403, "You do not have permission to replace video files");
  }
  if (checkVersion && session.version !== request.version) {
    // The browser loses the current version when the answer to its last request is lost.
    const details = { version: session.version };
    throw new SourceUploadError(409, UPLOAD_CHANGED, details, "Upload session changed; resume it and try again");
  }
  if (checkExpiry && Date.parse(session.expiresAt) <= nowMs && session.status !== "completed") {
    throw new SourceUploadError(410, UPLOAD_GONE, {}, "Upload session expired");
  }
}

function currentTime(nowFn) {
  const now = nowFn();
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error("Upload clock returned an invalid timestamp");
  return { now, nowMs };
}

function requireActiveSession(session) {
  if (session.status !== "active") {
    throw new SourceUploadError(409, UPLOAD_CHANGED, {}, "Upload session is not ready for more parts");
  }
}

function validatePartWindow(session, parts) {
  for (const part of parts) {
    if (part.partNumber > session.totalParts) {
      throw new SourceUploadError(400, UPLOAD_DAMAGED, {}, "Part number exceeds this upload");
    }
    const expected = expectedPartSize(session.sizeBytes, session.partSize, part.partNumber, session.totalParts);
    if (part.sizeBytes !== expected) {
      throw new SourceUploadError(400, UPLOAD_DAMAGED, {}, "Part size does not match this upload");
    }
  }
}

function verifiedCompletedParts(session, parts) {
  if (parts.length !== session.totalParts) {
    throw new SourceUploadError(409, UPLOAD_INCOMPLETE, {}, "Upload still has incomplete parts");
  }
  return parts
    .sort((left, right) => left.partNumber - right.partNumber)
    .map((part, index) => {
      const partNumber = index + 1;
      const signed = session.signedParts?.[partNumber];
      const size = expectedPartSize(session.sizeBytes, session.partSize, partNumber, session.totalParts);
      if (
        part.partNumber !== partNumber ||
        part.sizeBytes !== size ||
        typeof part.etag !== "string" ||
        !part.etag ||
        part.checksumSha256 !== signed?.checksumSha256 ||
        signed?.sizeBytes !== size
      ) {
        throw new SourceUploadError(409, UPLOAD_DAMAGED, {}, "Uploaded parts do not match the signed manifest");
      }
      return part;
    });
}

function signedManifestChecksum(session) {
  const parts = [];
  for (let partNumber = 1; partNumber <= session.totalParts; partNumber += 1) {
    const part = session.signedParts?.[partNumber];
    const size = expectedPartSize(session.sizeBytes, session.partSize, partNumber, session.totalParts);
    if (part?.partNumber !== partNumber || part.sizeBytes !== size || typeof part.checksumSha256 !== "string") {
      throw new SourceUploadError(409, UPLOAD_INCOMPLETE, {}, "Upload checksum manifest is incomplete");
    }
    parts.push(part);
  }
  return compositeSha256(parts);
}

function browserPreview(mimeType) {
  return ["video/mp4", "video/webm", "video/mpeg"].includes(mimeType) ? "browser" : "download_only";
}

function auditMetadata(asset) {
  return {
    sourceId: asset.sourceId,
    name: asset.name,
    originalName: asset.originalName,
    description: asset.description,
    steward: asset.steward ?? null,
    metadataUpdateRequested: asset.metadataUpdateRequested === true,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    preview: asset.preview,
    license: asset.license,
    credit: asset.credit,
    shootLocation: asset.shootLocation ?? null,
    tags: asset.tags,
    markers: asset.markers ?? [],
    parentSource: asset.parentSource ?? null,
    rightsStatus: asset.rightsStatus,
    version: asset.version,
  };
}

// `damaged` tells staff what to do: a saved clip and a public submission have no upload to repeat.
function completedAsset(session, head, now, damaged = UPLOAD_DAMAGED) {
  const versionId = head.VersionId;
  if (
    typeof versionId !== "string" ||
    !versionId ||
    head.ContentLength !== session.sizeBytes ||
    head.Metadata?.["boardwalk-session"] !== session.id ||
    head.Metadata?.["boardwalk-asset"] !== session.assetId
  ) {
    throw new SourceUploadError(409, damaged, {}, "Completed object does not match its upload session");
  }
  return {
    id: session.assetId,
    sourceId: session.sourceId,
    lifecycle: "active",
    name: session.metadata.name,
    originalName: session.originalName,
    description: session.metadata.description,
    metadataUpdateRequested: session.metadata.metadataUpdateRequested === true,
    nameSort: normalizeSourceMediaNameSort(session.metadata.name),
    updatedAtSort: now,
    mimeType: session.mimeType,
    kind: "video",
    sizeBytes: session.sizeBytes,
    preview: browserPreview(session.mimeType),
    license: session.metadata.license,
    credit: session.metadata.credit,
    ...(session.metadata.shootLocation ? { shootLocation: session.metadata.shootLocation } : {}),
    tags: session.metadata.tags,
    markers: session.metadata.markers ?? [],
    parentSource: session.parentSource ?? null,
    rightsStatus: session.metadata.rightsStatus,
    version: 1,
    createdAt: now,
    createdBy: session.actorUid,
    updatedAt: now,
    updatedBy: session.actorUid,
    objectKey: session.objectKey,
    objectVersionId: versionId,
    checksumSha256: head.ChecksumSHA256 ?? null,
  };
}

function verifiedAsset(session, head, now) {
  if (head.ChecksumSHA256 !== signedManifestChecksum(session)) {
    throw new SourceUploadError(409, UPLOAD_DAMAGED, {}, "Completed object checksum does not match its parts");
  }
  return completedAsset(session, head, now);
}

function createIndexedVideo(transaction, firestore, asset, stats, auditEntry) {
  const assetRef = firestore.collection("mediaSourceAssets").doc(asset.id);
  transaction.create(assetRef, asset);
  enqueueVideoSearchShard(transaction, firestore, asset.id, asset.sourceId);
  transaction.create(firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(), auditEntry);
  if (stats?.exact === true && Number.isSafeInteger(stats.activeCount)) {
    transaction.update(firestore.collection("mediaSourceStats").doc(asset.sourceId), {
      activeCount: stats.activeCount + 1,
      updatedAt: asset.updatedAt,
    });
  }
}

async function storeCompletedAsset(
  firestore,
  session,
  asset,
  actor = { uid: session.actorUid },
  adminLogEntryFn = adminLogEntry,
) {
  const sessionRef = firestore.collection(COLLECTION).doc(session.id);
  if (session.replacement) {
    // A failed last step gave the place back, and a replacement without one is refused for good.
    // Without a free place this throws, and the finished file waits for the next try.
    await firestore.runTransaction(async (transaction) => {
      const current = (await transaction.get(sessionRef)).data();
      if (current?.status === "completing") await reservePreviewAdmission(transaction, firestore, session);
    });
    return require("./lib/source-video-replacement").storeReplacementCandidate({
      firestore,
      session,
      candidate: asset,
      actor,
      audit: adminLogEntryFn,
    });
  }
  const assetRef = firestore.collection("mediaSourceAssets").doc(asset.id);
  const statsRef = firestore.collection("mediaSourceStats").doc(asset.sourceId);
  return firestore.runTransaction(async (transaction) => {
    const previewJobs = firestore.collection(PREVIEW_JOBS);
    const holdRef = previewJobs.doc(previewHoldId(session.id));
    const [
      currentSessionSnapshot,
      existingAssetSnapshot,
      statsSnapshot,
      holdSnapshot,
      { actorPreviews, globalPreviews, locks, lockSnapshots },
    ] = await Promise.all([
      transaction.get(sessionRef),
      transaction.get(assetRef),
      transaction.get(statsRef),
      transaction.get(holdRef),
      readPreviewAdmission(transaction, firestore, session.actorUid),
    ]);
    const current = currentSessionSnapshot.exists
      ? validSession(currentSessionSnapshot.id, currentSessionSnapshot.data())
      : null;
    if (!current || current.actorUid !== session.actorUid) {
      throw new SourceUploadError(409, UPLOAD_CHANGED, {}, "Upload session changed");
    }
    let collectionPlacement = current.assetSummary?.collectionPlacement;
    if (existingAssetSnapshot.exists) {
      const existing = parseSourceMediaAsset(asset.id, existingAssetSnapshot.data());
      if (!existing || existing.objectKey !== asset.objectKey || existing.objectVersionId !== asset.objectVersionId) {
        throw new SourceUploadError(409, UPLOAD_DAMAGED, {}, "Asset id is already in use");
      }
    } else {
      if (current.collectionId) {
        try {
          await placeUploadedVideo(transaction, firestore, actor, current.collectionId, {
            backend: "s3",
            sourceId: asset.sourceId,
            id: asset.id,
          });
          collectionPlacement = "added";
        } catch (error) {
          if (!(error instanceof MediaCollectionRejection)) throw error;
          // An archived or inaccessible destination must not strand verified video bytes.
          collectionPlacement = "unavailable";
        }
      }
      if (asset.sourceId === "video-library") {
        const holdActive = holdSnapshot.exists && holdSnapshot.data()?.active === true;
        if (!holdActive) {
          assertPreviewCapacity(actorPreviews, globalPreviews);
          advancePreviewAdmissionLocks(transaction, locks, lockSnapshots);
        }
        const job = { ...pendingPreview(asset), actorUid: session.actorUid };
        asset = { ...asset, rendition: renditionState(job, "processing") };
        transaction.create(firestore.collection(PREVIEW_JOBS).doc(job.id), job);
      }
      createIndexedVideo(
        transaction,
        firestore,
        asset,
        statsSnapshot.data(),
        adminLogEntryFn({
          actorUid: actor.uid,
          actorEmail: actor.email ?? null,
          action: "media.upload",
          target: `mediaSourceAssets/${asset.id}`,
          before: null,
          after: auditMetadata(asset),
        }),
      );
    }
    if (holdSnapshot.exists && holdSnapshot.data()?.active === true) {
      transaction.update(holdRef, { active: false, phase: "consumed" });
    }
    const detail = sourceMediaAssetDetail(
      existingAssetSnapshot.exists
        ? parseSourceMediaAsset(asset.id, existingAssetSnapshot.data())
        : parseSourceMediaAsset(asset.id, asset),
    );
    const summary = { ...detail, ...(collectionPlacement ? { collectionPlacement } : {}) };
    transaction.set(
      sessionRef,
      {
        status: "completed",
        version: current.status === "completed" ? current.version : current.version + 1,
        completedAt: asset.updatedAt,
        assetSummary: summary,
      },
      { merge: true },
    );
    return summary;
  });
}

function makeHandler({ maxBytes, parse, operation, run, usesUploader = true }, deps = {}) {
  const firestore = deps.firestore ?? db;
  const requirePrincipalFn = deps.requirePrincipalFn ?? requirePrincipal;
  const verifyAppCheckFn = deps.verifyAppCheckFn ?? verifyAppCheckToken;
  const registryFn = deps.registryFn ?? runtimeRegistry;
  const authorizeFn = deps.authorizeFn ?? authorizeMediaSource;
  const adminLogEntryFn = deps.adminLogEntryFn ?? adminLogEntry;
  let defaultUploader;
  function uploaderForRequest() {
    defaultUploader ??= createS3MediaUploader(runtimeAwsConfig());
    return deps.uploader ?? defaultUploader;
  }
  const log = deps.log ?? logger;
  const nowFn = deps.nowFn ?? (() => new Date().toISOString());
  const uuidFn = deps.uuidFn ?? randomUUID;
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }
    let actor;
    try {
      validateBoundedJsonRequest(req, maxBytes);
      const request = parse(req.body);
      await verifyAppCheckFn(req.headers?.["x-firebase-appcheck"]);
      actor = await requirePrincipalFn(req);
      const source = registryFn().get(request.sourceId);
      await authorizeFn({ firestore, actor, source, operation });
      if (request.replacement || request.sessionId) {
        const session = request.sessionId ? await loadSession(firestore, request.sessionId) : null;
        if (request.replacement || session?.replacement) {
          require("./lib/source-video-replacement").requireReplacePermission(actor, source);
          if (
            request.replacement &&
            !(deps.replacementEnabledFn ?? require("./lib/media-source-runtime").videoReplacementRuntimeConfig)()
              .enabled
          ) {
            throw new SourceUploadError(503, "Video replacement is not turned on. The current video is unchanged.", {
              code: "replacement_unavailable",
            });
          }
        }
      }
      const result = await run({
        actor,
        adminLogEntryFn,
        firestore,
        nowFn,
        request,
        source,
        uploader: usesUploader ? uploaderForRequest() : undefined,
        uuidFn,
      });
      const canViewUsers = hasCapability(actor?.principal, "users.view");
      if (result?.asset) {
        result.asset = await presentSourceMediaAsset(firestore, result.asset, canViewUsers);
      }
      res.status(200).json({ success: true, ...result });
    } catch (error) {
      if (res.headersSent) return;
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status >= 500 && error?.details !== WAIT_FOR_TURN) log.error("Source media upload request failed", error);
      if (error?.reason) log.warn("Source media upload refused", { operation, status, reason: error.reason });
      const details = { ...(error?.details ?? {}) };
      if (details.current) {
        details.current = await presentSourceMediaAsset(
          firestore,
          details.current,
          hasCapability(actor?.principal, "users.view"),
        );
      }
      res.status(status).json({
        error: Number.isInteger(error?.status) ? error.message : "The server could not finish this request. Try again.",
        ...details,
      });
    }
  };
}

function replayStartedUpload(session, actor, request) {
  if (session.actorUid !== actor.uid || session.sourceId !== request.sourceId) {
    throw new SourceUploadError(404, UPLOAD_GONE, {}, "Upload session not found");
  }
  if (
    session.originalName !== request.originalName ||
    session.mimeType !== request.mimeType ||
    session.sizeBytes !== request.sizeBytes ||
    session.lastModified !== request.lastModified ||
    !isDeepStrictEqual(session.metadata, request.metadata) ||
    session.collectionId !== request.collectionId ||
    !isDeepStrictEqual(session.replacement ?? null, request.replacement ?? null) ||
    !isDeepStrictEqual(session.parentSource ?? null, request.parentSource ?? null)
  ) {
    throw new SourceUploadError(
      409,
      "This upload already started with another file or other details. Upload the video again.",
    );
  }
  return { upload: publicUpload(session) };
}

async function assertUploadDestination(firestore, actor, collectionId, transaction) {
  try {
    await requireActiveUploadCollection(firestore, actor, collectionId, (ref) => transaction.get(ref));
  } catch (error) {
    if (!(error instanceof MediaCollectionRejection)) throw error;
    throw new SourceUploadError(
      404,
      "This upload destination is unavailable. Choose another collection or upload without one.",
      { code: "upload_collection_unavailable" },
    );
  }
}

async function startUpload({ actor, firestore, nowFn, request, source, uploader, uuidFn }) {
  // Upload authorization already grants read access to this same shared source.
  if (request.parentSource) {
    const parentRef = firestore.collection("mediaSourceAssets").doc(request.parentSource.assetId);
    const snapshot = await parentRef.get();
    const parent = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
    if (
      !parent ||
      source.id !== "video-library" ||
      parent.sourceId !== source.id ||
      !objectKeyWithinSource(source, parent.objectKey)
    ) {
      throw new SourceUploadError(404, "The original video is no longer in the library.");
    }
  }
  const id = request.requestId ?? uuidFn();
  const sessionRef = firestore.collection(COLLECTION).doc(id);
  const existing = request.collectionId
    ? await firestore.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(sessionRef);
        if (!snapshot.exists) await assertUploadDestination(firestore, actor, request.collectionId, transaction);
        return snapshot;
      })
    : request.requestId
      ? await sessionRef.get()
      : null;
  if (existing?.exists) {
    const session = validSession(existing.id, existing.data());
    if (!session) throw new SourceUploadError(409, UPLOAD_GONE, {}, "Upload request is unavailable");
    return replayStartedUpload(session, actor, request);
  }
  const assetId = request.replacement?.assetId ?? uuidFn();
  const { now } = currentTime(nowFn);
  const partSize = choosePartSize(request.sizeBytes);
  const session = {
    id,
    actorUid: actor.uid,
    sourceId: source.id,
    assetId,
    objectKey: request.replacement
      ? `${objectKey(source, assetId, request.mimeType).replace(/\.[^.]+$/, "")}/replacements/${id}${VIDEO_MIME_EXTENSIONS[request.mimeType]}`
      : objectKey(source, assetId, request.mimeType),
    originalName: request.originalName,
    mimeType: request.mimeType,
    sizeBytes: request.sizeBytes,
    lastModified: request.lastModified,
    metadata: request.metadata,
    ...(request.replacement ? { replacement: request.replacement } : {}),
    ...(request.parentSource ? { parentSource: request.parentSource } : {}),
    ...(request.collectionId ? { collectionId: request.collectionId } : {}),
    partSize,
    totalParts: Math.ceil(request.sizeBytes / partSize),
    status: "active",
    version: 1,
    signedParts: {},
    createdAt: now,
    expiresAt: new Date(Date.parse(now) + SESSION_TTL_MS).toISOString(),
  };
  if (request.replacement) {
    // Fail before creating multipart storage state; the reservation transaction
    // repeats this check to cover content edits during the external call.
    const publicRecord = (await firestore.doc(`cmsPublicVideos/${assetId}`).get()).data();
    await require("./lib/source-video-replacement").requirePublicationPermission({
      firestore,
      transaction: null,
      actor,
      assetId,
      publicRecord,
    });
  }
  const started = await uploader.start(source, session);
  const startedSession = { ...session, s3UploadId: started.uploadId };
  try {
    if (request.replacement) {
      await firestore.runTransaction(async (transaction) => {
        // Session and lock commit together. A lost response is replayed below.
        if ((await transaction.get(sessionRef)).exists)
          throw new SourceUploadError(409, UPLOAD_DAMAGED, {}, "Upload request is already in use");
        await require("./lib/source-video-replacement").reserveReplacement({
          firestore,
          transaction,
          session: startedSession,
          actor,
          source,
          now,
        });
        transaction.create(sessionRef, startedSession);
      });
    } else if (request.collectionId) {
      await firestore.runTransaction(async (transaction) => {
        // Keep access in the same read set as creation, including when a start is replayed.
        if ((await transaction.get(sessionRef)).exists)
          throw new SourceUploadError(409, UPLOAD_DAMAGED, {}, "Upload request is already in use");
        await assertUploadDestination(firestore, actor, request.collectionId, transaction);
        transaction.create(sessionRef, startedSession);
      });
    } else await sessionRef.create(startedSession);
  } catch (error) {
    // A failed create response can still mean Firestore committed the session.
    // Read it before deciding whether this S3 upload is safe to abort.
    const stored = await sessionRef.get();
    const persisted = stored.exists ? validSession(stored.id, stored.data()) : null;
    if (persisted?.s3UploadId !== startedSession.s3UploadId) {
      await uploader.cancel(source, startedSession).catch(() => undefined);
    }
    if (!persisted) throw error;
    return replayStartedUpload(persisted, actor, request);
  }
  return { upload: publicUpload(startedSession) };
}

async function signUploadParts({
  actor,
  firestore,
  nowFn = () => new Date().toISOString(),
  request,
  source,
  uploader,
}) {
  const { nowMs } = currentTime(nowFn);
  const session = await loadSession(firestore, request.sessionId);
  requireOwnedSession(session, actor, request, { nowMs });
  requireActiveSession(session);
  validatePartWindow(session, request.parts);
  const parts = await uploader.signParts(source, session, request.parts);
  const sessionRef = firestore.collection(COLLECTION).doc(session.id);
  const newVersion = await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(sessionRef);
    const current = snapshot.exists ? validSession(snapshot.id, snapshot.data()) : null;
    requireOwnedSession(current, actor, request, { nowMs });
    requireActiveSession(current);
    const signedParts = { ...current.signedParts };
    for (const part of request.parts) signedParts[part.partNumber] = part;
    transaction.update(sessionRef, {
      signedParts,
      version: current.version + 1,
      // The transfer runs again, so an earlier stop is over.
      ...(current.stoppedAt ? { stoppedAt: null } : {}),
    });
    return current.version + 1;
  });
  return { version: newVersion, parts };
}

async function readCompletedUploadAsset(firestore, session) {
  const snapshot = await firestore.collection("mediaSourceAssets").doc(session.assetId).get();
  const asset = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
  if (
    !asset ||
    asset.sourceId !== session.sourceId ||
    (!session.replacement && asset.objectKey !== session.objectKey)
  ) {
    throw new SourceUploadError(410, "This video is no longer in the library.");
  }
  const collectionPlacement = session.assetSummary?.collectionPlacement;
  return { ...sourceMediaAssetDetail(asset), ...(collectionPlacement ? { collectionPlacement } : {}) };
}

// The browser saw this transfer fail. Home can then say "stopped" (#2010); without a report it
// says "not finished". The report changes no transfer state and no version, and a report that
// comes after a new attempt signed parts has an old version and is refused.
async function reportStoppedUpload({ actor, firestore, nowFn = () => new Date().toISOString(), request }) {
  const { now, nowMs } = currentTime(nowFn);
  const sessionRef = firestore.collection(COLLECTION).doc(request.sessionId);
  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(sessionRef);
    const session = snapshot.exists ? validSession(snapshot.id, snapshot.data()) : null;
    requireOwnedSession(session, actor, request, { nowMs });
    requireActiveSession(session);
    transaction.update(sessionRef, { stoppedAt: now });
  });
  return { stopped: true };
}

async function resumeUpload({
  actor,
  adminLogEntryFn = adminLogEntry,
  firestore,
  nowFn = () => new Date().toISOString(),
  request,
  source,
  uploader,
}) {
  const { now, nowMs } = currentTime(nowFn);
  const session = await loadSession(firestore, request.sessionId);
  requireOwnedSession(session, actor, request, { checkVersion: false, nowMs });
  if (session.status === "completed") return { asset: await readCompletedUploadAsset(firestore, session) };
  if (session.status === "canceled" || session.status === "canceling") {
    throw new SourceUploadError(410, UPLOAD_GONE, {}, "Upload session was canceled");
  }
  if (session.status === "completing") {
    const head = await tryCompletedHead(uploader, source, session);
    if (head) {
      const asset = verifiedAsset(session, head, now);
      return { asset: await storeCompletedAsset(firestore, session, asset, actor, adminLogEntryFn) };
    }
  }
  const listed = await uploader.listParts(source, session);
  const completedParts = listed.flatMap((part) => {
    const signed = session.signedParts?.[part.partNumber];
    return signed?.sizeBytes === part.sizeBytes &&
      signed?.checksumSha256 === part.checksumSha256 &&
      typeof part.etag === "string"
      ? [part]
      : [];
  });
  return { upload: publicUpload(session, completedParts) };
}

async function tryCompletedHead(uploader, source, session, versionId) {
  try {
    return await uploader.head(source, session, versionId);
  } catch (error) {
    if (error?.name === "NotFound" || error?.name === "NoSuchKey" || error?.$metadata?.httpStatusCode === 404)
      return null;
    throw error;
  }
}

async function completeUpload({
  actor,
  adminLogEntryFn = adminLogEntry,
  firestore,
  nowFn = () => new Date().toISOString(),
  request,
  source,
  uploader,
}) {
  const { now, nowMs } = currentTime(nowFn);
  const session = await loadSession(firestore, request.sessionId);
  requireOwnedSession(session, actor, request, { nowMs });
  if (session.status === "completed") return { asset: await readCompletedUploadAsset(firestore, session) };
  if (session.status === "canceled" || session.status === "canceling") {
    throw new SourceUploadError(410, UPLOAD_GONE, {}, "Upload session was canceled");
  }
  const authorize = (current) => requireOwnedSession(current, actor, request, { nowMs });
  return {
    asset: await finishUpload({ actor, adminLogEntryFn, authorize, firestore, now, session, source, uploader }),
  };
}

// The last step of an upload, for a person's request and for the sweep. After a failure a person can send parts
// again (`reopen`); the sweep leaves the upload in the last step, so its next run tries again.
async function finishUpload({
  actor,
  adminLogEntryFn,
  authorize,
  firestore,
  now,
  reopen = true,
  session,
  source,
  uploader,
}) {
  let head = session.status === "completing" ? await tryCompletedHead(uploader, source, session) : null;
  if (!head) {
    let parts;
    try {
      parts = verifiedCompletedParts(session, await uploader.listParts(source, session));
    } catch (error) {
      // S3 drops the part list when the file is finished, also when another request finished it.
      if (multipartUploadAlreadyAbsent(error)) head = await tryCompletedHead(uploader, source, session);
      if (!head) throw error;
    }
    const sessionRef = firestore.collection(COLLECTION).doc(session.id);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(sessionRef);
      const current = snapshot.exists ? validSession(snapshot.id, snapshot.data()) : null;
      authorize(current);
      if (current.status === "completed") return;
      if (current.status === "canceled" || current.status === "canceling") {
        throw new SourceUploadError(410, UPLOAD_GONE, {}, "Upload session was canceled");
      }
      await reservePreviewAdmission(transaction, firestore, current);
      if (current.status !== "completing") {
        transaction.update(sessionRef, {
          status: "completing",
          version: current.version + 1,
          // It stays after a failed last step: the file can still arrive in S3 later.
          finishRequestedAt: now,
        });
      }
    });
    if (!head) {
      let versionId;
      try {
        const result = await uploader.complete(source, session, parts);
        versionId = result.VersionId;
        if (result.ChecksumSHA256 && result.ChecksumSHA256 !== compositeSha256(parts)) {
          throw new SourceUploadError(409, UPLOAD_DAMAGED, {}, "S3 returned a different multipart checksum");
        }
      } catch (error) {
        head = await tryCompletedHead(uploader, source, session);
        if (!head) {
          await releasePreviewReservation(firestore, session, { reopen });
          throw error;
        }
      }
      head ??= await uploader.head(source, session, versionId);
    }
  }
  return storeCompletedAsset(firestore, session, verifiedAsset(session, head, now), actor, adminLogEntryFn);
}

function multipartUploadAlreadyAbsent(error) {
  return error?.name === "NoSuchUpload" || error?.code === "NoSuchUpload" || error?.Code === "NoSuchUpload";
}

// One cancellation path for both a person's Cancel and the abandoned-upload sweep.
// `authorize` runs on every read of the session; `admit` runs only before an
// open session is claimed, so a retry can finish a cancellation already claimed.
async function claimCancellation({ firestore, now, session, authorize, admit }) {
  const ref = firestore.collection(COLLECTION).doc(session.id);
  return firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? validSession(snapshot.id, snapshot.data()) : null;
    authorize(current);
    if (current.status === "completed") {
      throw new SourceUploadError(409, "This upload already finished, so it cannot be canceled.", {
        code: "upload_completed",
      });
    }
    if (current.status === "canceled" || current.status === "canceling") return current;
    admit(current);
    const claimed = {
      ...current,
      status: "canceling",
      version: current.version + 1,
      cancelRequestedAt: now,
      ...(current.status === "completing" ? { finishRequestedAt: current.finishRequestedAt ?? now } : {}),
    };
    transaction.update(ref, claimed);
    return claimed;
  });
}

async function finishCancellation({ firestore, now, session, authorize }) {
  const ref = firestore.collection(COLLECTION).doc(session.id);
  const holdRef = firestore.collection(PREVIEW_JOBS).doc(previewHoldId(session.id));
  await firestore.runTransaction(async (transaction) => {
    const [snapshot, hold] = await Promise.all([transaction.get(ref), transaction.get(holdRef)]);
    const current = snapshot.exists ? validSession(snapshot.id, snapshot.data()) : null;
    authorize(current);
    if (current.status === "canceled") return;
    if (current.status !== "canceling") {
      throw new SourceUploadError(409, UPLOAD_CHANGED, {}, "Upload session changed during cancellation");
    }
    transaction.update(ref, {
      status: "canceled",
      version: current.version + 1,
      canceledAt: now,
    });
    if (hold.data()?.active === true) transaction.update(holdRef, { active: false, phase: "released" });
  });
}

// The last step and a cancellation can run at the same time. After the abort S3 accepts no last
// step, so a file that is there now is final. It is saved, not lost. A replacement file is only
// recorded as an old file version, because its request is canceled.
async function saveFileFinishedBeforeAbort({ firestore, log, now, session, source, uploader }) {
  if (!session.finishRequestedAt) return false;
  const head = await tryCompletedHead(uploader, source, session);
  if (!head) return false;
  try {
    await storeCompletedAsset(firestore, session, verifiedAsset(session, head, now));
    return true;
  } catch (error) {
    if (session.replacement && error?.status === 410) return false;
    if (!(error instanceof SourceUploadError) || error.status !== 409) throw error;
    log.warn("Canceled upload left a file that does not match", { sessionId: session.id, message: error.reason });
    return false;
  }
}

// Replacement cleanup runs before the session leaves "canceling", so a failure in
// either step leaves a session that the next cancel or sweep finishes. The result is false when the
// file was finished first and is now in the library.
async function abortSession({ authorize, admit, firestore, log = logger, now, session, source, uploader }) {
  const canceling = await claimCancellation({ firestore, now, session, authorize, admit });
  const { cancelReplacement } = require("./lib/source-video-replacement");
  if (canceling.status === "canceled") {
    await cancelReplacement({ firestore, session: canceling });
    return true;
  }
  try {
    await uploader.cancel(source, canceling);
  } catch (error) {
    if (!multipartUploadAlreadyAbsent(error)) throw error;
  }
  await cancelReplacement({ firestore, session: canceling });
  if (await saveFileFinishedBeforeAbort({ firestore, log, now, session: canceling, source, uploader })) return false;
  await finishCancellation({ firestore, now, session: canceling, authorize });
  return true;
}

async function cancelUpload({ actor, firestore, request, source, uploader, nowFn = () => new Date().toISOString() }) {
  const { now, nowMs } = currentTime(nowFn);
  const authorize = (current) =>
    requireOwnedSession(current, actor, request, {
      checkExpiry: false,
      checkVersion: false,
      nowMs,
    });
  const session = await loadSession(firestore, request.sessionId);
  authorize(session);
  const alreadyFinished = () =>
    new SourceUploadError(409, "This upload already finished, so it cannot be canceled.", {
      code: "upload_completed",
    });
  if (session.status === "completed") throw alreadyFinished();
  const canceled = await abortSession({
    authorize,
    // The last step changes the version, and a browser that lost its answer has the old one.
    admit: (current) =>
      requireOwnedSession(current, actor, request, {
        checkExpiry: false,
        checkVersion: current.status !== "completing" && !current.finishRequestedAt,
        nowMs,
      }),
    firestore,
    now,
    session,
    source,
    uploader,
  });
  if (!canceled) throw alreadyFinished();
  return { canceled: true };
}

// Sessions expire SESSION_TTL_MS after they start, and an expired session can
// neither sign parts nor complete. The sweep cancels those still open and aborts
// their multipart uploads so the partial parts stop accruing storage. It pages
// through every expired open session, and once a source's storage refuses an
// abort it skips that source's other sessions until the next run, so one failing
// source neither repeats calls nor holds back sessions from working sources.
// Sessions in the last step or in a cancellation are finished first, at any age: each can keep a
// viewing-copy place, and too many of them would stop all video uploads.
async function sweepAbandonedUploads({
  firestore,
  log = logger,
  nowFn = () => new Date().toISOString(),
  pageSize = ABANDONED_UPLOAD_PAGE,
  registry,
  uploader,
}) {
  const { now, nowMs } = currentTime(nowFn);
  const cutoffMs = nowMs - ABANDONED_UPLOAD_GRACE_MS;
  const authorize = (current) => {
    if (!current) throw new SourceUploadError(404, UPLOAD_GONE, {}, "Upload session not found");
  };
  const admit = (current) => {
    if (Date.parse(current.expiresAt) > cutoffMs)
      throw new SourceUploadError(409, "Upload session may still have parts in flight");
  };
  const failedSources = new Set();
  const sourceUploader = {
    ...uploader,
    async cancel(source, session) {
      try {
        await uploader.cancel(source, session);
      } catch (error) {
        if (!multipartUploadAlreadyAbsent(error)) failedSources.add(source.id);
        throw error;
      }
    },
  };
  let found = 0;
  let canceled = 0;
  let saved = 0;
  const end = async (input, admitFn) => {
    if (await abortSession({ ...input, admit: admitFn, uploader: sourceUploader })) canceled += 1;
    else saved += 1;
  };
  const settle = async (input) => {
    if (
      input.session.status === "completing" ||
      (input.session.status === "active" && input.session.finishRequestedAt)
    ) {
      try {
        await finishUpload({ ...input, actor: { uid: input.session.actorUid }, reopen: false, uploader });
        saved += 1;
        return;
      } catch (error) {
        // Only an upload that can never finish is canceled. Other failures are tried again.
        const impossible = error instanceof SourceUploadError && error.status === 409;
        if (!impossible && !multipartUploadAlreadyAbsent(error)) throw error;
        log.warn("Stopped upload cannot be finished", {
          sessionId: input.session.id,
          message: error.reason ?? error.message,
        });
      }
    }
    await end(input, input.session.status === "active" ? admit : () => undefined);
  };
  const each = async (rows, run) => {
    for (const row of rows) {
      found += 1;
      const session = validSession(row.id, row.data());
      if (session && failedSources.has(session.sourceId)) continue;
      try {
        authorize(session);
        const source = registry.get(session.sourceId);
        if (!source) {
          failedSources.add(session.sourceId);
          throw new SourceUploadError(503, "Upload source is not configured");
        }
        await run({ authorize, firestore, log, now, session, source });
      } catch (error) {
        log.warn("Abandoned upload sweep will retry", { sessionId: row.id, message: error?.reason ?? error?.message });
      }
    }
  };
  const sessions = firestore.collection(COLLECTION);
  // The viewing-copy places limit how many sessions can be here, so one read has them all.
  await each((await sessions.where("status", "in", ["completing", "canceling"]).get()).docs, settle);
  const expired = sessions
    .where("status", "==", "active")
    .where("expiresAt", "<=", new Date(cutoffMs).toISOString())
    .orderBy("expiresAt")
    .limit(pageSize);
  let page = await expired.get();
  for (;;) {
    await each(page.docs, settle);
    if (page.docs.length < pageSize) break;
    page = await expired.startAfter(page.docs.at(-1)).get();
  }
  if (found) log.info("Abandoned upload sweep finished", { found, canceled, saved, failedSources: [...failedSources] });
  return { found, canceled, saved };
}

function sourceMetadataAsset(snapshot, source) {
  const asset = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
  return asset && asset.sourceId === source.id && objectKeyWithinSource(source, asset.objectKey) ? asset : null;
}

function writeSourceMetadata({ transaction, firestore, ref, current, patch, actor, adminLogEntryFn, now }) {
  const changes = {
    ...patch,
    ...(patch.name ? { nameSort: normalizeSourceMediaNameSort(patch.name) } : {}),
    version: current.version + 1,
    updatedAt: now,
    updatedAtSort: now,
    updatedBy: actor.uid,
  };
  transaction.update(ref, changes);
  enqueueVideoSearchShard(transaction, firestore, current.id, current.sourceId);
  const updated = { ...current, ...changes };
  transaction.create(
    firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
    adminLogEntryFn({
      actorUid: actor.uid,
      actorEmail: actor.email ?? null,
      action: "media.metadata.update",
      target: `mediaSourceAssets/${current.id}`,
      before: auditMetadata(current),
      after: auditMetadata(updated),
    }),
  );
  return updated;
}

async function updateMetadata({ actor, adminLogEntryFn = adminLogEntry, firestore, nowFn, request, source }) {
  const ref = firestore.collection("mediaSourceAssets").doc(request.assetId);
  const asset = await firestore.runTransaction(async (transaction) => {
    const current = sourceMetadataAsset(await transaction.get(ref), source);
    if (!current) throw new SourceUploadError(404, "This video is no longer in the library.");
    if (current.version !== request.expectedVersion) {
      throw new SourceUploadError(409, "This video changed. Reload it, then try again.", {
        current: sourceMediaAssetDetail(current),
      });
    }
    const updated = writeSourceMetadata({
      transaction,
      firestore,
      ref,
      current,
      patch: request.changes,
      actor,
      adminLogEntryFn,
      now: nowFn(),
    });
    return sourceMediaAssetDetail(updated);
  });
  return { asset };
}

async function deleteSourceMedia({ actor, adminLogEntryFn = adminLogEntry, firestore, nowFn, request, source }) {
  const ref = firestore.collection("mediaSourceAssets").doc(request.assetId);
  const statsRef = firestore.collection("mediaSourceStats").doc(source.id);
  await firestore.runTransaction(async (transaction) => {
    const [snapshot, statsSnapshot] = await Promise.all([transaction.get(ref), transaction.get(statsRef)]);
    const stored = snapshot.exists ? snapshot.data() : null;
    const wasDeleted = stored?.lifecycle === "deleted";
    const current = stored
      ? parseSourceMediaAsset(snapshot.id, wasDeleted ? { ...stored, lifecycle: "active" } : stored)
      : null;
    if (!current || current.sourceId !== source.id || !objectKeyWithinSource(source, current.objectKey)) {
      throw new SourceUploadError(404, "This video is no longer in the library.");
    }
    // A lost response may retry the exact committed deletion. No second audit or count change.
    if (wasDeleted) {
      if (current.version === request.expectedVersion + 1) return;
      throw new SourceUploadError(404, "This video is no longer in the library.");
    }
    if (current.version !== request.expectedVersion) {
      throw new SourceUploadError(409, "This video changed. Reload it, then try again.", {
        current: sourceMediaAssetDetail(current),
      });
    }
    const now = nowFn();
    const changes = {
      lifecycle: "deleted",
      version: current.version + 1,
      deletedAt: now,
      deletedBy: actor.uid,
      updatedAt: now,
      updatedAtSort: now,
      updatedBy: actor.uid,
    };
    // S3 originals and processing copies remain. Private R2 delivery is revoked below.
    transaction.update(ref, changes);
    enqueueVideoSearchShard(transaction, firestore, current.id, current.sourceId);
    const stats = statsSnapshot.exists ? statsSnapshot.data() : null;
    if (
      stats?.sourceId === source.id &&
      stats.exact === true &&
      Number.isSafeInteger(stats.activeCount) &&
      stats.activeCount > 0
    ) {
      transaction.update(statsRef, { activeCount: stats.activeCount - 1, updatedAt: now });
    } else {
      transaction.set(statsRef, { sourceId: source.id, exact: false, updatedAt: now }, { merge: true });
    }
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntryFn({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: "media.library.delete",
        target: `mediaSourceAssets/${current.id}`,
        before: { ...auditMetadata(current), lifecycle: "active" },
        after: { ...auditMetadata(current), ...changes },
      }),
    );
  });
  const { reconcilePrivateVideo } = require("./private-video-copies");
  await reconcilePrivateVideo({ firestore, source, assetId: request.assetId });
  return { deleted: true };
}

const commonOptions = {
  cors: true,
  maxInstances: 20,
  timeoutSeconds: 60,
  serviceAccount: FUNCTION_SERVICE_ACCOUNT,
};
const cmsStartSourceMediaUpload = cmsOnRequest(
  commonOptions,
  makeHandler({
    maxBytes: 96 * KIB,
    parse: parseStartUploadRequest,
    operation: "upload",
    run: startUpload,
  }),
);
const cmsSignSourceMediaUploadParts = cmsOnRequest(
  commonOptions,
  makeHandler({
    maxBytes: 16 * KIB,
    parse: parseSignUploadPartsRequest,
    operation: "upload",
    run: signUploadParts,
  }),
);
const cmsResumeSourceMediaUpload = cmsOnRequest(
  commonOptions,
  makeHandler({
    maxBytes: 4 * KIB,
    parse: parseStoppedUploadRequest,
    operation: "upload",
    run: (input) => (input.request.stopped ? reportStoppedUpload(input) : resumeUpload(input)),
  }),
);
const cmsCompleteSourceMediaUpload = cmsOnRequest(
  commonOptions,
  makeHandler({
    maxBytes: 4 * KIB,
    parse: (value) => parseSessionRequest(value, { requiresVersion: true }),
    operation: "upload",
    run: completeUpload,
  }),
);
const cmsCancelSourceMediaUpload = cmsOnRequest(
  commonOptions,
  makeHandler({
    maxBytes: 4 * KIB,
    parse: (value) => parseSessionRequest(value, { requiresVersion: true }),
    operation: "upload",
    run: cancelUpload,
  }),
);
const cmsDeleteSourceMedia = cmsOnRequest(
  { ...commonOptions, secrets: WRITE_SECRETS },
  makeHandler({
    maxBytes: 4 * KIB,
    parse: parseDeleteSourceMediaRequest,
    operation: "delete",
    run: deleteSourceMedia,
    usesUploader: false,
  }),
);
const cmsUpdateSourceMediaMetadata = cmsOnRequest(
  commonOptions,
  makeHandler({
    maxBytes: 96 * KIB,
    parse: parseMetadataUpdateRequest,
    operation: "metadata",
    run: updateMetadata,
    usesUploader: false,
  }),
);

const onSourceMediaUploadSweep = onSchedule(
  {
    region: "us-central1",
    schedule: "every 60 minutes",
    timeZone: "UTC",
    retryCount: 0,
    maxInstances: 1,
    concurrency: 1,
    timeoutSeconds: 300,
    serviceAccount: FUNCTION_SERVICE_ACCOUNT,
  },
  async () => {
    await sweepAbandonedUploads({
      firestore: db,
      registry: runtimeRegistry(),
      uploader: createS3MediaUploader(runtimeAwsConfig()),
    });
  },
);

module.exports = {
  COLLECTION,
  MAX_ACTIVE_PREVIEWS_GLOBAL,
  MAX_ACTIVE_PREVIEWS_PER_ACTOR,
  advancePreviewAdmissionLocks,
  assertPreviewCapacity,
  previewAdmissionLocks,
  readPreviewAdmission,
  previewHoldId,
  SESSION_TTL_MS,
  SourceUploadError,
  cancelUpload,
  cmsDeleteSourceMedia,
  deleteSourceMedia,
  cmsCancelSourceMediaUpload,
  cmsCompleteSourceMediaUpload,
  cmsResumeSourceMediaUpload,
  cmsSignSourceMediaUploadParts,
  cmsStartSourceMediaUpload,
  cmsUpdateSourceMediaMetadata,
  completeUpload,
  completedAsset,
  commonOptions,
  createIndexedVideo,
  objectKey,
  loadSession,
  onSourceMediaUploadSweep,
  makeHandler,
  publicUpload,
  reportStoppedUpload,
  resumeUpload,
  signUploadParts,
  sourceMetadataAsset,
  signedManifestChecksum,
  startUpload,
  storeCompletedAsset,
  sweepAbandonedUploads,
  updateMetadata,
  verifiedCompletedParts,
  writeSourceMetadata,
};

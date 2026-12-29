"use strict";

const { enqueueVideoSearchShard } = require("./video-search-outbox");
const { hasPersonEdit } = require("./video-transcript-corrected-names");

const { processingChanges, requesterName } = require("./video-processing-status");
const { randomUUID } = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const { sameOriginal } = require("./video-preview-job");
const { parseSourceMediaAsset, SourceMediaValidationError } = require("./source-media-contract");
const { isOtherViewingCopy } = require("./source-media-rendition");
const { assertTranscriptAuthority, objectKeyWithinSource } = require("./media-sources");
const { AUDIT_COLLECTIONS, adminLogEntry } = require("./audit");
const { ENGINE_REVISION, transcriptId, transcriptInput } = require("./video-transcript-contract");
const { captionVersion } = require("./transcript-captions");

const {
  variantId,
  validJob: validByokJob,
  MODEL: BYOK_MODEL,
  ADAPTER_REVISION: BYOK_REVISION,
  AUDIO_ADAPTER_REVISION,
} = require("./video-transcript-byok-job");
const { LOCAL_ENGINE, sourceMatches, savedSourceMatches, slotRef } = require("./video-transcript-worker");
const { ALIGNMENT_JOBS } = require("./video-transcript-alignment-job");
const { PAID_FALLBACK_POLICY, paidFallbackDecision } = require("./video-transcript-fallback-policy");
const {
  readLocalQueue,
  reserveLocalQueue,
  releaseLocalQueue,
  requeueLocalFallback,
  cancelDraft,
} = require("./video-transcript-local-queue");
const { admitAmazon } = require("./video-transcript-paid-budget");
const {
  transcriptAttempt,
  readAttemptSlot,
  finishedAttempt,
  assertAttemptProvider,
  readFreeRetrySlot,
  reserveFreeRetrySlot,
} = require("./video-transcript-attempt");
const TRANSCRIPT_JOBS = "mediaSourceTranscriptJobs";
const TRANSCRIPT_LIMITS = "mediaSourceTranscriptLimits";
const LEASE_MS = 5 * 60 * 1000;
// Cached-export HTTP functions have a 60-second deadline. Keep a lost writer
// fenced past that deadline; concurrent exports own separate claims.
const EXPORT_WRITE_LEASE_MS = 15 * 60 * 1000;
const GLOBAL_OUTSTANDING_LIMIT = 100;
const MAX_RECOVERY_ANCESTRY_DEPTH = 20;

function activeAsset(snapshot, source) {
  const asset = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
  if (!asset || asset.sourceId !== source.id || !objectKeyWithinSource(source, asset.objectKey)) {
    throw new SourceMediaValidationError("Video not found", 404);
  }
  return { ...asset, lifecycle: "active" };
}

function occupiesTranscriptSlot(job) {
  return Boolean(job?.active || job?.phase === "needs_reconciliation");
}

function legacyPaidJob(job) {
  return Boolean(
    job && [undefined, "amazon-transcribe"].includes(job.provider) && !job.localQueueSlot && !job.fallbackAt,
  );
}

function verifiedAttempt(asset, source, id, job) {
  if (!job || job.id !== id || job.assetId !== asset.id || !savedSourceMatches(asset, job, source)) return false;
  if (job.provider !== "elevenlabs") {
    return (
      [undefined, "local", "amazon-transcribe"].includes(job.provider) &&
      (!job.attemptGeneration || ["local", "amazon-transcribe"].includes(job.requestedProvider)) &&
      transcriptId(asset, source.bucket, job) === id
    );
  }
  try {
    validByokJob(job, id);
    return true;
  } catch {
    return false;
  }
}

function providerWorkSettled(job) {
  if (job.active !== false || !["ready", "failed", "needs_reconciliation", "cancelled", "stale"].includes(job.phase))
    return false;
  if (job.provider === "elevenlabs") {
    return !job.submissionIntentAt || ["ready", "amazon"].includes(paidFallbackDecision(job));
  }
  return (
    !job.startIntentAt ||
    job.audioProviderTerminal === true ||
    job.phase === "ready" ||
    (job.phase === "failed" && job.errorCode === "transcription_failed")
  );
}

function verifiedFallback(asset, source, parent, child) {
  return (
    parent.processingPolicy === PAID_FALLBACK_POLICY &&
    child?.provider === "elevenlabs" &&
    verifiedAttempt(asset, source, parent.fallbackTranscriptId, child) &&
    child.identity.credentialScope === "organization" &&
    child.languageCode === parent.languageCode &&
    child.maxSpeakers === parent.maxSpeakers &&
    ["ready", "amazon"].includes(paidFallbackDecision(child))
  );
}

async function readPaidReplacementAncestor(tx, collection, asset, source, selectedId, held) {
  if (!held.size) return null;
  // Cap the reads for an indirect replacement. Staff can still select the slot holder directly.
  let id = selectedId,
    expectedGeneration;
  for (let depth = 0; depth < MAX_RECOVERY_ANCESTRY_DEPTH && /^[a-f0-9]{64}$/.test(id ?? ""); depth++) {
    const job = held.get(id) ?? (await tx.get(collection.doc(id))).data();
    if (!verifiedAttempt(asset, source, id, job) || !providerWorkSettled(job)) return null;
    const lineage = job.provider === "elevenlabs" ? job.identity : job;
    const generation = lineage.attemptGeneration ?? 0;
    if (
      !Number.isSafeInteger(generation) ||
      generation < 0 ||
      (expectedGeneration !== undefined && generation !== expectedGeneration)
    )
      return null;
    if (job.fallbackTranscriptId) {
      if (!/^[a-f0-9]{64}$/.test(job.fallbackTranscriptId)) return null;
      const child = (await tx.get(collection.doc(job.fallbackTranscriptId))).data();
      if (!verifiedFallback(asset, source, job, child)) return null;
    }
    if (held.has(id)) return id;
    if (job.provider === "elevenlabs") {
      const linked = [...held].filter(([, parent]) => parent.fallbackTranscriptId === id);
      if (linked.length) {
        const [parentId, parent] = linked[0];
        return linked.length === 1 &&
          verifiedAttempt(asset, source, parentId, parent) &&
          providerWorkSettled(parent) &&
          verifiedFallback(asset, source, parent, job)
          ? parentId
          : null;
      }
    }
    if (generation === 0) return null;
    id = lineage.previousTranscriptId;
    expectedGeneration = generation - 1;
  }
  return null;
}

async function listLegacyOutstandingIds(tx, firestore) {
  const jobs = firestore.collection(TRANSCRIPT_JOBS);
  const [active, reconciling] = await Promise.all([
    tx.get(jobs.where("active", "==", true).limit(GLOBAL_OUTSTANDING_LIMIT)),
    tx.get(jobs.where("phase", "==", "needs_reconciliation").limit(GLOBAL_OUTSTANDING_LIMIT)),
  ]);
  return [
    ...new Set([
      ...active.docs.filter((doc) => legacyPaidJob(doc.data())).map((doc) => doc.id),
      ...reconciling.docs.filter((doc) => legacyPaidJob(doc.data())).map((doc) => doc.id),
    ]),
  ].slice(0, GLOBAL_OUTSTANDING_LIMIT);
}

/** Staff may make a doubtful transcript again while no person has reviewed, edited or approved it. */
const canMakeAgain = (job) =>
  job.doubtful === true && !hasPersonEdit(job) && job.reviewedRevision == null && !job.captionApproval;

/**
 * The ready local transcript that answers a request, or null. A request for a new attempt passes over the transcripts
 * that can be made again, except the one that already came from the same earlier transcript.
 */
async function readReadyLocalAttempt(tx, firestore, asset, source, request) {
  const web = asset.rendition.web;
  const page = await tx.get(
    firestore
      .collection(TRANSCRIPT_JOBS)
      .where("assetId", "==", asset.id)
      .where("sourceId", "==", source.id)
      .where("sourceBucket", "==", source.bucket)
      .where("sourceObjectKey", "==", asset.objectKey)
      .where("sourceObjectVersionId", "==", asset.objectVersionId)
      .where("sourceSizeBytes", "==", asset.sizeBytes)
      .where("input.objectKey", "==", web.objectKey)
      .where("input.objectVersionId", "==", web.objectVersionId)
      .where("input.sizeBytes", "==", web.sizeBytes)
      .where("input.durationSeconds", "==", web.durationSeconds)
      .where("languageCode", "==", request.languageCode)
      .where("maxSpeakers", "==", request.maxSpeakers)
      .where("phase", "==", "ready")
      .where("active", "==", false)
      .where("provider", "==", "local")
      .where("engineRevision", "==", ENGINE_REVISION)
      .where("localEngineRevision", "==", LOCAL_ENGINE)
      .limit(20),
  );
  for (const row of page.docs) {
    const job = row.data();
    if (
      job?.id === row.id &&
      !(request.newAttemptOf && canMakeAgain(job) && job.previousTranscriptId !== request.newAttemptOf) &&
      job.durationSeconds === web.durationSeconds &&
      sourceMatches(asset, job, source) &&
      transcriptId(asset, source.bucket, job) === job.id
    ) {
      return job;
    }
  }
  if (page.docs.length === 20) {
    throw new SourceMediaValidationError("Transcript request history needs an administrator's check", 503);
  }
  return null;
}

/** The first record of a transcript job. */
function newTranscriptJob({ id, asset, source, input, settings, useLocal = true, now, fields }) {
  return {
    id,
    assetId: asset.id,
    sourceId: source.id,
    sourceBucket: source.bucket,
    sourceObjectKey: asset.objectKey,
    sourceObjectVersionId: asset.objectVersionId,
    sourceSizeBytes: asset.sizeBytes,
    languageCode: settings.languageCode,
    maxSpeakers: settings.maxSpeakers,
    ...(settings.requestedProvider ? { requestedProvider: settings.requestedProvider } : {}),
    engineRevision: ENGINE_REVISION,
    provider: useLocal ? "local" : "amazon-transcribe",
    ...(useLocal ? { localEngineRevision: LOCAL_ENGINE, localQueueSlot: true } : {}),
    input,
    durationSeconds: input.durationSeconds,
    phase: "pending",
    active: true,
    createdAt: new Date(now).toISOString(),
    leaseUntil: 0,
    ...fields,
  };
}

/** A staff request for a video whose automatic draft is not finished takes the draft over. */
function adoptDraft(tx, firestore, job, actor, now) {
  if (!job.automatic || !job.active) return job;
  const changes = processingChanges(
    job,
    {
      automatic: false,
      requestedBy: actor.uid,
      requesterDisplayName: requesterName(actor.displayName),
      requestedAt: new Date(now).toISOString(),
    },
    now,
  );
  tx.update(firestore.collection(TRANSCRIPT_JOBS).doc(job.id), changes);
  return { ...job, ...changes };
}

async function requestTranscript({
  firestore,
  source,
  request: staffRequest,
  actor,
  now = Date.now(),
  audit = adminLogEntry,
  localEnabled = false,
  paidFallbackEnabled = false,
  operatorCanaryId,
}) {
  if (staffRequest.provider === "local" && !localEnabled) {
    throw new SourceMediaValidationError("Local transcription is unavailable", 503);
  }
  const useLocal = staffRequest.provider ? staffRequest.provider === "local" : localEnabled;
  if (staffRequest.provider) paidFallbackEnabled = false;
  if (operatorCanaryId !== undefined && !/^[a-f0-9]{64}$/.test(operatorCanaryId))
    throw new Error("transcript_canary_invalid");
  const outstandingLimitRef = firestore.collection(TRANSCRIPT_LIMITS).doc("outstanding");
  return firestore.runTransaction(async (tx) => {
    await assertTranscriptAuthority(tx, firestore, actor.uid);
    const asset = activeAsset(
      await tx.get(firestore.collection("mediaSourceAssets").doc(staffRequest.assetId)),
      source,
    );
    const readRequest = async (wanted) => {
      const attempt = await transcriptAttempt(tx, firestore, asset, source, wanted.newAttemptOf, wanted.attemptKey);
      const identity = { ...wanted, ...(wanted.provider ? { requestedProvider: wanted.provider, ...attempt } : {}) };
      const id = transcriptId(asset, source.bucket, identity);
      const ref = firestore.collection(TRANSCRIPT_JOBS).doc(id);
      return { request: wanted, attempt, id, ref, previous: (await tx.get(ref)).data() };
    };
    let found = await readRequest(staffRequest);
    // Staff cannot see an automatic draft that ended without a transcript, so their first request is a new attempt.
    while (found.previous?.automatic && !found.previous.active && found.previous.phase !== "ready") {
      found = await readRequest({ ...staffRequest, newAttemptOf: found.id });
    }
    const { request, attempt, id, ref, previous } = found;
    if (previous) return { job: adoptDraft(tx, firestore, previous, actor, now), cached: true };
    if (request.provider === "local") {
      const ready = await readReadyLocalAttempt(tx, firestore, asset, source, request);
      if (ready) return { job: ready, cached: true };
    }
    const attemptSlot = await readAttemptSlot(tx, firestore, asset, source, request);
    const draft = !useLocal && attemptSlot?.job?.automatic ? attemptSlot.job : null;
    if (attemptSlot?.job && !draft) {
      assertAttemptProvider(attemptSlot.job, useLocal ? "local" : "amazon-transcribe");
      return { job: adoptDraft(tx, firestore, attemptSlot.job, actor, now), cached: true };
    }
    const finished = useLocal ? null : finishedAttempt(attemptSlot, request, "amazon-transcribe");
    if (finished) return { job: finished, cached: true };
    const freeRetryRef =
      request.provider === "local" && request.newAttemptOf
        ? await readFreeRetrySlot(tx, firestore, request.newAttemptOf)
        : null;
    const previousErrorCode = freeRetryRef
      ? (await tx.get(firestore.collection(TRANSCRIPT_JOBS).doc(request.newAttemptOf))).data()?.errorCode
      : null;
    const input = transcriptInput(asset);
    const localIds = useLocal ? await readLocalQueue(tx, firestore) : null;
    let activeIds = [];
    if (!useLocal) {
      const outstandingLimitSnapshot = await tx.get(outstandingLimitRef);
      const outstandingIds = outstandingLimitSnapshot.exists
        ? Array.isArray(outstandingLimitSnapshot.data()?.activeIds)
          ? outstandingLimitSnapshot.data().activeIds.slice(0, GLOBAL_OUTSTANDING_LIMIT)
          : []
        : await listLegacyOutstandingIds(tx, firestore);
      const collection = firestore.collection(TRANSCRIPT_JOBS);
      const outstandingJobs = await Promise.all(outstandingIds.map((activeId) => tx.get(collection.doc(activeId))));
      const retained = outstandingIds
        .map((activeId, index) => ({
          id: activeId,
          job: outstandingJobs[index].data(),
        }))
        .filter(({ job }) => legacyPaidJob(job) && occupiesTranscriptSlot(job));
      const directlyReplaces = (job) =>
        request.newAttemptOf &&
        job?.active === false &&
        (job.id === request.newAttemptOf || job.fallbackTranscriptId === request.newAttemptOf);
      let replacementId = null;
      if (request.newAttemptOf && !retained.some(({ job }) => directlyReplaces(job))) {
        const held = new Map(
          retained
            .filter(
              ({ id, job }) =>
                id === job?.id &&
                legacyPaidJob(job) &&
                job.active === false &&
                job.phase === "needs_reconciliation" &&
                job.assetId === asset.id &&
                savedSourceMatches(asset, job, source),
            )
            .map(({ id, job }) => [id, job]),
        );
        replacementId = await readPaidReplacementAncestor(tx, collection, asset, source, request.newAttemptOf, held);
      }
      const replaces = (id, job) =>
        directlyReplaces(job) || (replacementId !== null && id === replacementId && job?.id === id);
      const outstanding = retained.filter(({ id, job }) => !replaces(id, job));
      activeIds = outstanding.map(({ id }) => id);
      // Amazon may still charge for an unconfirmed request, so a new one for the same video can pay twice.
      const unconfirmed = outstanding.some(
        ({ job }) =>
          job.requestedBy === actor.uid &&
          job.active === false &&
          job.phase === "needs_reconciliation" &&
          job.assetId === asset.id &&
          savedSourceMatches(asset, job, source),
      );
      if (unconfirmed) {
        throw new SourceMediaValidationError(
          "An earlier Amazon request for this video is not confirmed yet. Choose that request in the saved transcript list to try again.",
          429,
        );
      }
      if (activeIds.length >= GLOBAL_OUTSTANDING_LIMIT) {
        throw new SourceMediaValidationError("The transcript queue is full", 429);
      }
    }
    const job = newTranscriptJob({
      id,
      asset,
      source,
      input,
      settings: { ...request, requestedProvider: request.provider },
      useLocal,
      now,
      fields: {
        ...(operatorCanaryId ? { operatorCanaryId } : {}),
        ...(request.provider ? { attemptGeneration: 0, ...attempt } : {}),
        ...(previousErrorCode ? { previousErrorCode } : {}),
        processingPolicy: paidFallbackEnabled ? PAID_FALLBACK_POLICY : useLocal ? "local-first-v1" : "amazon-only-v1",
        ...(paidFallbackEnabled
          ? {
              requestedAuthTime: Number.isFinite(actor.authTime) ? actor.authTime : null,
              ...(!useLocal ? { paidFallbackState: "pending" } : {}),
            }
          : {}),
        requestedBy: actor.uid,
        requesterDisplayName: requesterName(actor.displayName),
      },
    });
    if (draft) cancelDraft(tx, firestore, draft, now);
    tx.create(ref, job);
    if (attemptSlot) tx.set(attemptSlot.ref, { activeId: id });
    if (useLocal) {
      reserveLocalQueue(tx, firestore, localIds, id);
      if (freeRetryRef) reserveFreeRetrySlot(tx, freeRetryRef, request.newAttemptOf, id);
    } else {
      // The paid minutes per person and per station are reserved when the job is claimed.
      tx.set(outstandingLimitRef, { activeIds: [...activeIds, id] });
    }
    tx.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      audit({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: "media.transcript.request",
        target: `${TRANSCRIPT_JOBS}/${id}`,
        after: {
          assetId: asset.id,
          languageCode: job.languageCode,
          maxSpeakers: job.maxSpeakers,
          engineRevision: ENGINE_REVISION,
          ...(request.provider
            ? {
                provider: request.provider,
                attemptGeneration: job.attemptGeneration,
                previousTranscriptId: request.newAttemptOf ?? null,
              }
            : {}),
        },
      }),
    );
    return { job, cached: false };
  });
}

function assertSelectedTranscript(asset, source, request, job, renditionBucket) {
  const selectedId = request.transcriptId ?? job?.id;
  if (
    !job ||
    job.id !== selectedId ||
    job.assetId !== asset.id ||
    job.sourceId !== source.id ||
    job.sourceBucket !== source.bucket ||
    !sameOriginal(asset, job)
  ) {
    throw new SourceMediaValidationError("Transcript not found for this video", 404);
  }
  if (job.provider === "elevenlabs") {
    let valid = false;
    try {
      valid =
        request.transcriptId === job.id &&
        variantId(job.identity) === job.id &&
        job.model === BYOK_MODEL &&
        job.adapterRevision === (job.identity.inputRevision ? AUDIO_ADAPTER_REVISION : BYOK_REVISION) &&
        job.languageCode === job.identity.languageCode &&
        job.maxSpeakers === job.identity.maxSpeakers &&
        job.identity.assetId === asset.id &&
        job.identity.sourceId === source.id &&
        job.identity.originalBucket === source.bucket &&
        job.identity.originalKey === asset.objectKey &&
        job.identity.originalVersion === asset.objectVersionId &&
        job.identity.originalSize === asset.sizeBytes &&
        typeof renditionBucket === "string" &&
        job.identity.renditionBucket === renditionBucket &&
        (isOtherViewingCopy(asset, job.input?.objectKey) ||
          job.identity.durationSeconds === asset.rendition?.web?.durationSeconds) &&
        job.identity.durationSeconds === job.durationSeconds &&
        job.input?.durationSeconds === job.durationSeconds &&
        job.identity.renditionKey === job.input?.objectKey &&
        job.identity.renditionVersion === job.input?.objectVersionId &&
        job.identity.renditionSize === job.input?.sizeBytes &&
        savedSourceMatches(asset, job, source);
    } catch {
      /* Malformed variants never release private data. */
    }
    if (!valid) throw new SourceMediaValidationError("Video changed. Reload the transcript", 409);
  } else if (
    ![undefined, "local", "amazon-transcribe"].includes(job.provider) ||
    transcriptId(asset, source.bucket, job) !== job.id
  ) {
    throw new SourceMediaValidationError("Transcript not found for this video", 404);
  }
}

async function getTranscriptJob({ firestore, source, request, renditionBucket }) {
  return firestore.runTransaction(async (tx) => {
    const asset = activeAsset(await tx.get(firestore.collection("mediaSourceAssets").doc(request.assetId)), source);
    async function selected(job, id) {
      if (!job) return null;
      assertSelectedTranscript(asset, source, { ...request, transcriptId: id }, job, renditionBucket);
      if (job.processingPolicy !== PAID_FALLBACK_POLICY || !["waiting", "ready"].includes(job.paidFallbackState))
        return job;
      if (!/^[a-f0-9]{64}$/.test(job.fallbackTranscriptId ?? "")) {
        throw new SourceMediaValidationError("Transcript fallback is unavailable", 409);
      }
      const child = (await tx.get(firestore.collection(TRANSCRIPT_JOBS).doc(job.fallbackTranscriptId))).data();
      assertSelectedTranscript(
        asset,
        source,
        { ...request, transcriptId: job.fallbackTranscriptId },
        child,
        renditionBucket,
      );
      if (
        child.provider !== "elevenlabs" ||
        child.identity.credentialScope !== "organization" ||
        child.languageCode !== job.languageCode ||
        child.maxSpeakers !== job.maxSpeakers
      ) {
        throw new SourceMediaValidationError("Transcript fallback changed", 409);
      }
      return child;
    }
    const collection = firestore.collection(TRANSCRIPT_JOBS);
    if (request.transcriptId)
      return selected((await tx.get(collection.doc(request.transcriptId))).data(), request.transcriptId);
    const query = collection
      .where("assetId", "==", asset.id)
      .where("languageCode", "==", request.languageCode)
      .where("maxSpeakers", "==", request.maxSpeakers);
    let legacy, newest;
    // Ready output remains the default while another provider is queued or failed.
    // Both scans are indexed and bounded; selected variants still use one direct read.
    for (const readyOnly of [true, false]) {
      const page = await tx.get(
        (readyOnly ? query.where("phase", "==", "ready") : query).orderBy("createdAt", "desc").limit(20),
      );
      for (const row of page.docs) {
        const candidate = row.data();
        if (candidate.languageCode !== request.languageCode || candidate.maxSpeakers !== request.maxSpeakers) continue;
        // Nobody asked for an automatic draft, so its progress and its failure are not the state of the video.
        if (candidate.automatic && candidate.phase !== "ready") continue;
        try {
          const result = await selected(candidate, row.id);
          if (result?.phase === "ready" || (!readyOnly && result?.active)) return result;
          if (!readyOnly) newest ??= result;
        } catch (error) {
          if (![404, 409].includes(error.status)) throw error;
        }
      }
      if (readyOnly) {
        // Older rows can lack createdAt and are omitted by an ordered query.
        const legacyId = transcriptId(asset, source.bucket, request);
        legacy = await selected((await tx.get(collection.doc(legacyId))).data(), legacyId);
        if (legacy?.phase === "ready") return legacy;
      }
    }
    // A failed fallback child must not hide its parent while Amazon is still running.
    const current = legacy?.active ? legacy : (newest ?? legacy);
    if (current?.active) return current;
    // The worker heard another language than the one of this read and changed the automatic draft to it. Like each ready
    // transcript, it goes before a request that failed.
    const heard = await tx.get(
      collection
        .where("assetId", "==", asset.id)
        .where("requestedLanguageCode", "==", request.languageCode)
        .where("phase", "==", "ready")
        .limit(20),
    );
    for (const row of heard.docs) {
      try {
        return await selected(row.data(), row.id);
      } catch (error) {
        if (![404, 409].includes(error.status)) throw error;
      }
    }
    return current ?? null;
  });
}

async function transcriptLogMetadata({ firestore, source, request, job, renditionBucket }) {
  const asset = activeAsset(await firestore.collection("mediaSourceAssets").doc(request.assetId).get(), source);
  assertSelectedTranscript(asset, source, request, job, renditionBucket);
  return {
    title: asset.name || asset.originalName || asset.objectKey.split("/").at(-1),
    assetId: asset.id,
    sourceVersion: asset.objectVersionId,
  };
}

function assertTranscriptRevision(job, revision, id = job?.id) {
  if (!job || job.phase !== "ready" || job.id !== id || (job.editRevision ?? 0) !== revision) {
    throw new SourceMediaValidationError("Transcript changed. Reload the transcript before saving", 409);
  }
}

// Approving an alignment keeps editRevision, so a read must also keep the same alignment selection.
function assertSameTranscriptOutputs(current, job) {
  assertTranscriptRevision(current, job.editRevision ?? 0, job.id);
  if (
    ["alignmentState", "alignmentRevision", "alignmentRequestId", "alignedOutputRequestId"].some(
      (field) => current[field] !== job[field],
    )
  ) {
    throw new SourceMediaValidationError("Transcript changed. Reload the transcript before saving", 409);
  }
}

async function withTranscriptWriteLease({ firestore, source, request, job, renditionBucket, log = console }, run) {
  const ref = firestore.collection(TRANSCRIPT_JOBS).doc(job.id);
  const owner = randomUUID();
  await firestore.runTransaction(async (tx) => {
    const asset = activeAsset(await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId)), source);
    const current = (await tx.get(ref)).data();
    assertSelectedTranscript(asset, source, { ...request, transcriptId: job.id }, current, renditionBucket);
    assertSameTranscriptOutputs(current, job);
    const now = Date.now();
    const leases = Object.fromEntries(
      Object.entries(current.exportWriteLeases ?? {}).filter(([, until]) => until > now),
    );
    // The cleanup transaction reads this same job before claiming its version.
    // Reading the current asset also excludes a writer admitted after promotion.
    tx.update(ref, { exportWriteLeases: { ...leases, [owner]: now + EXPORT_WRITE_LEASE_MS } });
  });
  try {
    return await run();
  } finally {
    try {
      await firestore.runTransaction(async (tx) => {
        const current = (await tx.get(ref)).data();
        if (!current?.exportWriteLeases?.[owner]) return;
        const leases = { ...current.exportWriteLeases };
        delete leases[owner];
        tx.update(ref, { exportWriteLeases: Object.keys(leases).length ? leases : FieldValue.delete() });
      });
    } catch {
      // The finite lease still fences cleanup when release is unavailable.
      log.warn("Transcript write lease release failed");
    }
  }
}

async function commitTranscriptEdit({
  firestore,
  source,
  request,
  job,
  editedOutputs,
  speakerNames,
  speakerRoles,
  actor,
  renditionBucket,
  audit = adminLogEntry,
}) {
  return firestore.runTransaction(async (tx) => {
    await assertTranscriptAuthority(tx, firestore, actor.uid);
    const asset = activeAsset(await tx.get(firestore.collection("mediaSourceAssets").doc(request.assetId)), source);
    assertSelectedTranscript(asset, source, request, job, renditionBucket);
    const ref = firestore.collection(TRANSCRIPT_JOBS).doc(job.id);
    const current = (await tx.get(ref)).data();
    assertSelectedTranscript(asset, source, request, current, renditionBucket);
    assertTranscriptRevision(current, request.revision, job.id);
    const at = new Date().toISOString();
    const alignmentReview =
      request.reviewed === true &&
      current.alignmentState === "review_required" &&
      current.alignmentRevision === request.revision &&
      typeof current.alignmentRequestId === "string" &&
      current.alignedOutputs?.["segments.json"];
    // Approving word timing keeps the revision, so a second press passes the revision check. It must
    // not count as a review of the words alone, which would remove the approved timing (#1921).
    if (
      request.reviewed === true &&
      !alignmentReview &&
      current.reviewedRevision === request.revision &&
      typeof current.alignmentRequestId === "string" &&
      current.reviewedAlignmentRequestId === current.alignmentRequestId
    ) {
      return current;
    }
    const changes = alignmentReview
      ? {
          editRevision: request.revision,
          reviewedRevision: request.revision,
          reviewedAt: at,
          reviewedBy: actor.uid,
          reviewedByName: requesterName(actor.displayName),
          reviewedAlignmentRequestId: current.alignmentRequestId,
          alignmentState: "ready",
          alignmentUpdatedAt: at,
          // Approved word timing replaces caption timing, so the caption approval ends.
          captionApproval: null,
        }
      : request.reviewed === true
        ? {
            editRevision: request.revision + 1,
            reviewedRevision: request.revision + 1,
            reviewedAt: at,
            reviewedBy: actor.uid,
            reviewedByName: requesterName(actor.displayName),
            reviewedAlignmentRequestId: null,
          }
        : {
            editedOutputs,
            speakerNames,
            speakerRoles: speakerRoles ?? current.speakerRoles ?? {},
            editRevision: request.revision + 1,
            editedAt: at,
            editedBy: actor.uid,
            // Moving or retiming a caption changes no transcript word, so a review of the words stays.
            ...(request.captions
              ? { reviewedRevision: current.reviewedRevision === request.revision ? request.revision + 1 : null }
              : { reviewedRevision: null, reviewedAt: null, reviewedBy: null, reviewedByName: null }),
            reviewedAlignmentRequestId: null,
            captionApproval: null,
          };
    if (!alignmentReview) {
      const alignmentRef =
        typeof current.alignmentRequestId === "string"
          ? firestore.collection(ALIGNMENT_JOBS).doc(current.alignmentRequestId)
          : null;
      const alignment = alignmentRef ? (await tx.get(alignmentRef)).data() : null;
      if (alignment?.active && alignment.transcriptId === current.id) {
        const holder = slotRef(firestore, alignment.workerId);
        const slot = (await tx.get(holder)).data();
        tx.update(alignmentRef, {
          active: false,
          phase: "stale",
          leaseToken: null,
          leaseUntil: 0,
          errorCode: "alignment_stale",
          updatedAt: at,
        });
        if (slot?.kind === "alignment" && slot.jobId === alignmentRef.id) {
          tx.update(holder, { kind: null, jobId: null, leaseUntil: 0 });
        }
      }
      Object.assign(changes, {
        alignmentRequestId: null,
        alignmentRevision: null,
        alignmentState: null,
        alignmentEligibleCount: null,
        alignmentUnavailableCount: null,
        alignmentUpdatedAt: null,
        alignedOutputs: null,
        alignedOutputRequestId: null,
      });
    }
    tx.update(ref, changes);
    enqueueVideoSearchShard(tx, firestore, asset.id, source.id);
    tx.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      audit({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: "media.transcript.edit",
        target: `${TRANSCRIPT_JOBS}/${job.id}`,
        before: { editRevision: request.revision },
        after: {
          editRevision: changes.editRevision,
          segmentEdits: request.segments.length,
          speakerNameEdits: Object.keys(request.speakerNames).length,
          speakerRoleEdits: Object.keys(request.speakerRoles ?? {}).length,
          captionEdits: request.captions?.length ?? 0,
          reviewed: request.reviewed === true,
          alignedTimingReview: Boolean(alignmentReview),
        },
      }),
    );
    return { ...current, ...changes };
  });
}

// Records approval of the exact caption file built from the segments the editor loaded.
// A repeat approval of the same version changes nothing.
async function commitCaptionApproval({
  firestore,
  source,
  request,
  job,
  segments,
  actor,
  renditionBucket,
  audit = adminLogEntry,
}) {
  const contentHash = captionVersion(segments, job.speakerNames ?? {});
  if (contentHash !== request.approveCaptions) {
    throw new SourceMediaValidationError("Captions changed. Reload the transcript before you approve them", 409);
  }
  return firestore.runTransaction(async (tx) => {
    await assertTranscriptAuthority(tx, firestore, actor.uid);
    const asset = activeAsset(await tx.get(firestore.collection("mediaSourceAssets").doc(request.assetId)), source);
    assertSelectedTranscript(asset, source, request, job, renditionBucket);
    const ref = firestore.collection(TRANSCRIPT_JOBS).doc(job.id);
    const current = (await tx.get(ref)).data();
    assertSelectedTranscript(asset, source, request, current, renditionBucket);
    assertSameTranscriptOutputs(current, job);
    if (current.captionApproval?.contentHash === contentHash) return current;
    const captionApproval = {
      contentHash,
      approvedBy: actor.uid,
      approvedByName: requesterName(actor.displayName),
      approvedAt: new Date().toISOString(),
    };
    tx.update(ref, { captionApproval });
    // Load after module initialization: the caption worker reads the transcript contract too.
    require("./public-video-captions").markCaptions({ firestore, transaction: tx, assetId: asset.id });
    tx.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      audit({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: "media.transcript.captions.approve",
        target: `${TRANSCRIPT_JOBS}/${job.id}`,
        before: { editRevision: request.revision, captionVersion: current.captionApproval?.contentHash ?? null },
        after: { editRevision: request.revision, captionVersion: contentHash },
      }),
    );
    return { ...current, captionApproval };
  });
}

async function claimTranscript(firestore, ref, source, now = Date.now()) {
  const leaseOwner = randomUUID();
  return firestore.runTransaction(async (tx) => {
    const job = (await tx.get(ref)).data();
    if (!job?.active || (job.provider !== undefined && job.provider !== "amazon-transcribe") || job.leaseUntil > now)
      return null;
    if (job.processingPolicy === PAID_FALLBACK_POLICY && job.paidFallbackState !== "amazon") return null;
    const asset = (await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId))).data();
    if (
      !sameOriginal(asset, job) ||
      source.bucket !== job.sourceBucket ||
      job.sourceId !== source.id ||
      !objectKeyWithinSource(source, job.sourceObjectKey)
    ) {
      releaseLocalQueue(tx, firestore, job);
      tx.update(
        ref,
        processingChanges(job, { active: false, phase: "stale", leaseUntil: 0, errorCode: "source_unavailable" }, now),
      );
      return null;
    }
    if (now - Date.parse(job.fallbackAt ?? job.createdAt) > 24 * 60 * 60 * 1000) {
      releaseLocalQueue(tx, firestore, job);
      tx.update(
        ref,
        processingChanges(
          job,
          { active: false, phase: "needs_reconciliation", errorCode: "processing_timeout", leaseUntil: 0 },
          now,
        ),
      );
      return null;
    }
    const amazonBudgetReservation = await admitAmazon({ tx, firestore, job, now });
    if (!amazonBudgetReservation || amazonBudgetReservation.blocked) {
      const requeued = await requeueLocalFallback(tx, firestore, ref, job, now);
      if (requeued) return null;
      tx.update(
        ref,
        processingChanges(job, { errorCode: amazonBudgetReservation?.blocked ?? "paid_budget_unavailable" }, now),
      );
      return null;
    }
    tx.update(ref, { leaseOwner, leaseUntil: now + LEASE_MS, amazonBudgetReservation });
    return { ...job, leaseOwner, amazonBudgetReservation };
  });
}

async function saveTranscript(firestore, ref, job, changes) {
  return firestore.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    if (
      !current?.active ||
      (current.provider !== undefined && current.provider !== "amazon-transcribe") ||
      current.leaseOwner !== job.leaseOwner
    )
      return false;
    const asset = (await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId))).data();
    if (!sameOriginal(asset, job)) {
      releaseLocalQueue(tx, firestore, current);
      tx.update(
        ref,
        processingChanges(current, { active: false, phase: "stale", leaseUntil: 0, errorCode: "source_unavailable" }),
      );
      return false;
    }
    if (changes.active === false) releaseLocalQueue(tx, firestore, current);
    tx.update(ref, processingChanges(current, changes));
    if (changes.phase === "ready") enqueueVideoSearchShard(tx, firestore, job.assetId, job.sourceId);
    return true;
  });
}

async function migratePendingTranscriptToLocal({
  firestore,
  ref,
  source,
  enabled,
  now = Date.now(),
  audit = adminLogEntry,
}) {
  if (!enabled) return false;
  return firestore.runTransaction(async (tx) => {
    const job = (await tx.get(ref)).data();
    // Only untouched legacy intents may change policy. Preserve cached edits and any paid-start intent.
    if (
      !job?.active ||
      job.phase !== "pending" ||
      job.provider !== undefined ||
      job.startIntentAt ||
      job.leaseUntil > now
    )
      return false;
    const asset = (await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId))).data();
    if (!sourceMatches(asset, job, source)) return false;
    const activeIds = await readLocalQueue(tx, firestore);
    reserveLocalQueue(tx, firestore, activeIds, job.id);
    tx.update(
      ref,
      processingChanges(
        job,
        {
          provider: "local",
          processingPolicy: "local-first-v1",
          localQueueSlot: true,
          localEngineRevision: LOCAL_ENGINE,
          policyMigrationAt: new Date(now).toISOString(),
          policyMigrationReason: "local_default_enabled",
          localQueuedAt: new Date(now).toISOString(),
          leaseOwner: null,
          leaseUntil: 0,
        },
        now,
      ),
    );
    tx.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      audit({
        actorUid: "system:transcript-policy",
        action: "media.transcript.policy",
        target: `${TRANSCRIPT_JOBS}/${job.id}`,
        before: { processingPolicy: "legacy-amazon" },
        after: { processingPolicy: "local-first-v1" },
      }),
    );
    return true;
  });
}

module.exports = {
  newTranscriptJob,
  withTranscriptWriteLease,
  assertSameTranscriptOutputs,
  TRANSCRIPT_JOBS,
  TRANSCRIPT_LIMITS,
  activeAsset,
  requestTranscript,
  getTranscriptJob,
  claimTranscript,
  saveTranscript,
  transcriptLogMetadata,
  assertTranscriptRevision,
  commitTranscriptEdit,
  commitCaptionApproval,
  migratePendingTranscriptToLocal,
};

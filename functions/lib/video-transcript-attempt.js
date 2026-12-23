"use strict";

const { SourceMediaValidationError } = require("./source-media-contract");
const { sourceMatches, savedSourceMatches } = require("./video-transcript-worker");
const { createHash } = require("node:crypto");
const { PAID_FALLBACK_POLICY } = require("./video-transcript-fallback-policy");

const TERMINAL_PHASES = new Set(["ready", "failed", "needs_reconciliation", "cancelled", "stale"]);
const FREE_RETRY_LIMITS = "mediaSourceTranscriptFreeRetryLimits";
const JOB_ID = /^[a-f0-9]{64}$/;

function parseNewAttempt(value, attemptKey) {
  if (value !== undefined && (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))) {
    throw new SourceMediaValidationError("Previous transcript is invalid");
  }
  if (
    attemptKey !== undefined &&
    (!value ||
      typeof attemptKey !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(attemptKey))
  ) {
    throw new SourceMediaValidationError("Transcript attempt key is invalid");
  }
  return value === undefined ? {} : { newAttemptOf: value, ...(attemptKey ? { attemptKey } : {}) };
}

async function transcriptAttempt(tx, firestore, asset, source, newAttemptOf, attemptKey) {
  if (!newAttemptOf) return {};
  const previous = (await tx.get(firestore.collection("mediaSourceTranscriptJobs").doc(newAttemptOf))).data();
  if (
    !previous ||
    previous.id !== newAttemptOf ||
    previous.assetId !== asset.id ||
    !savedSourceMatches(asset, previous, source)
  ) {
    throw new SourceMediaValidationError("Previous transcript is not available for this video", 409);
  }
  if (previous.active !== false || !TERMINAL_PHASES.has(previous.phase)) {
    throw new SourceMediaValidationError("Wait for the previous transcript request to finish", 409);
  }
  const generation = (previous.attemptGeneration ?? previous.identity?.attemptGeneration ?? 0) + 1;
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new SourceMediaValidationError("Transcript attempt is unavailable", 409);
  }
  return { attemptGeneration: generation, previousTranscriptId: newAttemptOf, ...(attemptKey ? { attemptKey } : {}) };
}

async function readAttemptSlot(tx, firestore, asset, source, request) {
  const id = createHash("sha256")
    .update(
      JSON.stringify([
        "transcript-attempt-slot-v1",
        source.id,
        source.bucket,
        asset.id,
        asset.objectKey,
        asset.objectVersionId,
        asset.sizeBytes,
        request.languageCode,
        request.maxSpeakers,
      ]),
    )
    .digest("hex");
  const ref = firestore.collection("mediaSourceTranscriptAttempts").doc(id);
  const activeId = (await tx.get(ref)).data()?.activeId;
  const job = activeId ? (await tx.get(firestore.collection("mediaSourceTranscriptJobs").doc(activeId))).data() : null;
  if (activeId && (!job || job.id !== activeId)) {
    throw new SourceMediaValidationError("Transcript request history needs an administrator's check", 503);
  }
  if (job?.active) return { ref, job };
  // Adopt in-flight work admitted before attempt slots existed, without resetting it.
  const page = await tx.get(
    firestore
      .collection("mediaSourceTranscriptJobs")
      .where("assetId", "==", asset.id)
      .where("active", "==", true)
      .limit(20),
  );
  const existing = page.docs
    .map((row) => row.data())
    .find(
      (value) =>
        value.languageCode === request.languageCode &&
        value.maxSpeakers === request.maxSpeakers &&
        sourceMatches(asset, value, source),
    );
  if (!existing && page.docs.length === 20) {
    throw new SourceMediaValidationError("Transcript request history needs an administrator's check", 503);
  }
  return { ref, job: existing ?? null, last: job && sourceMatches(asset, job, source) ? job : null };
}

// A page that was open before the last attempt finished still names the older transcript. Return the
// finished attempt instead of buying the same one again (#1921). A failed attempt can be repeated.
function finishedAttempt(slot, request, provider, credential) {
  const last = slot?.last;
  const previousId = last?.previousTranscriptId ?? last?.identity?.previousTranscriptId;
  const sameCredential =
    !credential ||
    (last?.identity?.credentialId === credential.id && last.identity.credentialRevision === credential.revision);
  return request.newAttemptOf &&
    last?.phase === "ready" &&
    last.provider === provider &&
    previousId === request.newAttemptOf &&
    sameCredential
    ? last
    : null;
}

function assertAttemptProvider(job, provider, credential) {
  const samePolicy =
    provider === "local"
      ? job.requestedProvider === "local"
      : provider !== "amazon-transcribe" ||
        job.processingPolicy !== PAID_FALLBACK_POLICY ||
        job.paidFallbackState === "amazon";
  if (
    !samePolicy ||
    job.provider !== provider ||
    (credential &&
      (job.identity?.credentialId !== credential.id || job.identity?.credentialRevision !== credential.revision))
  ) {
    throw new SourceMediaValidationError(
      "Another transcript request is processing for this video. Check saved transcripts",
      409,
    );
  }
}

function limitError() {
  return new SourceMediaValidationError("Free transcript retry limits need an administrator's check", 503);
}

// One free retry of the same earlier transcript runs at a time. Nothing counts retries per person or per day.
async function readFreeRetrySlot(tx, firestore, previousTranscriptId) {
  const ref = firestore.collection(FREE_RETRY_LIMITS).doc(
    createHash("sha256")
      .update(JSON.stringify(["free-transcript-retry-predecessor-v1", previousTranscriptId]))
      .digest("hex"),
  );
  const snapshot = await tx.get(ref);
  if (!snapshot.exists) return ref;
  const record = snapshot.data();
  if (
    !record ||
    Object.keys(record).sort().join(",") !== "activeId,kind,previousTranscriptId" ||
    record.kind !== "predecessor" ||
    record.previousTranscriptId !== previousTranscriptId ||
    !JOB_ID.test(record.activeId)
  ) {
    throw limitError();
  }
  const job = (await tx.get(firestore.collection("mediaSourceTranscriptJobs").doc(record.activeId))).data();
  if (
    !job ||
    job.id !== record.activeId ||
    job.provider !== "local" ||
    job.requestedProvider !== "local" ||
    job.previousTranscriptId !== previousTranscriptId ||
    typeof job.active !== "boolean" ||
    job.active === TERMINAL_PHASES.has(job.phase)
  ) {
    throw limitError();
  }
  if (job.active) {
    throw new SourceMediaValidationError("A free transcript retry is already active for this earlier request", 429);
  }
  return ref;
}

function reserveFreeRetrySlot(tx, ref, previousTranscriptId, id) {
  tx.set(ref, { kind: "predecessor", previousTranscriptId, activeId: id });
}

module.exports = {
  parseNewAttempt,
  transcriptAttempt,
  readAttemptSlot,
  finishedAttempt,
  assertAttemptProvider,
  readFreeRetrySlot,
  reserveFreeRetrySlot,
};

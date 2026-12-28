"use strict";

const { enqueueVideoSearchShard } = require("./video-search-outbox");

const { randomUUID, createHash } = require("node:crypto");
const logger = require("firebase-functions/logger");
const { sameOriginal } = require("./video-preview-job");
const { isOtherViewingCopy } = require("./source-media-rendition");
const { objectKeyWithinSource } = require("./media-sources");
const { processingChanges } = require("./video-processing-status");
const { PAID_FALLBACK_POLICY } = require("./video-transcript-fallback-policy");

const { cancelDraft, releaseLocalQueue } = require("./video-transcript-local-queue");
const { readReplaceable } = require("./video-transcript-rerun");
const { clearLocalFailures, countLocalFailure } = require("./local-transcript-failures");
const { NAME_CHECKS, countMonth, namesToHear, queueNameCheck, spelledNames } = require("./video-transcript-names");
const { passagesToCheck } = require("./video-transcript-name-passages");
const { readCloseNames } = require("./video-transcript-site-names");
const JOBS = "mediaSourceTranscriptJobs";
const WORKERS = "mediaTranscriptWorkers";
const WORKER_ID = "node-gpu-b";
const LOCAL_ENGINE = "faster-whisper-large-v3-pyannote-community-1-v1";
const PRIMARY_WORKER = Object.freeze({ id: WORKER_ID, rank: 0 });
const LEASE_MS = 120_000;
// The ids of these sounds fit in the 8 KB of a claim. MAX_SOUNDS in worker.py is the same number.
const MAX_SOUNDS = 100;
// A restart of one machine, or of the relay in front of all of them, takes a few minutes.
const WORKER_AWAY_MS = 5 * 60_000;
const MAX_LOCAL_FAILURES = 3;
const STAGES = new Set(["downloading", "preparing", "transcribing", "aligning", "diarizing", "finalizing"]);
const UNSUPPORTED_LANGUAGE = "language_unsupported";
const REPEATED_WORDS = "repeated_words";
// Other work took the GPU or its memory before the job started. The job goes back, and this is not a failed attempt.
const WORKER_BUSY = "worker_busy";
const FAILURES = new Set([
  "local_processing_failed",
  "local_model_unavailable",
  "local_input_failed",
  UNSUPPORTED_LANGUAGE,
  REPEATED_WORDS,
  WORKER_BUSY,
]);
const LANGUAGES = new Set(["en-US", "es-US"]);
// A transcript is doubtful when more than this share of its words have a low confidence, or when it has no words
// for this many seconds of speech in a row, or when a phrase still loops after a second try. The share comes from a trial of 20 videos: 22% in the one unusable
// draft, 0% to 12% in the others. The seconds are an estimate. Each job keeps the numbers, to check the limits.
const LOW_CONFIDENCE = 0.5;
const DOUBTFUL_WORD_SHARE = 0.15;
const DOUBTFUL_MISSED_SECONDS = 10;
// A transcript that repeats one word this much is a failed attempt. The worker checks the same rule before it sends a
// result, and its worker.py gives the reason for the numbers. An older worker sends the result, so it is checked here.
const REPEATED_WORD_SHARE = 0.5;
const MIN_REPEATED_WORDS = 30;
const invalid = (message = "Worker request is invalid", status = 400) => Object.assign(new Error(message), { status });
const tokenHash = (token) => createHash("sha256").update(token).digest("hex");
const slotRef = (firestore, workerId = WORKER_ID) => firestore.collection(WORKERS).doc(workerId);
/** Each worker owns one slot. Its rank says who takes a job: see isItsTurn. */
function setSlot(tx, firestore, worker, fields) {
  tx.set(slotRef(firestore, worker.id), { kind: null, jobId: null, leaseUntil: 0, ...fields, rank: worker.rank });
}
async function readSlots(tx, firestore) {
  return (await tx.get(firestore.collection(WORKERS).limit(20))).docs.map((doc) => ({ ...doc.data(), id: doc.id }));
}
const triedOut = (job) => (job.localFailureCount ?? 0) >= MAX_LOCAL_FAILURES;
// Every worker on the transcription computer has this rank. The other computers are the own computers of staff, so they
// only help when that one cannot, and they never make automatic drafts.
const MAIN_RANK = 0;
const canTry = (job, worker) =>
  !triedOut(job) &&
  !(job.localFailedWorkers ?? []).includes(worker.id) &&
  (!job.automatic || worker.rank === MAIN_RANK);
/** Sorts an automatic draft behind every staff request. */
const staffFirst = (a, b) => Number(Boolean(a.data().automatic)) - Number(Boolean(b.data().automatic));
const failedWorkersWith = (job, workerId) => [...new Set([...(job.localFailedWorkers ?? []), workerId])];
const seenSince = (slot, time) => slot.lastSeenAt > time;
/**
 * Another computer takes a job only when no main worker is here and able to work, or when the job failed on each one
 * that is. A busy one has other work on its GPU, and nobody knows for how long.
 */
const isItsTurn = (worker, slots, failedWorkers, now) =>
  worker.rank === MAIN_RANK ||
  slots
    .filter((slot) => slot.rank === MAIN_RANK && !slot.busy && seenSince(slot, now - WORKER_AWAY_MS))
    .every(({ id }) => failedWorkers.includes(id));
const someWorkerCanTry = (slots, job, now) =>
  slots.some((slot) => seenSince(slot, now - WORKER_AWAY_MS) && canTry(job, slot));

function originalMatches(asset, job, source) {
  return (
    sameOriginal(asset, job) &&
    source?.id === job.sourceId &&
    source.bucket === job.sourceBucket &&
    objectKeyWithinSource(source, job.sourceObjectKey)
  );
}
function sourceMatches(asset, job, source) {
  const web = asset?.rendition?.web;
  return (
    originalMatches(asset, job, source) &&
    asset.rendition?.state === "ready" &&
    web?.objectKey === job.input?.objectKey &&
    web?.objectVersionId === job.input?.objectVersionId &&
    web?.sizeBytes === job.input?.sizeBytes
  );
}
/** Finished work stays usable when staff make another viewing copy of the same original. New work uses sourceMatches. */
function savedSourceMatches(asset, job, source) {
  return (
    sourceMatches(asset, job, source) ||
    (originalMatches(asset, job, source) &&
      asset.rendition?.state === "ready" &&
      isOtherViewingCopy({ ...asset, id: job.assetId }, job.input?.objectKey))
  );
}
/**
 * The saved transcript with the viewing copy that word alignment must read now, or null when
 * the original changed. The copy the transcript was made from may already be deleted.
 */
function transcriptOnCurrentCopy(asset, job, source) {
  if (!job || !savedSourceMatches(asset, job, source)) return null;
  const { objectKey, objectVersionId, sizeBytes } = asset.rendition.web;
  return { ...job, input: { ...job.input, objectKey, objectVersionId, sizeBytes } };
}
function validLease(job, request, worker, now) {
  return (
    job?.active &&
    job.provider === "local" &&
    job.workerId === worker.id &&
    job.localLeaseToken === request.leaseToken &&
    job.localLeaseUntil > now
  );
}
function parseWorkerRequest(operation, body) {
  const fields = {
    claim: ["busy", "names", "sounds"],
    heartbeat: ["jobId", "leaseToken", "stage", "processedSeconds"],
    complete: [
      "jobId",
      "leaseToken",
      "engineRevision",
      "segments",
      "missedSpeechSeconds",
      "loopedWords",
      "spokenLanguage",
    ],
    fail: ["jobId", "leaseToken", "errorCode"],
  }[operation];
  if (
    !fields ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !fields.includes(key))
  )
    throw invalid();
  if (operation === "claim") {
    if (["busy", "names"].some((key) => body[key] !== undefined && typeof body[key] !== "boolean")) throw invalid();
    const { sounds = [] } = body;
    const isId = (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
    if (!Array.isArray(sounds) || sounds.length > MAX_SOUNDS || !sounds.every(isId)) throw invalid();
    // An older worker does not say that it can check names, and keeps no sounds.
    return { busy: body.busy === true, names: body.names === true, sounds };
  }
  if (
    typeof body.jobId !== "string" ||
    !/^[a-f0-9]{64}$/.test(body.jobId) ||
    typeof body.leaseToken !== "string" ||
    !/^[a-f0-9-]{36}$/.test(body.leaseToken)
  )
    throw invalid();
  if (
    operation === "heartbeat" &&
    (!STAGES.has(body.stage) ||
      (body.processedSeconds !== undefined && (!Number.isFinite(body.processedSeconds) || body.processedSeconds < 0)))
  )
    throw invalid();
  if (operation === "fail" && !FAILURES.has(body.errorCode)) throw invalid();
  if (
    operation === "complete" &&
    (body.engineRevision !== LOCAL_ENGINE ||
      !Array.isArray(body.segments) ||
      (body.missedSpeechSeconds !== undefined &&
        (!Number.isFinite(body.missedSpeechSeconds) || body.missedSpeechSeconds < 0)) ||
      (body.loopedWords !== undefined && (!Number.isSafeInteger(body.loopedWords) || body.loopedWords < 0)) ||
      (body.spokenLanguage !== undefined && !LANGUAGES.has(body.spokenLanguage)))
  )
    throw invalid();
  return body;
}
function validateSegments(segments, job) {
  if (!Array.isArray(segments) || segments.length > 50000) throw invalid("Transcript result is invalid");
  let previous = -1;
  let wordCount = 0;
  const normalized = [];
  for (const segment of segments) {
    if (
      !segment ||
      typeof segment !== "object" ||
      Array.isArray(segment) ||
      Object.keys(segment).some(
        (key) =>
          !["startSeconds", "endSeconds", "speaker", "text", "words", "speakerUncertain", "overlappingSpeech"].includes(
            key,
          ),
      ) ||
      !Number.isFinite(segment.startSeconds) ||
      !Number.isFinite(segment.endSeconds) ||
      segment.startSeconds < previous ||
      segment.startSeconds < 0 ||
      segment.startSeconds >= job.durationSeconds ||
      segment.endSeconds <= segment.startSeconds ||
      segment.endSeconds > job.durationSeconds + 0.1 ||
      (segment.speaker !== "unknown" &&
        (!/^spk_(?:0|[1-9]\d?)$/.test(segment.speaker) || Number(segment.speaker.slice(4)) >= job.maxSpeakers)) ||
      ["speakerUncertain", "overlappingSpeech"].some(
        (key) => segment[key] !== undefined && typeof segment[key] !== "boolean",
      ) ||
      (segment.speaker === "unknown" && segment.speakerUncertain !== true) ||
      typeof segment.text !== "string" ||
      !segment.text.trim() ||
      segment.text.length > 16000 ||
      [...segment.text].some((character) => {
        const code = character.charCodeAt(0);
        return (code < 32 && ![9, 10, 13].includes(code)) || code === 127;
      })
    )
      throw invalid("Transcript result is invalid");
    wordCount += validateWords(segment);
    if (wordCount > 200000) throw invalid("Transcript result is invalid");
    if (segment.words?.some((word) => word.startSeconds > job.durationSeconds))
      throw invalid("Transcript word timing is invalid");
    // Small model rounding at EOF must not create saved timings outside the
    // viewing copy. Preserve text and reject words that start beyond its end.
    normalized.push({
      ...segment,
      endSeconds: Math.min(segment.endSeconds, job.durationSeconds),
      ...(segment.words
        ? {
            words: segment.words.map((word) => ({
              ...word,
              endSeconds: Math.min(word.endSeconds, job.durationSeconds),
            })),
          }
        : {}),
    });
    previous = segment.startSeconds;
  }
  return normalized;
}
function validateWords(segment) {
  if (segment.words === undefined) return 0;
  if (!Array.isArray(segment.words) || !segment.words.length || segment.words.length > 4000)
    throw invalid("Transcript word timing is invalid");
  let previous = segment.startSeconds;
  for (const word of segment.words) {
    if (
      !word ||
      typeof word !== "object" ||
      Array.isArray(word) ||
      Object.keys(word).some((key) => !["startSeconds", "endSeconds", "text", "confidence"].includes(key)) ||
      !Number.isFinite(word.startSeconds) ||
      !Number.isFinite(word.endSeconds) ||
      word.startSeconds < previous ||
      word.endSeconds < word.startSeconds ||
      word.endSeconds > segment.endSeconds ||
      (word.confidence !== undefined &&
        (!Number.isFinite(word.confidence) || word.confidence < 0 || word.confidence > 1)) ||
      typeof word.text !== "string" ||
      !word.text.trim() ||
      word.text.length > 16000 ||
      Array.from(word.text).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    ) {
      throw invalid("Transcript word timing is invalid");
    }
    previous = word.startSeconds;
  }
  return segment.words.length;
}
/** Whether most words only repeat the word before them. */
function repeatsOneWord(segments) {
  const words = segments.flatMap(({ words: timed, text }) => timed?.map((word) => word.text) ?? text.split(/\s+/));
  // A word of only signs, such as "!!!", stays as it is.
  const keys = words
    .map((word) => word.trim().toLowerCase())
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, "") || word);
  const repeated = keys.filter((key, index) => index > 0 && key === keys[index - 1]).length;
  return repeated >= MIN_REPEATED_WORDS && repeated > REPEATED_WORD_SHARE * keys.length;
}
/** How far a person can trust the words. A word without a confidence counts as certain. */
function transcriptQuality(segments, missedSpeechSeconds = 0, loopedWords = 0) {
  const words = segments.flatMap((segment) => segment.words ?? []);
  const low = words.filter((word) => word.confidence < LOW_CONFIDENCE).length;
  const lowConfidenceShare = words.length ? low / words.length : 0;
  return {
    lowConfidenceShare,
    missedSpeechSeconds,
    loopedWords,
    doubtful:
      lowConfidenceShare > DOUBTFUL_WORD_SHARE || missedSpeechSeconds >= DOUBTFUL_MISSED_SECONDS || loopedWords > 0,
  };
}
/** Whether a transcription or a word alignment waits or runs. A job is active from the transaction that creates it. */
async function openWork(firestore) {
  const active = (name) => firestore.collection(name).where("active", "==", true);
  const open = await Promise.all([
    active(JOBS).where("provider", "==", "local").limit(1).get(),
    active("mediaSourceTranscriptAlignmentJobs").limit(1).get(),
  ]);
  return open.some(({ docs }) => docs.length > 0);
}
/** True when a claim has nothing to find. The slot still says that this worker is alive. */
async function nothingToClaim({ firestore, worker, request, now }) {
  if (await openWork(firestore)) return false;
  await slotRef(firestore, worker.id).set({ rank: worker.rank, lastSeenAt: now, busy: request.busy }, { merge: true });
  return true;
}
async function claimLocalJob({
  firestore,
  source,
  worker = PRIMARY_WORKER,
  request = { busy: false },
  audioRequired = false,
  now = Date.now(),
}) {
  const candidates = await firestore
    .collection(JOBS)
    .where("active", "==", true)
    .where("provider", "==", "local")
    .orderBy("createdAt", "asc")
    .limit(100)
    .get();
  return firestore.runTransaction(async (tx) => {
    const slots = await readSlots(tx, firestore);
    const slot = slots.find(({ id }) => id === worker.id);
    if (slot?.jobId && slot.leaseUntil > now && slot.kind && slot.kind !== "transcription") return null;
    const leased = Boolean(slot?.jobId && slot.leaseUntil > now);
    if (request.busy && !leased) {
      // Other work fills this machine. It stays known as alive, and another worker takes the job.
      setSlot(tx, firestore, worker, { lastSeenAt: now, busy: true });
      return null;
    }
    const betterWorkerIsFree = (job) =>
      slots.some(
        (other) =>
          other.rank < worker.rank &&
          seenSince(other, now - LEASE_MS) &&
          !other.busy &&
          !(other.jobId && other.leaseUntil > now) &&
          canTry(job, other),
      );
    const mayTake = (job) => canTry(job, worker) && isItsTurn(worker, slots, job.localFailedWorkers ?? [], now);
    const audioWaits = (job) => audioRequired && !job.audioInput;
    // Jobs that wait for their audio, another worker or the paid service must not hide the jobs behind them.
    const claimable = candidates.docs
      .filter((doc) => mayTake(doc.data()))
      .sort((a, b) => Number(audioWaits(a.data())) - Number(audioWaits(b.data())) || staffFirst(a, b))
      .slice(0, 10);
    const refs = leased ? [firestore.collection(JOBS).doc(slot.jobId)] : claimable.map((doc) => doc.ref);
    const records = [];
    for (const ref of refs) {
      const job = (await tx.get(ref)).data();
      const asset = job ? (await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId))).data() : null;
      records.push({ ref, job, asset });
    }
    let claimed = null;
    for (const { ref, job, asset } of records) {
      if (!job?.active || job.provider !== "local") continue;
      if (!sourceMatches(asset, job, source)) {
        releaseLocalQueue(tx, firestore, job);
        tx.update(ref, processingChanges(job, { active: false, phase: "stale", errorCode: "source_unavailable" }, now));
        continue;
      }
      if (audioWaits(job)) continue;
      // A lost claim response may be recovered, but an expired lease is never revived.
      if (job.localLeaseToken) {
        if (job.localLeaseUntil > now && job.workerId === worker.id && slot?.jobId === job.id) {
          claimed = job;
          break;
        }
        continue;
      }
      if (!mayTake(job) || betterWorkerIsFree(job)) continue;
      const leaseToken = randomUUID();
      const changes = processingChanges(
        job,
        {
          phase: "running",
          processingStage: "preparing",
          workerId: worker.id,
          ...(job.audioInput ? { audioReadLeaseUntil: now + LEASE_MS } : {}),
          localLeaseToken: leaseToken,
          localAttemptId: tokenHash(leaseToken),
          localLeaseUntil: now + LEASE_MS,
          localStage: "downloading",
        },
        now,
      );
      tx.update(ref, changes);
      claimed = { ...job, ...changes };
      break;
    }
    setSlot(tx, firestore, worker, {
      kind: claimed ? "transcription" : null,
      lastSeenAt: now,
      jobId: claimed?.id ?? null,
      leaseUntil: claimed?.localLeaseUntil ?? 0,
    });
    return claimed;
  });
}
async function withLocalLease({ firestore, source, worker = PRIMARY_WORKER, request, now = Date.now(), mutate }) {
  return firestore.runTransaction(async (tx) => {
    const ref = firestore.collection(JOBS).doc(request.jobId);
    const job = (await tx.get(ref)).data();
    const asset = job ? (await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId))).data() : null;
    const slot = (await tx.get(slotRef(firestore, worker.id))).data();
    if (!job || !sourceMatches(asset, job, source)) throw invalid("Video is no longer available", 409);
    if (job.phase === "ready" && job.completedLocalLeaseHash === tokenHash(request.leaseToken))
      return { job, completed: true };
    if (
      !validLease(job, request, worker, now) ||
      slot?.jobId !== job.id ||
      slot.leaseUntil <= now ||
      (slot.kind !== undefined && slot.kind !== "transcription")
    )
      throw invalid("Worker lease expired", 409);
    return mutate({ tx, ref, job, asset, now });
  });
}
async function heartbeatLocalJob(args) {
  return withLocalLease({
    ...args,
    mutate: ({ tx, ref, job, now }) => {
      if (args.request.processedSeconds > job.durationSeconds) throw invalid();
      const changes = processingChanges(
        job,
        {
          localLeaseUntil: now + LEASE_MS,
          localStage: args.request.stage,
          ...(job.audioInput ? { audioReadLeaseUntil: now + LEASE_MS } : {}),
          processingStage:
            args.request.stage === "finalizing"
              ? "finalizing"
              : ["downloading", "preparing"].includes(args.request.stage)
                ? "preparing"
                : "processing",
          ...(args.request.processedSeconds === undefined
            ? {}
            : { localProcessedSeconds: args.request.processedSeconds }),
        },
        now,
      );
      tx.update(ref, changes);
      setSlot(tx, args.firestore, args.worker ?? PRIMARY_WORKER, {
        kind: "transcription",
        lastSeenAt: now,
        jobId: job.id,
        leaseUntil: now + LEASE_MS,
      });
      return { job: { ...job, ...changes } };
    },
  });
}
function fallbackChanges(job, reason, now, enabled) {
  return processingChanges(
    job,
    {
      provider: enabled ? "amazon-transcribe" : "local",
      phase: enabled ? "pending" : "needs_reconciliation",
      ...(enabled && job.processingPolicy === PAID_FALLBACK_POLICY ? { paidFallbackState: "pending" } : {}),
      active: enabled,
      processingStage: enabled ? "queued" : "needs_attention",
      fallbackReason: reason,
      fallbackAt: new Date(now).toISOString(),
      errorCode: enabled ? null : reason,
      localLeaseToken: null,
      localLeaseUntil: 0,
      leaseOwner: null,
      leaseUntil: 0,
    },
    now,
  );
}
/** The job waits for a local worker again. */
function localRetryChanges(job, changes, now) {
  return processingChanges(
    job,
    {
      phase: "pending",
      processingStage: "queued",
      localLeaseToken: null,
      localLeaseUntil: 0,
      localStage: null,
      localProcessedSeconds: null,
      ...changes,
    },
    now,
  );
}
/** The next free worker tries a failed job. Paid providers come after the last one. */
async function failLocalJob(args) {
  const worker = args.worker ?? PRIMARY_WORKER;
  return withLocalLease({
    ...args,
    mutate: async ({ tx, ref, job, now }) => {
      if (args.request.errorCode === WORKER_BUSY) {
        tx.update(ref, localRetryChanges(job, {}, now));
        setSlot(tx, args.firestore, worker, { lastSeenAt: now, busy: true });
        return { fallback: false, retry: true };
      }
      // The recording is the reason, not the worker, so no other worker tries it.
      if (args.request.errorCode === UNSUPPORTED_LANGUAGE) {
        releaseLocalQueue(tx, args.firestore, job);
        const ended = { phase: "failed", active: false, localLeaseToken: null, localLeaseUntil: 0 };
        tx.update(ref, processingChanges(job, { ...ended, errorCode: UNSUPPORTED_LANGUAGE }, now));
        setSlot(tx, args.firestore, worker, { lastSeenAt: now });
        return { fallback: false };
      }
      const attempts = {
        localFailureCount: (job.localFailureCount ?? 0) + 1,
        localFailedWorkers: failedWorkersWith(job, worker.id),
      };
      const slots = await readSlots(tx, args.firestore);
      await countLocalFailure(tx, args.firestore, worker.id, job, args.request.errorCode, now);
      // Another GPU job can ruin the words, so the same worker may try again when no other one can.
      const { localFailureCount } = attempts;
      const tries = args.request.errorCode === REPEATED_WORDS ? [attempts, { localFailureCount }] : [attempts];
      const next = tries.find((changes) => someWorkerCanTry(slots, { ...job, ...changes }, now));
      if (next) {
        tx.update(ref, localRetryChanges(job, next, now));
        setSlot(tx, args.firestore, worker, { lastSeenAt: now });
        return { fallback: false, retry: true };
      }
      const fallback = args.fallbackEnabled && job.requestedProvider !== "local";
      if (!fallback) releaseLocalQueue(tx, args.firestore, job);
      tx.update(ref, {
        ...fallbackChanges(job, args.request.errorCode, now, fallback),
        ...attempts,
        ...(!fallback
          ? {
              localAttemptId: tokenHash(job.localLeaseToken),
              cleanupWriterSettlement: {
                provider: "local",
                jobId: job.id,
                attemptId: tokenHash(job.localLeaseToken),
                workerId: worker.id,
                status: "FAILED",
                at: new Date(now).toISOString(),
              },
            }
          : {}),
      });
      setSlot(tx, args.firestore, args.worker ?? PRIMARY_WORKER, { lastSeenAt: now });
      return { fallback };
    },
  });
}
async function completeLocalJob(args) {
  const worker = args.worker ?? PRIMARY_WORKER;
  const checked = await withLocalLease({ ...args, mutate: ({ job }) => ({ job }) });
  // The worker keeps its sound for the second run over the names. It also hears this when it sends its result again.
  const answer = async () => {
    const mayKeep = worker.rank === MAIN_RANK && Boolean(checked.job.audioInput);
    const check = mayKeep ? await args.firestore.collection(NAME_CHECKS).doc(checked.job.id).get() : null;
    return { completed: true, keepSound: check?.data()?.active === true };
  };
  if (checked.completed) return answer();
  const { spokenLanguage, missedSpeechSeconds, loopedWords } = args.request;
  // A worker that did not listen for the language can write a Spanish video with English settings.
  if (checked.job.automatic && !spokenLanguage) throw invalid("Transcript result is invalid");
  const segments = validateSegments(args.request.segments, checked.job);
  if (repeatsOneWord(segments)) {
    await failLocalJob({ ...args, request: { ...args.request, errorCode: REPEATED_WORDS } });
    // The attempt is over, so the worker must not report it again.
    throw invalid("Transcript repeats one word", 409);
  }
  await args.assertBillingEnabled();
  const outputs = await args.writeExports(checked.job, segments);
  const closeNames = await readCloseNames({ firestore: args.firestore, segments, assetId: checked.job.assetId }).catch(
    (error) => {
      // The transcript is done, and the names only help staff.
      (args.log ?? logger).warn("Names of the site were not read", {
        jobId: checked.job.id,
        code: error?.code ?? null,
      });
      return [];
    },
  );
  const names = namesToHear({ ...checked.job, closeNames });
  const hasPassages = passagesToCheck(segments, names, closeNames).length > 0;
  await withLocalLease({
    ...args,
    now: args.clock?.() ?? Date.now(),
    mutate: async ({ tx, ref, job, asset, now }) => {
      // Staff can take the new run over. Then both transcripts are theirs.
      const id = job.automatic ? job.replacesTranscriptId : null;
      const old = id
        ? await readReplaceable((query) => tx.get(query), { firestore: args.firestore, id, asset, now })
        : null;
      if (id && !old) {
        // A person worked on the old draft during the run, so it stays the only one.
        cancelDraft(tx, args.firestore, job, now);
        setSlot(tx, args.firestore, worker, { lastSeenAt: now });
        return { completed: true };
      }
      if (old)
        tx.update(
          args.firestore.collection(JOBS).doc(id),
          processingChanges(old, { phase: "stale", replacedByTranscriptId: job.id }, now),
        );
      const nameSpelling = spelledNames(asset, segments);
      countMonth(tx, args.firestore, nameSpelling, now);
      if (hasPassages) queueNameCheck(tx, args.firestore, { ...job, closeNames }, now);
      releaseLocalQueue(tx, args.firestore, job);
      tx.update(
        ref,
        processingChanges(
          job,
          {
            phase: "ready",
            active: false,
            outputs,
            totalSegments: segments.length,
            nameSpelling,
            closeNames,
            ...transcriptQuality(segments, missedSpeechSeconds, loopedWords),
            ...(spokenLanguage && spokenLanguage !== job.languageCode
              ? { languageCode: spokenLanguage, requestedLanguageCode: job.languageCode }
              : {}),
            actualEngineRevision: LOCAL_ENGINE,
            completedLocalLeaseHash: tokenHash(args.request.leaseToken),
            localLeaseToken: null,
            localLeaseUntil: 0,
            errorCode: null,
          },
          now,
        ),
      );
      enqueueVideoSearchShard(tx, args.firestore, job.assetId, job.sourceId);
      clearLocalFailures(tx, args.firestore, worker.id);
      setSlot(tx, args.firestore, worker, { lastSeenAt: now });
      return { completed: true };
    },
  });
  return answer();
}
/** The worker stopped during the job. Count that, so a job that always stops a worker cannot repeat forever. */
function returnToLocalQueue(tx, ref, job, slots, now) {
  const localFailureCount = (job.localFailureCount ?? 0) + 1;
  const tried = { localFailureCount, localFailedWorkers: failedWorkersWith(job, job.workerId) };
  // Another free worker goes next. When there is none, the same worker may try again after its restart.
  const changes = someWorkerCanTry(slots, { ...job, ...tried }, now) ? tried : { localFailureCount };
  tx.update(ref, localRetryChanges(job, changes, now));
}
async function routeLocalFallback({
  firestore,
  ref,
  source,
  fallbackEnabled,
  audioRequired = false,
  now = Date.now(),
}) {
  return firestore.runTransaction(async (tx) => {
    const job = (await tx.get(ref)).data();
    if (!job?.active || job.provider !== "local")
      return Boolean(job?.active && (job.provider === undefined || job.provider === "amazon-transcribe"));
    const slots = await readSlots(tx, firestore);
    const asset = (await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId))).data();
    if (!sourceMatches(asset, job, source)) {
      releaseLocalQueue(tx, firestore, job);
      tx.update(ref, processingChanges(job, { active: false, phase: "stale", errorCode: "source_unavailable" }, now));
      return false;
    }
    // Preparation has a separate bounded lease. It is not a GPU outage.
    if (audioRequired && !job.audioInput && !job.localLeaseToken) return false;
    if (job.localLeaseToken && job.localLeaseUntil > now) return false;
    if (job.localLeaseToken) {
      await countLocalFailure(tx, firestore, job.workerId, job, "worker_stopped", now);
      if ((job.localFailureCount ?? 0) + 1 < MAX_LOCAL_FAILURES) {
        returnToLocalQueue(tx, ref, job, slots, now);
        return false;
      }
    } else {
      if (someWorkerCanTry(slots, job, now)) return false;
      if (Date.parse(job.localQueuedAt ?? job.createdAt) > now - WORKER_AWAY_MS) return false;
      // A local-only request has no other provider, so it waits in the queue until a worker returns.
      if (!triedOut(job) && job.requestedProvider === "local") return false;
    }
    if (job.requestedProvider === "local") fallbackEnabled = false;
    if (!fallbackEnabled) releaseLocalQueue(tx, firestore, job);
    tx.update(ref, {
      ...fallbackChanges(job, "local_worker_unavailable", now, fallbackEnabled),
      ...(job.localLeaseToken ? { localFailureCount: MAX_LOCAL_FAILURES } : {}),
    });
    return fallbackEnabled;
  });
}
module.exports = {
  JOBS,
  WORKERS,
  MAIN_RANK,
  canTry,
  isItsTurn,
  readSlots,
  staffFirst,
  WORKER_ID,
  PRIMARY_WORKER,
  LOCAL_ENGINE,
  LEASE_MS,
  MAX_SOUNDS,
  WORKER_AWAY_MS,
  WORKER_BUSY,
  localRetryChanges,
  slotRef,
  setSlot,
  triedOut,
  sourceMatches,
  savedSourceMatches,
  transcriptOnCurrentCopy,
  parseWorkerRequest,
  validateSegments,
  openWork,
  nothingToClaim,
  claimLocalJob,
  withLocalLease,
  heartbeatLocalJob,
  failLocalJob,
  completeLocalJob,
  routeLocalFallback,
};

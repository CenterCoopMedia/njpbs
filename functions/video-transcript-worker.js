"use strict";

const { createHash } = require("node:crypto");
const logger = require("firebase-functions/logger");
const { db } = require("./lib/firebase");
const { cmsOnRequest, secretsMatch, requestHeader } = require("./lib/cms-edge");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { assertBillingEnabled } = require("./lib/billing-state");
const { FUNCTION_SERVICE_ACCOUNT } = require("./source-media");
const { transcriptConfig } = require("./video-transcript-config");
const { createVideoTranscriptProcessor } = require("./lib/video-transcript-processor");
const worker = require("./lib/video-transcript-worker");
const alignment = require("./lib/video-transcript-alignment-job");
const { knownNamesFor } = require("./lib/video-transcript-names");
const nameCheck = require("./lib/video-transcript-name-check");

/**
 * The worker that owns this token, or null. The record holds the first worker in its own fields and
 * any other workers in `workers`. A lower rank takes jobs first.
 */
function authenticatedWorker(auth, suppliedHash) {
  if (auth?.enabled !== true || auth.workerId !== worker.WORKER_ID) return null;
  const { workerId, tokenSha256, rank = 0 } = auth;
  const entries = [
    { workerId, tokenSha256, rank, enabled: true },
    ...(Array.isArray(auth.workers) ? auth.workers : []),
  ];
  const known = entries.filter(
    (entry) =>
      entry?.enabled === true &&
      /^[a-z0-9-]{1,40}$/.test(entry.workerId ?? "") &&
      /^[a-f0-9]{64}$/.test(entry.tokenSha256 ?? "") &&
      Number.isSafeInteger(entry.rank) &&
      secretsMatch(entry.tokenSha256, suppliedHash),
  );
  // One token for two workers would let them share a slot.
  return known.length === 1 ? { id: known[0].workerId, rank: known[0].rank } : null;
}

function createWorkerHandler(operation, dependencies = {}) {
  const firestore = dependencies.firestore ?? db;
  const alignmentJobs = dependencies.alignment ?? alignment;
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      const authorization = requestHeader(req, "authorization");
      if (!/^Bearer [A-Za-z0-9]{48}$/.test(authorization ?? "")) {
        return res.status(401).json({ error: "Worker authentication required" });
      }
      const auth = await (
        dependencies.readAuth ??
        (async () => (await firestore.collection("system").doc("videoTranscriptionWorkerAuth").get()).data())
      )();
      const suppliedHash = createHash("sha256").update(authorization.slice(7)).digest("hex");
      const caller = authenticatedWorker(auth, suppliedHash);
      if (!caller) {
        return res.status(401).json({ error: "Worker authentication required" });
      }
      validateBoundedJsonRequest(req, operation === "complete" ? 16 * 1024 * 1024 : 8 * 1024);
      const alignmentOperation = operation !== "claim" && req.body?.kind === "alignment";
      const nameOperation = operation !== "claim" && req.body?.kind === nameCheck.KIND;
      const request = alignmentOperation
        ? alignmentJobs.parseAlignmentWorkerRequest(operation, req.body)
        : nameOperation
          ? nameCheck.parseNameCheckRequest(operation, req.body)
          : worker.parseWorkerRequest(operation, req.body);
      const config = (dependencies.configFn ?? transcriptConfig)();
      if (!config.enabled || !(config.localEnabled || config.alignmentEnabled)) {
        return res.status(503).json({ error: "Local transcription is unavailable" });
      }
      const clock = dependencies.clock ?? Date.now;
      const args = {
        firestore,
        source: config.source,
        request,
        worker: caller,
        now: clock(),
        clock,
        fallbackEnabled: config.fallbackEnabled,
        audioRequired: config.audioEnabled,
      };
      if (alignmentOperation) {
        if (!config.alignmentEnabled || !alignmentJobs.alignmentEngine(config)) {
          return res.status(503).json({ error: "Transcript alignment is unavailable" });
        }
        if (operation === "heartbeat") {
          const result = await alignmentJobs.heartbeatAlignmentJob(args);
          return res
            .status(200)
            .json({ success: true, leaseUntil: result.leaseUntil, completed: result.completed === true });
        }
        if (operation === "fail") {
          const result = await alignmentJobs.failAlignmentJob(args);
          await (dependencies.processor ?? createVideoTranscriptProcessor(config, { firestore })).cleanupAudio?.();
          return res.status(200).json({ success: true, ...result });
        }
        const processor = dependencies.processor ?? createVideoTranscriptProcessor(config, { firestore });
        const result = await alignmentJobs.completeAlignmentJob({
          ...args,
          config,
          readSegments: processor.readAlignment,
          writeAlignment: processor.align,
          assertBillingEnabled: () => (dependencies.assertBillingEnabledFn ?? assertBillingEnabled)(firestore),
        });
        await processor.cleanupAudio?.();
        return res.status(200).json({ success: true, ...result });
      }
      if (nameOperation) {
        const processor = dependencies.processor ?? createVideoTranscriptProcessor(config, { firestore });
        const result = await nameCheck.answerNameCheck(operation, { ...args, processor });
        return res.status(200).json({ success: true, ...result });
      }
      if (operation === "heartbeat") {
        const result = await worker.heartbeatLocalJob(args);
        return res
          .status(200)
          .json({ success: true, leaseUntil: result.job.localLeaseUntil ?? 0, completed: result.completed === true });
      }
      if (operation === "fail") {
        const result = await worker.failLocalJob(args);
        await (dependencies.processor ?? createVideoTranscriptProcessor(config, { firestore })).cleanupAudio?.();
        return res.status(200).json({ success: true, ...result });
      }
      // Each answer to a claim says which kept sounds the worker can delete.
      const claimAnswer = { success: true };
      if (operation === "claim" && request.sounds.length) claimAnswer.sounds = await nameCheck.neededSounds(args);
      const idle = operation === "claim" && (await worker.nothingToClaim(args));
      if (idle && (request.busy || !request.names || !config.localEnabled))
        return res.status(200).json({ ...claimAnswer, job: null, retryAfterSeconds: 30 });
      const processor = dependencies.processor ?? createVideoTranscriptProcessor(config, { firestore });
      if (idle) {
        const billing = () => (dependencies.assertBillingEnabledFn ?? assertBillingEnabled)(firestore);
        const job = await nameCheck.claimNameCheck({ ...args, processor, assertBillingEnabled: billing });
        return res.status(200).json({ ...claimAnswer, job, retryAfterSeconds: 30 });
      }
      if (operation === "complete") {
        const result = await worker.completeLocalJob({
          ...args,
          writeExports: processor.writeExports,
          assertBillingEnabled: () => (dependencies.assertBillingEnabledFn ?? assertBillingEnabled)(firestore),
        });
        await processor.cleanupAudio?.();
        return res.status(200).json({ success: true, ...result });
      }
      await (dependencies.assertBillingEnabledFn ?? assertBillingEnabled)(firestore);
      await processor.prepareLocalInputs?.();
      if (!request.busy && config.alignmentEnabled && alignmentJobs.alignmentEngine(config)) {
        const claimed = await alignmentJobs.claimAlignmentJob({ ...args, config });
        if (claimed) {
          const built = alignmentJobs.buildAlignmentSnapshot(
            claimed.transcript,
            await processor.readAlignment(claimed.transcript),
            config,
          );
          if (built.request.id !== claimed.alignment.id)
            throw Object.assign(new Error("Transcript alignment changed"), { status: 409 });
          const input = await processor.signInput(claimed.transcript, {
            collection: alignment.ALIGNMENT_JOBS,
            id: claimed.alignment.id,
          });
          await alignmentJobs.withAlignmentLease({
            ...args,
            now: clock(),
            request: { jobId: claimed.alignment.id, leaseToken: claimed.alignment.leaseToken },
            mutate: () => null,
          });
          return res.status(200).json({
            ...claimAnswer,
            job: {
              kind: "alignment",
              id: claimed.alignment.id,
              leaseToken: claimed.alignment.leaseToken,
              leaseUntil: claimed.alignment.leaseUntil,
              engine: claimed.alignment.engine,
              languageCode: claimed.transcript.languageCode,
              durationSeconds: claimed.transcript.durationSeconds,
              passages: built.request.passages,
              input,
            },
          });
        }
      }
      const job = config.localEnabled ? await worker.claimLocalJob(args) : null;
      if (!job) return res.status(200).json({ ...claimAnswer, job: null, retryAfterSeconds: 30 });
      const [input, knownNames] = await Promise.all([
        processor.signInput(job),
        // A transcript without marks is better than none.
        (dependencies.namesFn ?? knownNamesFor)({ firestore, job }).catch((error) => {
          (dependencies.log ?? logger).warn("Known names were not read", { jobId: job.id, code: error?.code ?? null });
          return [];
        }),
      ]);
      // A deletion, expiry, or fallback during signing cannot release a new URL.
      await worker.withLocalLease({
        ...args,
        now: clock(),
        request: { jobId: job.id, leaseToken: job.localLeaseToken },
        // signInput falls back from private R2 to S3 without an error, so keep which one it gave.
        mutate: ({ tx, ref }) => tx.update(ref, { localInputStorage: input.storage ?? "s3", knownNames }),
      });
      return res.status(200).json({
        ...claimAnswer,
        job: {
          id: job.id,
          leaseToken: job.localLeaseToken,
          leaseUntil: job.localLeaseUntil,
          engineRevision: worker.LOCAL_ENGINE,
          languageCode: job.languageCode,
          ...(job.automatic ? { detectLanguage: true } : {}),
          maxSpeakers: job.maxSpeakers,
          durationSeconds: job.durationSeconds,
          input,
        },
      });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 503;
      // Do not expose provider errors, URLs, input text or credential details.
      return res.status(status).json({ error: status < 500 ? error.message : "Worker request could not be completed" });
    }
  };
}
const { READ_SECRETS, WRITE_SECRETS } = require("./lib/private-video-runtime");

const options = {
  region: "us-central1",
  timeoutSeconds: 120,
  memory: "512MiB",
  maxInstances: 1,
  concurrency: 10,
  serviceAccount: FUNCTION_SERVICE_ACCOUNT,
  cors: false,
};
const videoTranscriptWorkerClaim = cmsOnRequest({ ...options, secrets: READ_SECRETS }, createWorkerHandler("claim"));
const videoTranscriptWorkerHeartbeat = cmsOnRequest(options, createWorkerHandler("heartbeat"));
const videoTranscriptWorkerComplete = cmsOnRequest(
  { ...options, secrets: WRITE_SECRETS },
  createWorkerHandler("complete"),
);
const videoTranscriptWorkerFail = cmsOnRequest({ ...options, secrets: WRITE_SECRETS }, createWorkerHandler("fail"));
module.exports = {
  videoTranscriptWorkerClaim,
  videoTranscriptWorkerHeartbeat,
  videoTranscriptWorkerComplete,
  videoTranscriptWorkerFail,
  createWorkerHandler,
};

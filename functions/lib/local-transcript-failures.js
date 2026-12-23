"use strict";

const logger = require("firebase-functions/logger");

// One record for each worker: the recordings it failed since its last finished transcript.
const FAILURES = "mediaTranscriptWorkerFailures";
/** One bad recording is not a broken worker. Three different ones in a row are. */
const ISSUE_AFTER = 3;
const KEPT_JOBS = 20;
const RETRY_MS = 5 * 60_000;

const failuresRef = (firestore, workerId) => firestore.collection(FAILURES).doc(workerId);

/** Counts one failure. Call it after the transaction's other reads and before its writes. */
async function countLocalFailure(tx, firestore, workerId, job, errorCode, now) {
  const ref = failuresRef(firestore, workerId);
  const earlier = (await tx.get(ref)).data() ?? {};
  const jobIds = [...new Set([...(earlier.jobIds ?? []), job.id])].slice(-KEPT_JOBS);
  tx.set(ref, {
    jobIds,
    errorCode,
    startedAt: earlier.startedAt ?? now,
    reportedAt: earlier.reportedAt ?? null,
    retryAt: earlier.retryAt ?? 0,
  });
}

/** A finished transcript ends the run, so the next run opens its own issue. */
function clearLocalFailures(tx, firestore, workerId) {
  tx.set(failuresRef(firestore, workerId), {
    jobIds: [],
    errorCode: null,
    startedAt: null,
    reportedAt: null,
    retryAt: 0,
  });
}

const issueDue = (run, time) => run?.jobIds?.length >= ISSUE_AFTER && !run.reportedAt && !(run.retryAt > time);

/** The issue that an agent works on. It names no recording: job ids are enough to find them. */
function failureIssue(workerId, run) {
  return {
    id: `transcription-${workerId}-${run.startedAt}`,
    createdAt: new Date(run.startedAt).toISOString(),
    title: `Transcription worker ${workerId} failed ${run.jobIds.length} recordings in a row`,
    body: [
      `The worker \`${workerId}\` has not finished a transcript since ${new Date(run.startedAt).toISOString()}. Other workers or the paid service take its jobs, so staff may see nothing.`,
      "",
      `- Last error: \`${run.errorCode}\``,
      `- Jobs: ${run.jobIds.map((jobId) => `\`${jobId.slice(0, 12)}\``).join(", ")}`,
      "",
      "Read the worker's job log for these jobs, fix the cause, and wait for a `Worker job completed` line before you close this issue. The log and its lines are described in `infrastructure/boardwalk-transcription-worker/README.md`.",
    ].join("\n"),
  };
}

/** Opens one issue for each run of failures. A failed request is tried again at a later check. */
async function reportLocalTranscriptFailures({ firestore, openIssue, now = Date.now, log = logger }) {
  const rows = await firestore.collection(FAILURES).limit(20).get();
  for (const { id, ref } of rows.docs.filter((row) => issueDue(row.data(), now()))) {
    const run = await firestore.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (!issueDue(current, now())) return null;
      tx.update(ref, { retryAt: now() + RETRY_MS });
      return current;
    });
    if (!run) continue;
    try {
      await openIssue(failureIssue(id, run));
    } catch (error) {
      log.error("Transcription failure issue was not opened", { workerId: id, status: error?.status ?? null });
      continue;
    }
    await firestore.runTransaction(async (tx) => {
      // A transcript that finished during the request started a new run, which needs its own issue.
      if ((await tx.get(ref)).data()?.startedAt === run.startedAt) tx.update(ref, { reportedAt: now() });
    });
  }
}

module.exports = { ISSUE_AFTER, FAILURES, clearLocalFailures, countLocalFailure, reportLocalTranscriptFailures };

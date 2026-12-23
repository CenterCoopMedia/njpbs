"use strict";

const logger = require("firebase-functions/logger");

// One record for each worker: the recordings it failed since its last finished transcript.
const FAILURES = "mediaTranscriptWorkerFailures";
/** One bad recording is not a broken worker. Three different ones in a row are. */
const ALERT_AFTER = 3;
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
    alertedAt: earlier.alertedAt ?? null,
    retryAt: earlier.retryAt ?? 0,
  });
}

/** A finished transcript ends the run, so the next run alerts again. */
function clearLocalFailures(tx, firestore, workerId) {
  tx.set(failuresRef(firestore, workerId), {
    jobIds: [],
    errorCode: null,
    startedAt: null,
    alertedAt: null,
    retryAt: 0,
  });
}

const alertDue = (run, time) => run?.jobIds?.length >= ALERT_AFTER && !run.alertedAt && !(run.retryAt > time);

const alertMessage = (workerId, run) =>
  `NJ PBS transcription: the worker ${workerId} failed ${run.jobIds.length} different recordings in a row ` +
  `(last error: ${run.errorCode}). Other workers or the paid service take its jobs. Check the worker's job log.`;

/** Sends one alert for each run of failures. A failed delivery is tried again after five minutes. */
async function checkLocalTranscriptAlerts({ firestore, send, now = Date.now, log = logger }) {
  const rows = await firestore.collection(FAILURES).limit(20).get();
  for (const { id, ref } of rows.docs.filter((row) => alertDue(row.data(), now()))) {
    const run = await firestore.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (!alertDue(current, now())) return null;
      tx.update(ref, { retryAt: now() + RETRY_MS });
      return current;
    });
    if (!run) continue;
    try {
      await send(alertMessage(id, run));
    } catch {
      // The provider's error can hold the address with its token, so only the worker is logged.
      log.error("Local transcription alert delivery failed", { workerId: id });
      continue;
    }
    await firestore.runTransaction(async (tx) => {
      // A transcript that finished during the delivery started a new run, which needs its own alert.
      if ((await tx.get(ref)).data()?.startedAt === run.startedAt) tx.update(ref, { alertedAt: now() });
    });
  }
}

module.exports = { ALERT_AFTER, FAILURES, checkLocalTranscriptAlerts, clearLocalFailures, countLocalFailure };

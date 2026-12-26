"use strict";

// Automatic draft transcripts for library videos.
//
// - A video waits in DRAFT_QUEUE from the moment its viewing copy is ready. The newest video goes first.
// - The next draft starts when a transcript job ends, a video starts to wait or the switch turns on. No timer
//   looks for work, and no request handler reaches this module, so no browser or account can start a draft.
// - A draft starts only while no other job for our own workers is open, so there is one at a time and staff go
//   first. A job at a paid service uses no worker of ours, so it does not hold the queue, also when it is stuck.
//   A staff request that finds no free worker gets the worker of the draft: see yieldDraft.
// - A draft is a "local" request. That provider never reaches a paid service, also when the draft fails.
// - Boardwalk shows a draft only when it is ready. Before that, and after a failure, staff see a video without a
//   transcript and can request one.

const { parseSourceMediaAsset } = require("./source-media-contract");
const { objectKeyWithinSource } = require("./media-sources");
const { TRANSCRIPT_JOBS, newTranscriptJob } = require("./video-transcript-job");
const { transcriptId, transcriptInput } = require("./video-transcript-contract");
const { readLocalQueue, reserveLocalQueue } = require("./video-transcript-local-queue");
const { LEASE_MS, WORKERS, localRetryChanges } = require("./video-transcript-worker");

const DRAFT_QUEUE = "mediaTranscriptDraftQueue";
/** `enabled: true` lets new drafts start. A missing record or any other value stops them. */
const DRAFT_SWITCH = "system/transcriptDrafts";
// The worker replaces the language with the one it hears.
const SETTINGS = Object.freeze({ languageCode: "en-US", maxSpeakers: 10, requestedProvider: "local" });
const BATCH = 5;

/** The video as a draft input, or null when it cannot have one. */
function draftInput(snapshot, source) {
  const asset = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
  if (!asset || !source || asset.sourceId !== source.id || !objectKeyWithinSource(source, asset.objectKey)) return null;
  try {
    return { asset, input: transcriptInput(asset) };
  } catch (error) {
    // No ready viewing copy, or one that is too long or too large to transcribe.
    if (error.status === 409) return null;
    throw error;
  }
}

/**
 * Any request for this file counts, also a failed one. An automatic draft of an earlier viewing copy that gave no
 * transcript does not: the new viewing copy gets a draft of its own.
 */
const countsAsRequest = (job, input) =>
  !job.automatic || job.phase === "ready" || job.input?.objectVersionId === input.objectVersionId;

const REQUEST_LIMIT = 20;
/** The requests for this file: `requested` when one counts, and the last draft that does not count. */
async function readRequests(firestore, { asset, input }, tx) {
  const query = firestore
    .collection(TRANSCRIPT_JOBS)
    .where("assetId", "==", asset.id)
    .where("sourceObjectKey", "==", asset.objectKey)
    .where("sourceObjectVersionId", "==", asset.objectVersionId)
    .limit(REQUEST_LIMIT);
  const jobs = (await (tx ? tx.get(query) : query.get())).docs.map((row) => row.data());
  const generation = (job) => job.attemptGeneration ?? 0;
  return {
    requested: jobs.length === REQUEST_LIMIT || jobs.some((job) => countsAsRequest(job, input)),
    earlier: jobs.sort((a, b) => generation(b) - generation(a))[0],
  };
}

const waitingRecord = (snapshot) => ({
  assetId: snapshot.id,
  videoCreatedAt: snapshot.data().createdAt ?? new Date(0).toISOString(),
});

/** Starts the next waiting draft. Returns its job ID, or null when nothing can start now. */
async function startNextDraft({ firestore, source, localEnabled, now = Date.now() }) {
  if (!localEnabled || !source) return null;
  for (;;) {
    const { jobId, more } = await firestore.runTransaction(async (tx) => {
      const jobs = firestore.collection(TRANSCRIPT_JOBS);
      if ((await tx.get(firestore.doc(DRAFT_SWITCH))).data()?.enabled !== true) return {};
      const open = jobs.where("active", "==", true).where("provider", "==", "local").limit(1);
      if (!(await tx.get(open)).empty) return {};
      const waiting = await tx.get(firestore.collection(DRAFT_QUEUE).orderBy("videoCreatedAt", "desc").limit(BATCH));
      if (waiting.empty) return {};
      const localIds = await readLocalQueue(tx, firestore);
      const passed = [];
      let job = null;
      for (const row of waiting.docs) {
        passed.push(row.ref);
        const found = draftInput(await tx.get(firestore.collection("mediaSourceAssets").doc(row.id)), source);
        if (!found) continue;
        const { requested, earlier } = await readRequests(firestore, found, tx);
        if (requested) continue;
        const attempt = earlier
          ? { attemptGeneration: (earlier.attemptGeneration ?? 0) + 1, previousTranscriptId: earlier.id }
          : { attemptGeneration: 0 };
        job = newTranscriptJob({
          ...found,
          id: transcriptId(found.asset, source.bucket, { ...SETTINGS, ...attempt }),
          source,
          settings: SETTINGS,
          now,
          fields: { automatic: true, ...attempt, processingPolicy: "local-first-v1" },
        });
        break;
      }
      for (const ref of passed) tx.delete(ref);
      if (job) {
        tx.create(jobs.doc(job.id), job);
        reserveLocalQueue(tx, firestore, localIds, job.id);
      }
      return { jobId: job?.id, more: !job && waiting.size === BATCH };
    });
    if (!more) return jobId ?? null;
  }
}

/** Runs for each write of a video. A viewing copy that just became ready puts its video in the queue. */
async function draftOnVideoWrite({ firestore, source, localEnabled, before, after, now = Date.now() }) {
  const copy = (snapshot) => snapshot?.data()?.rendition?.web?.objectVersionId;
  if (!after?.exists || !copy(after) || copy(after) === copy(before)) return null;
  const found = draftInput(after, source);
  if (!found || (await readRequests(firestore, found)).requested) return null;
  await firestore.collection(DRAFT_QUEUE).doc(after.id).set(waitingRecord(after));
  return startNextDraft({ firestore, source, localEnabled, now });
}

const holdsQueue = (job) => Boolean(job?.active && job.provider === "local");
const staffWaits = (job) => Boolean(holdsQueue(job) && !job.automatic && !job.localLeaseToken);

/** Runs for each write of a transcript job. */
async function draftOnJobWrite({ firestore, source, localEnabled, before, after, now = Date.now() }) {
  if (holdsQueue(before) && !holdsQueue(after)) return startNextDraft({ firestore, source, localEnabled, now });
  if (staffWaits(after) && !staffWaits(before)) await yieldDraft({ firestore, now });
  return null;
}

/**
 * Gives the worker of the running draft to staff when more staff requests wait than workers are free. The draft
 * waits again. Its worker learns at its next contact that the lease ended, stops, and takes the staff request.
 */
async function yieldDraft({ firestore, now }) {
  await firestore.runTransaction(async (tx) => {
    const open = await tx.get(
      firestore.collection(TRANSCRIPT_JOBS).where("active", "==", true).where("provider", "==", "local").limit(100),
    );
    const draft = open.docs.find((row) => row.data().automatic && row.data().localLeaseToken);
    if (!draft) return;
    const slots = (await tx.get(firestore.collection(WORKERS).limit(20))).docs;
    const free = slots
      .map((slot) => slot.data())
      .filter((slot) => slot.lastSeenAt > now - LEASE_MS && !slot.busy && !(slot.jobId && slot.leaseUntil > now));
    if (open.docs.filter((row) => staffWaits(row.data())).length <= free.length) return;
    tx.update(draft.ref, localRetryChanges(draft.data(), {}, now));
    const held = slots.find((slot) => slot.data().jobId === draft.id);
    if (held) tx.update(held.ref, { kind: null, jobId: null, leaseUntil: 0 });
  });
}

module.exports = {
  DRAFT_QUEUE,
  DRAFT_SWITCH,
  draftInput,
  countsAsRequest,
  waitingRecord,
  startNextDraft,
  draftOnVideoWrite,
  draftOnJobWrite,
};

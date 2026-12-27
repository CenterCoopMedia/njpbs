"use strict";

// Automatic draft transcripts for library videos.
//
// - A video waits in DRAFT_QUEUE from the moment its viewing copy is ready. The newest video goes first.
// - Drafts start when a draft ends, a video starts to wait or the switch record changes. Each start fills the
//   open places. No timer looks for work, and no request handler reaches this module, so no browser or account
//   can start a draft.
// - `atOnce` on the switch record says how many drafts are open together, running or in line. The default is 1.
// - Staff go first: a worker takes a waiting staff request before a draft. Only the computer with rank 0 makes
//   drafts (canTry). It takes the staff requests too, so a staff request that finds no free worker there gets the
//   worker of one draft: see yieldDraft.
// - A draft is a "local" request. That provider never reaches a paid service, also when the draft fails.
// - An older draft that nobody touched can wait for a new run: see video-transcript-rerun.js.
// - Boardwalk shows a draft only when it is ready. Before that, and after a failure, staff see a video without a
//   transcript and can request one.

const { parseSourceMediaAsset } = require("./source-media-contract");
const { objectKeyWithinSource } = require("./media-sources");
const { TRANSCRIPT_JOBS, newTranscriptJob } = require("./video-transcript-job");
const { transcriptId, transcriptInput } = require("./video-transcript-contract");
const { readLocalQueue, reserveLocalQueue } = require("./video-transcript-local-queue");
const { ALIGNMENT_JOBS } = require("./video-transcript-alignment-job");
const { readReplaceable } = require("./video-transcript-rerun");
const { LEASE_MS, MAIN_RANK, canTry, localRetryChanges, readSlots, slotRef } = require("./video-transcript-worker");

const DRAFT_QUEUE = "mediaTranscriptDraftQueue";
/**
 * `enabled: true` lets new drafts start. A missing record or any other value stops them.
 * `atOnce` is the number of open drafts. A missing or unusable number counts as 1.
 */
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
/** The requests for this file: `requested` when one counts, `open` when one runs or cannot be known, and the last one. */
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
    open: jobs.length === REQUEST_LIMIT || jobs.some((job) => job.active),
    earlier: jobs.sort((a, b) => generation(b) - generation(a))[0],
  };
}

const waitingRecord = (snapshot) => ({
  assetId: snapshot.id,
  videoCreatedAt: snapshot.data().createdAt ?? new Date(0).toISOString(),
});

/** A draft that waits for a new run. Its date is before every video, so each video without a draft goes first. */
const againRecord = (job) => ({
  assetId: job.assetId,
  videoCreatedAt: new Date(0).toISOString(),
  replaces: job.id,
});

const openPlaces = ({ atOnce }) => (Number.isSafeInteger(atOnce) && atOnce > 0 ? atOnce : 1);

/** Starts waiting drafts until every place is taken. Returns their job IDs. */
async function startDrafts({ firestore, source, localEnabled, now = Date.now() }) {
  const started = [];
  if (!localEnabled || !source) return started;
  for (;;) {
    const { jobId, more } = await firestore.runTransaction(async (tx) => {
      const jobs = firestore.collection(TRANSCRIPT_JOBS);
      const settings = (await tx.get(firestore.doc(DRAFT_SWITCH))).data();
      if (settings?.enabled !== true) return {};
      const places = openPlaces(settings);
      const open = jobs.where("active", "==", true).where("provider", "==", "local").where("automatic", "==", true);
      if ((await tx.get(open.limit(places))).size === places) return {};
      const waiting = await tx.get(firestore.collection(DRAFT_QUEUE).orderBy("videoCreatedAt", "desc").limit(BATCH));
      if (waiting.empty) return {};
      const localIds = await readLocalQueue(tx, firestore);
      const passed = [];
      let job = null;
      for (const row of waiting.docs) {
        passed.push(row.ref);
        const found = draftInput(await tx.get(firestore.collection("mediaSourceAssets").doc(row.id)), source);
        if (!found) continue;
        const { requested, open, earlier } = await readRequests(firestore, found, tx);
        const { replaces } = row.data();
        const isWanted = replaces
          ? !open && (await readReplaceable((ref) => tx.get(ref), { firestore, id: replaces, asset: found.asset, now }))
          : !requested;
        if (!isWanted) continue;
        const attempt = earlier
          ? { attemptGeneration: (earlier.attemptGeneration ?? 0) + 1, previousTranscriptId: earlier.id }
          : { attemptGeneration: 0 };
        job = newTranscriptJob({
          ...found,
          id: transcriptId(found.asset, source.bucket, { ...SETTINGS, ...attempt }),
          source,
          settings: SETTINGS,
          now,
          fields: {
            automatic: true,
            ...attempt,
            ...(replaces ? { replacesTranscriptId: replaces } : {}),
            processingPolicy: "local-first-v1",
          },
        });
        break;
      }
      for (const ref of passed) tx.delete(ref);
      if (job) {
        tx.create(jobs.doc(job.id), job);
        reserveLocalQueue(tx, firestore, localIds, job.id);
      }
      return { jobId: job?.id, more: Boolean(job) || waiting.size === BATCH };
    });
    if (jobId) started.push(jobId);
    if (!more) return started;
  }
}

/** Runs for each write of a video. A viewing copy that just became ready puts its video in the queue. */
async function draftOnVideoWrite({ firestore, source, localEnabled, before, after, now = Date.now() }) {
  const copy = (snapshot) => snapshot?.data()?.rendition?.web?.objectVersionId;
  if (!after?.exists || !copy(after) || copy(after) === copy(before)) return [];
  const found = draftInput(after, source);
  if (!found || (await readRequests(firestore, found)).requested) return [];
  await firestore.collection(DRAFT_QUEUE).doc(after.id).set(waitingRecord(after));
  return startDrafts({ firestore, source, localEnabled, now });
}

const isOpen = (job) => Boolean(job?.active && job.provider === "local");
const holdsPlace = (job) => isOpen(job) && job.automatic === true;
/** A worker can take a request from the moment its audio is ready. Before that, a stopped draft would help nobody. */
const staffWaits = (job, audioRequired) =>
  isOpen(job) && !job.automatic && !job.localLeaseToken && Boolean(job.audioInput || !audioRequired);
/** Staff wait for word alignment too. */
const alignmentWaits = (job, audioRequired) =>
  Boolean(job?.active && !job.leaseToken && (job.audioInput || !audioRequired));

/** Runs for each write of a transcript job. A draft leaves its place when it ends or when staff take it over. */
async function draftOnJobWrite({ firestore, source, localEnabled, audioRequired, before, after, now = Date.now() }) {
  if (staffWaits(after, audioRequired) && !staffWaits(before, audioRequired))
    await yieldDraft({ firestore, audioRequired, now });
  if (holdsPlace(before) && !holdsPlace(after)) return startDrafts({ firestore, source, localEnabled, now });
  return [];
}

/** Runs for each write of a word alignment job. */
async function draftOnAlignmentWrite({ firestore, audioRequired, before, after, now = Date.now() }) {
  if (alignmentWaits(after, audioRequired) && !alignmentWaits(before, audioRequired))
    await yieldDraft({ firestore, audioRequired, now });
}

/**
 * Gives the worker of one running draft to staff when more staff requests wait for the rank 0 workers than are free.
 * It takes a draft whose worker can try a waiting request. The draft waits again and keeps its place, and the other
 * drafts run on. Its worker learns at its next contact that the lease ended, stops, and takes the staff request.
 * A request that only another computer can still try does not count.
 */
async function yieldDraft({ firestore, audioRequired, now }) {
  await firestore.runTransaction(async (tx) => {
    const open = await tx.get(
      firestore.collection(TRANSCRIPT_JOBS).where("active", "==", true).where("provider", "==", "local").limit(100),
    );
    const drafts = open.docs.filter((row) => row.data().automatic && row.data().localLeaseToken);
    if (!drafts.length) return;
    const alignments = await tx.get(firestore.collection(ALIGNMENT_JOBS).where("active", "==", true).limit(5));
    const slots = await readSlots(tx, firestore);
    const here = slots.filter((slot) => slot.rank === MAIN_RANK && slot.lastSeenAt > now - LEASE_MS);
    const waiting = [
      ...open.docs.map((row) => row.data()).filter((job) => staffWaits(job, audioRequired)),
      ...alignments.docs.map((row) => row.data()).filter((job) => alignmentWaits(job, audioRequired)),
    ].filter((job) => here.some((slot) => canTry(job, slot)));
    const free = here.filter(
      (slot) => !slot.busy && !(slot.jobId && slot.leaseUntil > now) && waiting.some((job) => canTry(job, slot)),
    );
    if (waiting.length <= free.length) return;
    const holder = (row) => slots.find((slot) => slot.id === row.data().workerId);
    const draft = drafts.find((row) => holder(row) && waiting.some((job) => canTry(job, holder(row))));
    if (!draft) return;
    tx.update(draft.ref, localRetryChanges(draft.data(), {}, now));
    const held = holder(draft);
    if (held.jobId === draft.id) tx.update(slotRef(firestore, held.id), { kind: null, jobId: null, leaseUntil: 0 });
  });
}

module.exports = {
  DRAFT_QUEUE,
  DRAFT_SWITCH,
  draftInput,
  countsAsRequest,
  waitingRecord,
  againRecord,
  startDrafts,
  draftOnVideoWrite,
  draftOnJobWrite,
  draftOnAlignmentWrite,
};

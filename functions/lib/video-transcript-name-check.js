"use strict";

// A second, short run of the speech model for a finished transcript of the free worker, to hear its names better.
//
// - A list of names can make the model lose whole sentences, so the transcript itself is made without one. Here the
//   model gets the names and hears only the passages that can have a wrong name. Its text is not kept.
// - The result is a list of suggestions beside those of nameSuggestions. The end of this job puts the ones with a second
//   sign into an automatic draft: see video-transcript-sure-names.js.
// - The transcript is saved before this job exists, so staff never wait for it. A worker gets this job only when no
//   transcription and no word alignment is open, and loses it when one opens.
// - A transcript without a passage to hear gets no job.
// - Boardwalk deletes the audio of a finished transcript. The worker keeps its own copy until this job ends, and says
//   which copies it has when it asks for a job. Without that copy, the audio is prepared again.

const { randomUUID } = require("node:crypto");
const logger = require("firebase-functions/logger");
const {
  NAME_CHECKS,
  addToMonth,
  difference,
  fittingNames,
  isOtherWord,
  isPeopleOf,
  nameKey,
  namesIn,
  namesToHear,
} = require("./video-transcript-names");
const {
  MAX_PASSAGES,
  NEAR_NAME,
  isShortName,
  passagesToCheck,
  textWords,
  wordKey,
} = require("./video-transcript-name-passages");
const { preparationPaused } = require("./video-transcript-processor");
const { MARKER, USES } = require("./video-transcript-audio-runtime");
const {
  JOBS,
  LEASE_MS,
  MAIN_RANK,
  WORKER_BUSY,
  openWork,
  setSlot,
  slotRef,
  transcriptOnCurrentCopy,
} = require("./video-transcript-worker");

const KIND = "names";
const MAX_ATTEMPTS = 3;
// Each kept sound costs up to 3 reads, and a worker on a busy computer asks once a minute. The worker moves these to the
// end of its list, so it hears about each one in turn.
const SOUNDS_FOR_ANSWER = 3;
const MAX_CHANGED_WORDS = 4;
// The second run leaves out repeated and filler words, so a longer place also counts when it has almost the same name.
const MAX_CHANGED_WORDS_NEAR = 12;
const STAGES = new Set(["downloading", "transcribing", "finalizing"]);
const FAILURES = new Set(["names_processing_failed", "names_input_failed", "names_model_unavailable", WORKER_BUSY]);
const ENDED = Symbol("ended");
const invalid = (message = "Worker request is invalid", status = 400) => Object.assign(new Error(message), { status });

const reviewed = (transcript) => transcript.reviewedRevision === (transcript.editRevision ?? 0);

/** Pairs of equal words, as [index in a, index in b], in the order of both texts. */
function equalWords(a, b) {
  const longest = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      longest[i][j] = a[i] === b[j] ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (longest[i + 1][j] >= longest[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** Takes "the" from "the VPU". A run without a capital letter stays whole. */
function withoutSmallWords(words) {
  const isCapital = (word) => /\p{Lu}/u.test(word);
  const first = words.findIndex(isCapital);
  return first < 0 ? words : words.slice(first, words.findLastIndex(isCapital) + 1);
}

/** The words of the run that are most like the name: the second run can also lose a word beside it. */
function closestRun(words, name) {
  const runs = words.flatMap((_, start) =>
    words.slice(start).map((_end, more) => words.slice(start, start + more + 1)),
  );
  const [best] = runs
    .map((run) => ({ run, total: difference(run.join(""), name.join("")) }))
    .sort((a, b) => a.total - b.total || a.run.length - b.run.length);
  return best.run;
}

/** The names that the second run heard in place of at most four words. All other differences are left out. */
function heardNames(text, heard, names) {
  const [mine, other] = [textWords(text), textWords(heard)];
  if (Math.max(mine.length, other.length) > 1000) return [];
  const [a, b] = [mine.map(wordKey), other.map(wordKey)];
  const inName = new Set();
  for (const name of names) {
    const parts = textWords(name).map(nameKey);
    // People often say only the last name.
    for (const wanted of [parts, ...(parts.at(-1)?.length > 2 ? [parts.slice(-1)] : [])])
      b.forEach((_, start) => {
        if (wanted.length && wanted.every((part, offset) => b[start + offset] === part))
          wanted.forEach((_part, offset) => inName.add(start + offset));
      });
  }
  // A short last name such as "Pou" alone counts only in place of a word that stands there as a name, or an ordinary
  // word would become one.
  const named = new Set(namesIn(text).flatMap((name) => name.split(" ").map(nameKey)));
  const whole = new Set(names.map(nameKey));
  const mayStand = (run, to) =>
    to.length > 1 ||
    !isShortName(wordKey(to[0])) ||
    whole.has(wordKey(to[0])) ||
    run.some((word) => named.has(wordKey(word)));
  const found = [];
  let [i, j] = [0, 0];
  for (const [nextA, nextB] of [...equalWords(a, b), [a.length, b.length]]) {
    const [from, to] = [mine.slice(i, nextA), other.slice(j, nextB)];
    const onlyNames =
      to.length > 0 && to.length <= MAX_CHANGED_WORDS && to.every((_, offset) => inName.has(j + offset));
    if (onlyNames && from.length > 0 && from.length <= MAX_CHANGED_WORDS_NEAR) {
      const run = closestRun(from, to);
      const isNear = difference(run.join(""), to.join("")) <= NEAR_NAME;
      const bare = (run) => run.join(" ").replace(/^[^\p{L}\p{N}]+|(?:['’]s)?[^\p{L}\p{N}]*$/gu, "");
      const place = isNear ? run : withoutSmallWords(from);
      const isOther = isPeopleOf(run.join(" "), to.join(" ")) || isOtherWord(place.join(" "), to.join(" "));
      if (!isOther && mayStand(place, to) && (isNear || from.length <= MAX_CHANGED_WORDS))
        found.push({ from: bare(place), to: bare(to) });
    }
    [i, j] = [nextA + 1, nextB + 1];
  }
  // The editor changes the words as they stand in the text.
  return found.filter(({ from, to }) => from && to && text.includes(from) && nameKey(from) !== nameKey(to));
}

/**
 * The job while the worker has it, or null. The slot of the worker must name it too: a late answer about an old job must
 * not take the slot from the transcription that the worker does now.
 */
async function readHeld(tx, { firestore, worker, request, now }) {
  const job = (await tx.get(firestore.collection(NAME_CHECKS).doc(request.jobId))).data();
  const slot = (await tx.get(slotRef(firestore, worker.id))).data();
  const holds = slot?.kind === KIND && slot.jobId === request.jobId && slot.leaseUntil > now;
  const leased = job?.active && job.workerId === worker.id && job.leaseToken === request.leaseToken;
  return holds && leased && job.leaseUntil > now ? job : null;
}

/**
 * Ends the job and marks its audio for the cleanup in one step, because nothing asks again for the audio of an ended
 * job. `isOwn` says whether the caller still has the job. Without a `result`, or when nobody needs the names any more,
 * the job ends as unavailable.
 */
async function finish({ firestore, source, id, now, isOwn, release = null }, result = null) {
  const owner = { collection: NAME_CHECKS, id };
  return firestore.runTransaction(async (tx) => {
    if (!(await isOwn(tx))) return false;
    const wanted = await readTranscript({ firestore, source, id }, (ref) => tx.get(ref));
    const kept = wanted ? result : null;
    const uses = await tx.get(firestore.collection(USES).where("owners", "array-contains", owner));
    for (const use of uses.docs)
      if (use.data().state === "active" && use.data()[MARKER] === undefined) tx.update(use.ref, { [MARKER]: now });
    const ended = { active: false, phase: kept ? "complete" : "unavailable", leaseToken: null, leaseUntil: 0 };
    tx.update(firestore.collection(NAME_CHECKS).doc(id), { ...kept?.numbers, ...ended, endedAt: now });
    kept?.save?.(tx);
    release?.(tx);
    return true;
  });
}

/** The transcript with the viewing copy of today, or null when nobody needs its names. */
async function readTranscript({ firestore, source, id }, read = (ref) => ref.get()) {
  const transcript = (await read(firestore.collection(JOBS).doc(id))).data();
  if (transcript?.phase !== "ready" || !namesToHear(transcript).length || reviewed(transcript)) return null;
  const asset = (await read(firestore.collection("mediaSourceAssets").doc(transcript.assetId))).data();
  return transcriptOnCurrentCopy(asset, transcript, source);
}

/** For the first sounds of the worker's list, whether an open job still needs each one. The worker deletes the others. */
async function neededSounds({ firestore, source, request }) {
  const isNeeded = async (id) => {
    const job = (await firestore.collection(NAME_CHECKS).doc(id).get()).data();
    return Boolean(job?.active && (await readTranscript({ firestore, source, id })));
  };
  const ids = request.sounds.slice(0, SOUNDS_FOR_ANSWER);
  return Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await isNeeded(id)])));
}

/** The sound that the worker made this transcript from, if it still has it. The worker compares the checksum. */
function keptInput(transcript, sounds = []) {
  const output = transcript.audioInput?.receipt.output;
  if (!output || !sounds.includes(transcript.id)) return null;
  return { storage: "worker", sha256: output.sha256, sizeBytes: output.sizeBytes };
}

/**
 * The newest job for a worker that has nothing else to do, or null. Null is also the answer while the audio is prepared:
 * the next question of the worker finds it.
 */
async function claimNameCheck(args) {
  const { firestore, worker, assertBillingEnabled, now = Date.now() } = args;
  if (worker.rank !== MAIN_RANK) return null;
  const open = await firestore
    .collection(NAME_CHECKS)
    .where("active", "==", true)
    .orderBy("createdAt", "desc")
    .limit(5)
    .get();
  // A worker does one job at a time. When it asks again, the answer with its lease got lost.
  const free = open.docs.filter((row) => !(row.data().leaseUntil > now) || row.data().workerId === worker.id);
  if (!free.length) return null;
  await assertBillingEnabled();
  for (const next of free) {
    const answer = await tryNameCheck({ ...args, now, next });
    // The worker waits after an empty answer, so a job that ends here must not cost that wait.
    if (answer !== ENDED) return answer;
  }
  return null;
}

/** Gives this job to the worker. ENDED means that nobody has to hear it, and null that it has to wait. */
async function tryNameCheck({ firestore, source, worker, request, processor, now, log = logger, next }) {
  const { id } = next;
  const job = next.data();
  const again = job.leaseUntil > now;
  const isOwn = async (tx) => {
    const current = (await tx.get(next.ref)).data();
    return Boolean(current?.active && current.leaseToken === job.leaseToken);
  };
  const end = async (result) => {
    await finish({ firestore, source, id, now, isOwn }, result);
    return ENDED;
  };
  const transcript = await readTranscript({ firestore, source, id });
  if (!transcript || (!again && job.attempt >= MAX_ATTEMPTS)) return end();
  let input;
  let passages;
  try {
    passages = passagesToCheck(
      await processor.readOriginal(transcript),
      namesToHear(transcript),
      transcript.closeNames,
    );
    if (!passages.length) return await end({ numbers: { passages: 0 } });
    input =
      keptInput(transcript, request?.sounds) ??
      (await processor.signInput(transcript, { collection: NAME_CHECKS, id }));
  } catch (error) {
    if (error?.code === "audio_preparation_waiting" || preparationPaused(error)) return null;
    log.warn("Name check could not start", { jobId: id, code: error?.code ?? null });
    // The audio of this recording cannot be made. Any other reason counts as an attempt.
    if (error?.code === "audio_preparation_failed") return end();
    await next.ref.update({ attempt: job.attempt + 1 });
    return null;
  }
  const lease = again
    ? { workerId: worker.id, leaseToken: job.leaseToken, leaseUntil: job.leaseUntil }
    : { workerId: worker.id, leaseToken: randomUUID(), leaseUntil: now + LEASE_MS };
  const taken = await firestore.runTransaction(async (tx) => {
    const slot = (await tx.get(slotRef(firestore, worker.id))).data();
    // The worker can get another job, and staff can delete the video, while the audio is signed.
    if (slot?.jobId && slot.jobId !== id && slot.leaseUntil > now) return false;
    if (!(await isOwn(tx)) || !(await readTranscript({ firestore, source, id }, (ref) => tx.get(ref)))) return false;
    tx.update(next.ref, {
      ...lease,
      phase: "running",
      attempt: job.attempt + Number(!again),
      passages: passages.length,
    });
    setSlot(tx, firestore, worker, { kind: KIND, jobId: id, leaseUntil: lease.leaseUntil, lastSeenAt: now });
    return true;
  });
  if (!taken) return null;
  const { languageCode, durationSeconds } = transcript;
  const { leaseToken, leaseUntil } = lease;
  return { kind: KIND, id, leaseToken, leaseUntil, languageCode, durationSeconds, passages, input };
}

async function withLease({ firestore, worker, request, now = Date.now() }, change) {
  return firestore.runTransaction(async (tx) => {
    const job = await readHeld(tx, { firestore, worker, request, now });
    if (!job) throw invalid("Worker lease expired", 409);
    return change({ tx, ref: firestore.collection(NAME_CHECKS).doc(request.jobId), job });
  });
}

/** The job waits again. An attempt that ended for other work does not count. */
async function putBack(args, { busy = false, counts = false } = {}) {
  const now = args.now ?? Date.now();
  await withLease(args, ({ tx, ref, job }) => {
    const attempt = counts ? job.attempt : job.attempt - 1;
    tx.update(ref, { phase: "queued", workerId: null, leaseToken: null, leaseUntil: 0, attempt });
    setSlot(tx, args.firestore, args.worker, { lastSeenAt: now, busy });
  });
}

async function heartbeatNameCheck(args) {
  const now = args.now ?? Date.now();
  if (await openWork(args.firestore)) {
    await putBack(args);
    // The worker stops at this answer and asks for the other job.
    throw invalid("Other work waits for this worker", 409);
  }
  const leaseUntil = now + LEASE_MS;
  const { firestore, source, worker, request } = args;
  const id = request.jobId;
  const renewed = await withLease(args, async ({ tx, ref }) => {
    if (!(await readTranscript({ firestore, source, id }, (doc) => tx.get(doc)))) return false;
    tx.update(ref, { leaseUntil });
    setSlot(tx, firestore, worker, { kind: KIND, jobId: id, leaseUntil, lastSeenAt: now });
    return true;
  });
  if (renewed) return { leaseUntil };
  await endHeld(args, now);
  throw invalid("Nobody needs these names any more", 409);
}

/** Ends the job of a worker, and frees the worker. */
async function endHeld({ firestore, source, worker, request }, now, result = null) {
  const isOwn = async (tx) => Boolean(await readHeld(tx, { firestore, worker, request, now }));
  const release = (tx) => setSlot(tx, firestore, worker, { lastSeenAt: now });
  const ended = await finish({ firestore, source, id: request.jobId, now, isOwn, release }, result);
  if (!ended) throw invalid("Worker lease expired", 409);
}

async function failNameCheck(args) {
  if (args.request.errorCode === WORKER_BUSY) await putBack(args, { busy: true });
  else await putBack(args, { counts: true });
  return { completed: false };
}

async function completeNameCheck(args) {
  const { firestore, source, request, processor, now = Date.now(), clock = () => now } = args;
  const id = request.jobId;
  await withLease(args, () => null);
  const transcript = await readTranscript({ firestore, source, id });
  if (!transcript) {
    await endHeld(args, clock());
    return { completed: true };
  }
  const segments = await processor.readOriginal(transcript);
  const passages = new Map(
    passagesToCheck(segments, namesToHear(transcript), transcript.closeNames).map((entry) => [entry.index, entry]),
  );
  const heard = request.passages.flatMap(({ index, text }) => {
    const passage = passages.get(index);
    // The names can change between the two requests. Then the passage has no result.
    return passage ? heardNames(segments[index].text, text, passage.names).map((name) => ({ index, ...name })) : [];
  });
  const suggestions = fittingNames(heard, namesToHear(transcript), segments);
  // The worker can lose the job while the storage is read.
  const at = clock();
  const save = (tx) => {
    tx.update(firestore.collection(JOBS).doc(id), { heardNames: suggestions });
    addToMonth(tx, firestore, { checked: 1, heard: suggestions.length }, at);
  };
  await endHeld(args, at, { numbers: { found: suggestions.length }, save });
  return { completed: true };
}

/** What a worker with this job says: it still runs, it is done, or it failed. */
async function answerNameCheck(operation, args) {
  if (operation === "heartbeat") return heartbeatNameCheck(args);
  const result = await (operation === "fail" ? failNameCheck(args) : completeNameCheck(args));
  await args.processor.cleanupAudio?.();
  return result;
}

function parseNameCheckRequest(operation, body) {
  const field = { heartbeat: "stage", complete: "passages", fail: "errorCode" }[operation];
  const fields = ["kind", "jobId", "leaseToken", field];
  const isPassage = (value) =>
    value && Number.isSafeInteger(value.index) && typeof value.text === "string" && value.text.length <= 16000;
  if (
    !field ||
    Object.keys(body).length !== fields.length ||
    !fields.every((name) => Object.hasOwn(body, name)) ||
    !/^[a-f0-9]{64}$/.test(body.jobId) ||
    !/^[a-f0-9-]{36}$/.test(body.leaseToken) ||
    (operation === "heartbeat" && !STAGES.has(body.stage)) ||
    (operation === "fail" && !FAILURES.has(body.errorCode)) ||
    (operation === "complete" &&
      !(Array.isArray(body.passages) && body.passages.length <= MAX_PASSAGES && body.passages.every(isPassage)))
  )
    throw invalid();
  return body;
}

module.exports = {
  KIND,
  NAME_CHECKS,
  heardNames,
  neededSounds,
  claimNameCheck,
  heartbeatNameCheck,
  failNameCheck,
  completeNameCheck,
  answerNameCheck,
  parseNameCheckRequest,
};

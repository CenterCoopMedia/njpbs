"use strict";

// A second, short run of the speech model for a finished transcript of the free worker, to hear its names better.
//
// - A list of names can make the model lose whole sentences, so the transcript itself is made without one. Here the
//   model gets the names and hears only the passages that can have a wrong name. Its text is not kept.
// - The result is a list of suggestions beside those of nameSuggestions. It never changes the text.
// - The transcript is saved before this job exists, so staff never wait for it. A worker gets this job only when no
//   transcription and no word alignment is open, and loses it when one opens.
// - The audio of a finished transcript is gone. It is prepared again when a worker asks for this job.

const { randomUUID } = require("node:crypto");
const logger = require("firebase-functions/logger");
const {
  NAME_CHECKS,
  addToMonth,
  difference,
  isOtherWord,
  isPeopleOf,
  nameKey,
  namesIn,
  unique,
} = require("./video-transcript-names");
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
const MAX_PASSAGES = 100;
// The model hears fewer names with a longer list. Measured on public recordings of 3 minutes: 6 to 15 names gave
// 9 right spellings in 9 recordings, and 47 names gave 1 in 12.
const NAMES_FOR_PASSAGE = 15;
const MAX_NAME_CHARACTERS = 80;
// In the 9 recordings these limits found each passage with a wrong name, in 20% of the speech.
const NEAR_NAME = 0.25;
const UNSURE = 0.6;
const MAX_CHANGED_WORDS = 4;
// The second run leaves out repeated and filler words, so a longer place also counts when it has almost the same name.
const MAX_CHANGED_WORDS_NEAR = 12;
const STAGES = new Set(["downloading", "transcribing", "finalizing"]);
const FAILURES = new Set(["names_processing_failed", "names_input_failed", "names_model_unavailable", WORKER_BUSY]);
const invalid = (message = "Worker request is invalid", status = 400) => Object.assign(new Error(message), { status });

const textWords = (text) => text.split(/\s+/u).filter((word) => nameKey(word));
const wordKey = (word) => nameKey(word.replace(/['’]s(?=[^\p{L}\p{N}]*$)/u, ""));
const reviewed = (transcript) => transcript.reviewedRevision === (transcript.editRevision ?? 0);

/** The names that a run of words in the passage is close to, whatever its capitals and spaces. */
function nearNames(text, known) {
  const spoken = textWords(text);
  const keys = spoken.map(wordKey);
  const right = new Set(known.flatMap((name) => [name, ...name.split(" ")]).map(nameKey));
  const isNear = (name) => {
    const key = nameKey(name);
    const size = name.split(" ").length;
    if (key.length < 4) return false;
    return keys.some((first, index) => {
      if (first[0] !== key[0]) return false;
      // The model can write one word as two, and two as one.
      return [size - 1, size, size + 1].some((count) => {
        const run = count > 0 && index + count <= keys.length ? keys.slice(index, index + count).join("") : "";
        const longest = Math.max(run.length, key.length);
        if (!run || right.has(run) || run.includes(key) || Math.abs(run.length - key.length) > NEAR_NAME * longest)
          return false;
        return difference(run, key) <= NEAR_NAME && !isOtherWord(spoken.slice(index, index + count).join(" "), name);
      });
    });
  };
  return known.filter((name) => isNear(name) || (name.includes(" ") && isNear(name.split(" ").at(-1))));
}

/** The passages where the model can have written a name wrong, with the names to listen for. */
function passagesToCheck(segments, knownNames) {
  // The worker refuses a very long name, and nobody says one.
  const known = knownNames.filter((name) => nameKey(name) && name.length <= MAX_NAME_CHARACTERS);
  if (!known.length) return [];
  const found = segments.flatMap((segment, index) => {
    const near = nearNames(segment.text, known);
    const parts = new Set(namesIn(segment.text).flatMap((name) => name.split(" ").map(nameKey)));
    const isUnsure = ({ text, confidence }) => confidence < UNSURE && parts.has(wordKey(text));
    if (!near.length && !segment.words?.some(isUnsure)) return [];
    const { startSeconds, endSeconds } = segment;
    const names = unique([...near, ...known]).slice(0, NAMES_FOR_PASSAGE);
    return [{ isNear: near.length > 0, passage: { index, startSeconds, endSeconds, names } }];
  });
  return found
    .sort((a, b) => Number(b.isNear) - Number(a.isNear))
    .slice(0, MAX_PASSAGES)
    .map(({ passage }) => passage)
    .sort((a, b) => a.index - b.index);
}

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
    for (const wanted of [parts, ...(parts.at(-1)?.length > 3 ? [parts.slice(-1)] : [])])
      b.forEach((_, start) => {
        if (wanted.length && wanted.every((part, offset) => b[start + offset] === part))
          wanted.forEach((_part, offset) => inName.add(start + offset));
      });
  }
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
      if (!isOther && (isNear || from.length <= MAX_CHANGED_WORDS)) found.push({ from: bare(place), to: bare(to) });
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
  if (transcript?.phase !== "ready" || !transcript.knownNames?.length || reviewed(transcript)) return null;
  const asset = (await read(firestore.collection("mediaSourceAssets").doc(transcript.assetId))).data();
  return transcriptOnCurrentCopy(asset, transcript, source);
}

/**
 * The newest job for a worker that has nothing else to do, or null. Null is also the answer while the audio is prepared:
 * the next question of the worker finds it.
 */
async function claimNameCheck(args) {
  const { firestore, source, worker, processor, assertBillingEnabled, now = Date.now(), log = logger } = args;
  if (worker.rank !== MAIN_RANK) return null;
  const open = await firestore
    .collection(NAME_CHECKS)
    .where("active", "==", true)
    .orderBy("createdAt", "desc")
    .limit(5)
    .get();
  // A worker does one job at a time. When it asks again, the answer with its lease got lost.
  const next = open.docs.find((row) => !(row.data().leaseUntil > now) || row.data().workerId === worker.id);
  if (!next) return null;
  await assertBillingEnabled();
  const { id } = next;
  const job = next.data();
  const again = job.leaseUntil > now;
  const isOwn = async (tx) => {
    const current = (await tx.get(next.ref)).data();
    return Boolean(current?.active && current.leaseToken === job.leaseToken);
  };
  const end = async (result) => {
    await finish({ firestore, source, id, now, isOwn }, result);
    return null;
  };
  const transcript = await readTranscript({ firestore, source, id });
  if (!transcript || (!again && job.attempt >= MAX_ATTEMPTS)) return end();
  let input;
  let passages;
  try {
    passages = passagesToCheck(await processor.readOriginal(transcript), transcript.knownNames);
    if (!passages.length) return await end({ numbers: { passages: 0 } });
    input = await processor.signInput(transcript, { collection: NAME_CHECKS, id });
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
  const passages = new Map(passagesToCheck(segments, transcript.knownNames).map((entry) => [entry.index, entry]));
  const suggestions = request.passages.flatMap(({ index, text }) => {
    const passage = passages.get(index);
    // The names can change between the two requests. Then the passage has no result.
    return passage ? heardNames(segments[index].text, text, passage.names).map((name) => ({ index, ...name })) : [];
  });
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
  passagesToCheck,
  heardNames,
  claimNameCheck,
  heartbeatNameCheck,
  failNameCheck,
  completeNameCheck,
  answerNameCheck,
  parseNameCheckRequest,
};

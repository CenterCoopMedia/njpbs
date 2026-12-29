"use strict";

// Puts a name into an automatic draft when two independent signs support it. Few people accept the suggestions by hand.
//
// - The first sign is the suggestion itself: `closeNames` (a name of the site is close) or `heardNames` (the second run
//   heard it). The second sign is the same last name in text that a person wrote for this video, or from the other method.
// - A name of a place or an organization ends in an ordinary word ("Sample County"), which proves nothing. There the
//   whole name must be the same, and "County" alone is never put in.
// - When two suggestions give the same words different last names, both stay suggestions. "Exampel" and "Ada Exampel"
//   share a word.
// - A sure name also counts for the same spelling in the rest of the draft: see `repeatedNames`.
// - The end of the job for the second run starts this step, also when no worker could hear the passages. A draft without
//   that job has nothing to put in: each passage with a close name is one to hear.
// - scripts/correct-transcript-names.mjs starts it for the drafts that exist already.
// - The transaction that saves the text checks again that no person touched the draft. The corrected text is a new
//   revision, so an open editor, an export and the search see that the text changed.
// - The suggestions that were put in leave the job, so the same step again finds nothing.

const { isDeepStrictEqual } = require("node:util");
const logger = require("firebase-functions/logger");
const { parseSourceMediaAsset } = require("./source-media-contract");
const {
  NAME_CHECKS,
  bareWord,
  fittingNames,
  nameKey,
  nameSuggestions,
  namesIn,
  namesToHear,
  opensSentence,
} = require("./video-transcript-names");
const { coreWords } = require("./video-transcript-site-names");
const { changesIn, correctSegments, wholeNames } = require("./video-transcript-corrected-names");
const { JOBS, readUnedited } = require("./video-transcript-rerun");
const { preparationPaused } = require("./video-transcript-processor");
const { enqueueVideoSearchShard } = require("./video-search-outbox");

// The last words of names that are not people.
const ORDINARY_LAST_WORDS = new Set(
  (
    "county township borough city town village state states district ward beach park shore island river lake bay creek " +
    "bridge tunnel turnpike parkway highway avenue street road boulevard square plaza station airport center centre hall " +
    "school university college academy institute hospital church library museum theater theatre committee commission " +
    "council board department authority agency association foundation union party court company corporation group news"
  ).split(" "),
);

const lettersOf = (text) => text.match(/[\p{L}\p{M}'’]+/gu) ?? [];
const wordKeys = (words) =>
  words.map((word) =>
    bareWord(word)
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^\p{L}]/gu, ""),
  );

/** The words that must be the same in both signs: the last name of a person, or the whole name of a place. */
function signOf(name) {
  const words = coreWords(name);
  const last = wordKeys(lettersOf(words.at(-1) ?? "")).filter(Boolean);
  if (!last.length) return null;
  if (!ORDINARY_LAST_WORDS.has(last.at(-1))) return last.join(" ");
  return words.length > 1 ? wordKeys(lettersOf(words.join(" "))).join(" ") : null;
}

/** Whether a person wrote these words for the video. In a file name and a tag, a name can have no capital letter. */
function isWritten(asset, sign) {
  const wanted = sign.split(" ");
  const has = (text, needsCapital) => {
    const words = lettersOf(text ?? "");
    const keys = wordKeys(words);
    return words.some((_, start) =>
      wanted.every(
        (key, offset) => keys[start + offset] === key && (!needsCapital || /\p{Lu}/u.test(words[start + offset])),
      ),
    );
  };
  return (
    [asset.name, asset.description, asset.credit].some((text) => has(text, true)) ||
    [asset.originalName, ...asset.tags].some((text) => has(text, false))
  );
}

/** Whether two runs of words can be the same place in the text, whole or in part. */
function canOverlap(one, other) {
  const [a, b] = [one, other].map((text) => text.split(/\s+/u).map(nameKey));
  return Array.from({ length: a.length + b.length - 1 }, (_, index) => index - b.length + 1).some((shift) =>
    a.every((word, index) => index < shift || index >= shift + b.length || word === b[index - shift]),
  );
}

/** Divides the suggestions of a draft: `sure` ones have two signs, and the others stay suggestions. */
function divideNames({ closeNames = [], heardNames = [] }, asset) {
  const signs = (names) => new Set(names.map(({ to }) => signOf(to)));
  const all = [...closeNames, ...heardNames];
  const isSamePlace = (a, b) => a.index === undefined || b.index === undefined || a.index === b.index;
  const isDoubted = (change) =>
    all.some(
      (other) =>
        canOverlap(other.from, change.from) && isSamePlace(other, change) && signOf(other.to) !== signOf(change.to),
    );
  const isSure = (others) => (change) => {
    const sign = signOf(change.to);
    return Boolean(sign) && (others.has(sign) || isWritten(asset, sign)) && !isDoubted(change);
  };
  const isSureClose = isSure(signs(heardNames));
  const isSureHeard = isSure(signs(closeNames));
  return {
    sure: [...closeNames.filter(isSureClose), ...heardNames.filter(isSureHeard)],
    closeNames: closeNames.filter((change) => !isSureClose(change)),
    heardNames: heardNames.filter((change) => !isSureHeard(change)),
  };
}

const countWords = (text) => text.split(/\s+/u).length;

/** The sure corrections, once for each spelling and name, with the passages that they changed. */
function spellingsOf(segments, sure) {
  const spellings = new Map();
  const changes = changesIn(segments, sure);
  for (const { from, to, index } of sure) {
    const key = JSON.stringify([from.toLowerCase(), to]);
    const entry = spellings.get(key) ?? { from, to, passages: new Set(), isSmall: false };
    changes.forEach((found, place) => {
      if ((index ?? place) !== place || !found.some((change) => change.from === from)) return;
      entry.passages.add(place);
      entry.isSmall ||= !/\p{Lu}/u.test(from);
    });
    if (entry.passages.size) spellings.set(key, entry);
  }
  return [...spellings.values()].sort((a, b) => b.passages.size - a.passages.size);
}

/**
 * The other mentions of a spelling that a sure name corrected, as corrections with `places`. The suggestions belong to a
 * passage, and not each passage gets one.
 *
 * - One corrected passage is enough for a mention with a capital letter inside a sentence. The first word of a sentence
 *   and a passage in capitals need two, because there the capital letter shows no name.
 * - A mention in lower case needs two, and one of them in lower case. Some wrong spellings are ordinary words.
 * - A spelling that has a suggestion or a correction with another last name anywhere in the draft stays.
 * - A spelling stays when it, or a longer one with it, got the names of two people, such as "Ada Example" and "Ben Example".
 * - A spelling that people wrote as a name for the video, or that is a known last name, can be right, so it stays.
 * - A mention with a word beside it stays when people wrote the two words together: they are the name of somebody else.
 * - A correction with `places` is no sign for the next one, so the same step again finds nothing.
 * - There is no limit for the number of mentions. The job document has room for more than 10,000, and a draft with more
 *   than that stays as it is, because its save fails as a whole.
 */
function repeatedNames(segments, sure, suggestions, asset, knownNames = []) {
  const spellings = spellingsOf(segments, sure);
  if (!spellings.length) return [];
  const others = [...sure, ...suggestions, ...segments.flatMap(({ text }) => nameSuggestions(text, knownNames))];
  const keysOf = (text) =>
    ` ${wordKeys(lettersOf(text ?? ""))
      .filter(Boolean)
      .join(" ")} `;
  const written = [asset.name, asset.description, asset.credit, asset.originalName, ...asset.tags, ...knownNames].map(
    keysOf,
  );
  // A file name has no capitals and spaces to show a name, so each word of it can be one.
  const inFileName = lettersOf(asset.originalName ?? "");
  const typed = [asset.name, asset.description, asset.credit].flatMap(namesIn);
  const names = [...typed, ...inFileName, ...asset.tags, ...knownNames];
  const rightNames = new Set(names.flatMap((name) => [name, coreWords(name).join(" "), signOf(name)].map(keysOf)));
  const isWrittenTogether = (...words) =>
    words.every(Boolean) && written.some((text) => text.includes(keysOf(words.join(" "))));
  const taken = changesIn(segments, sure);
  const found = new Map();
  for (const { from: spelling, to, passages, isSmall } of spellings) {
    if (rightNames.has(keysOf(spelling))) continue;
    const isOtherName = (name) => !keysOf(name).includes(keysOf(to)) && !keysOf(to).includes(keysOf(name));
    if (spellings.some((other) => canOverlap(other.from, spelling) && isOtherName(other.to))) continue;
    if (others.some((other) => canOverlap(other.from, spelling) && signOf(other.to) !== signOf(to))) continue;
    const isProven = passages.size > 1;
    segments.forEach(({ text }, index) => {
      const isCapitals = !/\p{Ll}/u.test(text);
      for (const { 0: from, index: start } of text.matchAll(wholeNames([spelling], "giu"))) {
        const end = start + from.length;
        if (taken[index].some((change) => change.start < end && start < change.end)) continue;
        const [before, after] = [text.slice(0, start), text.slice(end)];
        const isName = !isCapitals && /\p{Lu}/u.test(from) && !opensSentence(before);
        const isInLowerCase = !/\p{Lu}/u.test(from);
        if (!isName && !(isProven && (isSmall || !isInLowerCase))) continue;
        const [previous, next] = [lettersOf(before).at(-1), lettersOf(after.replace(/^['’]s(?!\p{L})/u, ""))[0]];
        if (isWrittenTogether(previous, from) || isWrittenTogether(from, next)) continue;
        // "Ada Exampel" must not get the name "Ada Example" for its last word.
        const isPartOfName = (word) => word && (/^\p{Lu}/u.test(word) || keysOf(to).includes(keysOf(word)));
        if (countWords(to) > countWords(from) && [previous, next].some(isPartOfName)) continue;
        const place = [...text.matchAll(wholeNames([from]))].findIndex((match) => match.index === start);
        const key = JSON.stringify([from, to, index]);
        const entry = found.get(key) ?? { from, to, index, places: [] };
        entry.places.push(place);
        found.set(key, entry);
        taken[index].push({ start, end });
      }
    });
  }
  return [...found.values()];
}

/** What the step makes of the draft: its corrections and the suggestions that stay. `isDone` when nothing changes. */
function planNames({ job, asset }, original) {
  const { sure, closeNames, heardNames } = divideNames(job, asset);
  const saved = job.correctedNames ?? [];
  // The rule for a name can be newer than the suggestion.
  const proven = [...saved.filter(({ places }) => !places), ...fittingNames(sure, namesToHear(job), original)];
  const repeated = repeatedNames(original, proven, [...closeNames, ...heardNames], asset, job.knownNames);
  const correctedNames = [...proven, ...repeated];
  return {
    sure,
    closeNames,
    heardNames,
    correctedNames,
    isDone: !sure.length && isDeepStrictEqual(correctedNames, saved),
  };
}

/** How many mentions got the name of another passage. */
const countMentions = (corrections) => corrections.reduce((sum, { places = [] }) => sum + places.length, 0);

/** The draft and its video, or null when a person touched it or it has no sure name. */
async function readDraft(get, { firestore, id }) {
  const saved = (await get(firestore.collection(JOBS).doc(id))).data();
  if (!saved?.automatic) return null;
  const snapshot = await get(firestore.collection("mediaSourceAssets").doc(saved.assetId));
  const asset = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
  const job = asset && (await readUnedited(get, { firestore, id, asset }));
  return job && (job.correctedNames?.length || divideNames(job, asset).sure.length) ? { job, asset } : null;
}

/**
 * Puts the sure names into the draft, and writes the number of repeated mentions into the document of the second run.
 * The script takes a draft without that number as one where this step still has to run. Returns whether the text changed.
 */
async function correctNames({ firestore, id, processor, assertBillingEnabled }) {
  const read = await readDraft((ref) => ref.get(), { firestore, id });
  if (!read) return false;
  const { job } = read;
  const original = await processor.readOriginal(job);
  const plan = planNames(read, original);
  const { closeNames, heardNames, correctedNames } = plan;
  const segments = correctSegments(original, correctedNames);
  const isChanged = !isDeepStrictEqual(segments, correctSegments(original, job.correctedNames));
  let editedOutputs = null;
  if (isChanged) {
    await assertBillingEnabled();
    editedOutputs = await processor.edit(job, segments, job.speakerNames ?? {});
  }
  const ref = firestore.collection(JOBS).doc(id);
  const revision = (job.editRevision ?? 0) + 1;
  let isSaved;
  try {
    isSaved = await firestore.runTransaction(async (tx) => {
      const current = await readDraft((query) => tx.get(query), { firestore, id });
      if (!current) return false;
      if (current.job.editRevision !== job.editRevision || !isDeepStrictEqual(planNames(current, original), plan))
        throw Object.assign(new Error("Transcript names changed"), { code: 10 });
      if (!plan.isDone)
        tx.update(ref, {
          closeNames,
          heardNames,
          ...(isChanged ? { correctedNames, editedOutputs, editRevision: revision, correctedRevision: revision } : {}),
        });
      tx.set(firestore.collection(NAME_CHECKS).doc(id), { mentions: countMentions(correctedNames) }, { merge: true });
      if (isChanged) enqueueVideoSearchShard(tx, firestore, job.assetId, job.sourceId);
      return true;
    });
  } catch (error) {
    // The answer can get lost after the save. Then the draft needs the new files.
    const current = (await ref.get()).data();
    if (isChanged && current?.editedOutputs?.["segments.json"] !== editedOutputs["segments.json"])
      await processor.discardEdit(job, editedOutputs);
    throw error;
  }
  if (!isChanged) return false;
  if (!isSaved) await processor.discardEdit(job, editedOutputs);
  else if (job.editedOutputs) await processor.retireEdit(job, job.editedOutputs);
  return isSaved;
}

/** Runs for each write of a second run. Only its end, or a new `correctAt` of the script, reads anything. */
async function correctNamesOnCheckWrite({
  before,
  after,
  firestore,
  id,
  processor,
  assertBillingEnabled,
  log = logger,
}) {
  if (!after || after.active || (before && !before.active && before.correctAt === after.correctAt)) return false;
  try {
    return await correctNames({ firestore, id, processor, assertBillingEnabled });
  } catch (error) {
    // The event comes again after a pause of a service. Any other failure would only repeat.
    if (preparationPaused(error)) throw error;
    log.warn("Transcript names were not corrected", { jobId: id, code: error?.code ?? error?.name ?? null });
    return false;
  }
}

module.exports = { divideNames, planNames, readDraft, correctNames, correctNamesOnCheckWrite };

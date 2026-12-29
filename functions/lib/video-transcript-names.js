"use strict";

// The names that Boardwalk knows for one video, to find a wrong spelling in its free transcript.
//
// - Only text that a person typed gives a name. A name that only a transcript contains never enters the list, or one
//   mistake would mark the right name in every later video.
// - The video itself and the published stories are read when a worker claims the job. Nothing copies them, so a changed
//   title or a withdrawn story counts at once.
// - NAMES holds what staff typed in the transcript editor: one row for each video, replaced at each save.
// - A suggestion with two independent signs goes into an automatic draft: see video-transcript-sure-names.js. Staff choose
//   and save the others.

const logger = require("firebase-functions/logger");
const { FieldValue } = require("firebase-admin/firestore");
const { firestoreDocumentBytes } = require("./document-size");
const { parseSourceMediaAsset } = require("./source-media-contract");

const NAMES = "mediaTranscriptNames/list";
// One job for each finished transcript with a passage to hear again: see video-transcript-name-check.js.
const NAME_CHECKS = "mediaTranscriptNameChecks";
// Firestore refuses a document over 1 MiB. The oldest rows make room.
const MAX_LIST_BYTES = 900_000;
const MAX_KNOWN = 200;
const MAX_NAME_CHARACTERS = 80;
const MAX_NAMES_PER_VIDEO = 60;
const STORIES = 10;

const words = (text) => new Set(text.split(" "));
// A capital letter does not make these a name at the start of a sentence.
const OPENERS = words(
  "a an the and but or so if when while what who where why how as at by for from in on of to with after before about " +
    "this that these those he she it we they you my our his her its their is are was were do does did not no yes now " +
    "then there here also just all some many more most one two three can could will would should have has had let " +
    "el la los las un una y o pero que es se lo por para con como este esta eso en de del al su sus hay no sí",
);
// These have a capital letter and are not names.
const COMMON = words(
  "i i'm i've i'll i'd monday tuesday wednesday thursday friday saturday sunday january february march april may june " +
    "july august september october november december",
);
const CONNECTORS = words("of the de del la las los da van von der bin al");
const TITLES = words("gov sen rep dr mr mrs ms st rev sgt lt jr sr no mt ft prof");
// A name needs a word beside these. In a text they can still be a part of one: "Gov. Ada Example", "April Example".
const TITLE_WORDS = new Set([
  ...TITLES,
  ...words(
    "governor senator representative congressman congresswoman assemblyman assemblywoman councilman councilwoman " +
      "commissioner mayor president secretary doctor professor reverend sergeant lieutenant captain",
  ),
]);
const DATES = words(
  "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september " +
    "october november december mon tue tues wed thu thur thurs fri sat sun jan feb mar apr jun jul aug sep sept oct nov dec",
);
// Words that staff type for a voice without a name.
const VOICE_WORDS = words(
  "speaker voice unknown narrator narration host cohost anchor reporter interviewer interviewee guest man woman male " +
    "female person people child boy girl crowd audience announcer moderator caller student teacher off camera new the and",
);

const strip = (word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
const isCapital = (word) => /^\p{Lu}/u.test(word) && !COMMON.has(word.toLowerCase());
/** The name without capitals, accents, spaces and signs. */
const nameKey = (name) =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** Whether the text has these words in this order, whatever their capitals and signs. */
function saysWords(text, name) {
  const keys = (value) => ` ${value.split(/\s+/u).map(nameKey).filter(Boolean).join(" ")} `;
  return keys(text).includes(keys(name));
}

/** Runs of words with a capital letter, such as "Phil Murphy" or "Pine Barrens". */
function namesIn(text) {
  const names = [];
  let run = [];
  let opens = true;
  let atStart = false;
  const close = () => {
    while (run.length && CONNECTORS.has(run.at(-1).toLowerCase())) run.pop();
    if (atStart) while (run.length && OPENERS.has(run[0].toLowerCase())) run.shift();
    // One word at the start of a sentence can be any word.
    const known = run.length > 1 || !atStart || /^\p{Lu}{2,}$/u.test(run[0] ?? "");
    const name = run.join(" ");
    if (run.length && known && name.length > 1 && name.length <= MAX_NAME_CHARACTERS) names.push(name);
    run = [];
  };
  for (const raw of (text ?? "").split(/(\n)|\s+/u).filter(Boolean)) {
    const word = strip(raw).replace(/['’]s$/u, "");
    if (!word) {
      close();
      opens ||= raw === "\n" || /[.!?]/u.test(raw);
      continue;
    }
    if (/^[^\p{L}\p{N}]/u.test(raw)) close();
    const shortened = /\.$/u.test(raw) && (TITLES.has(word.toLowerCase()) || /^\p{Lu}(\.\p{Lu})*$/u.test(word));
    const capital = isCapital(word);
    // "Route 9" is a name and "9" is not.
    if (capital || (run.length && (CONNECTORS.has(word) || /^\d+$/u.test(word)))) {
      if (!run.length) atStart = opens;
      // The full stop of "Gov." stays, or the name would not be found in the text.
      run.push(shortened ? `${word}.` : word);
    } else close();
    opens = !shortened && /[.!?:]["'”’)]*$/u.test(raw);
    if (!shortened && !raw.endsWith(word)) close();
  }
  close();
  return names;
}

/** Most words of a headline can have a capital letter. Then the capitals do not show the names. */
function isHeadline(text) {
  const long = text
    .split(/\s+/u)
    .map(strip)
    .filter((word) => word.length > 3);
  return long.length > 3 && long.filter(isCapital).length > 0.6 * long.length;
}

/** A speaker name that staff typed, or null for "Speaker 2" and "Male voice". */
function speakerName(value) {
  const name = value.replace(/\s+/gu, " ").trim();
  const parts = name.split(" ").map((part) => strip(part).toLowerCase());
  const generic = parts.every((part) => !part || /\d/u.test(part) || VOICE_WORDS.has(part));
  return generic || !/\p{Lu}/u.test(name) || name.length > MAX_NAME_CHARACTERS ? null : name;
}

/** The number of letters to change, add or take out to make one text into the other. */
function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++)
      row.push(Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1])));
    previous = row;
  }
  return previous.at(-1);
}
/** Whether two spellings can be the same name. */
function isClose(one, other) {
  const [a, b] = [nameKey(one), nameKey(other)];
  return a !== b && distance(a, b) <= 0.3 * Math.max(a.length, b.length);
}

/** The share of letters that differ between two words or names. */
const difference = (a, b) => distance(nameKey(a), nameKey(b)) / Math.max(nameKey(a).length, nameKey(b).length, 1);

// "New Yorkers" and "cubanos" are people of a place.
const PEOPLE = /^(?:s|ers?|i?ans?|enses?|an[oa]s?)$/u;
// These endings also take the place of a last vowel.
const PEOPLE_WITHOUT_VOWEL = /^(?:i?ans?|enses?|an[oa]s?)$/u;
const bareWord = (word) => strip(word).replace(/['’]s$/u, "");
const isAcronym = (word) => /^\p{Lu}[\p{Lu}\p{N}&-]+$/u.test(bareWord(word));

/** Whether the words are the name with the ending for its people. */
function isPeopleOf(from, to) {
  // "WXYZS" is a wrong "WXYZ".
  if (isAcronym(from.split(" ").at(-1)) && isAcronym(to.split(" ").at(-1))) return false;
  const [said, name] = [nameKey(from), nameKey(to)];
  const stem = name.replace(/[aeiouy]$/u, "");
  if (said.startsWith(name)) {
    const ending = said.slice(name.length);
    if (PEOPLE.test(ending) || (name.endsWith("e") && /^rs?$/u.test(ending))) return true;
  }
  return stem !== name && said.startsWith(stem) && PEOPLE_WITHOUT_VOWEL.test(said.slice(stem.length));
}

/** Whether the words are no wrong spelling of the name, however close the letters are. */
function isOtherWord(from, to) {
  if (isPeopleOf(from, to)) return true;
  // Only an acronym can be a wrong spelling of an acronym.
  return to.split(" ").some(isAcronym) && !from.split(" ").some(isAcronym);
}

/** The words of a name as keys, without the titles before it. */
function nameWords(name) {
  const keys = name.split(/\s+/u).map(nameKey).filter(Boolean);
  const first = keys.findIndex((key) => !TITLE_WORDS.has(key));
  return first < 0 ? [] : keys.slice(first);
}

/** Whether a known name has a word that is no title, no part of a date and no number. */
const isName = (name) => nameWords(name).some((key) => !DATES.has(key) && !TITLE_WORDS.has(key) && !/^\d+$/u.test(key));

/** Whether the words cross the end of a sentence. The full stop of "Gov." and of "J." ends none. */
const crossesSentence = (text) =>
  text
    .split(/\s+/u)
    .slice(0, -1)
    .some((word) => /[.!?]["'”’)]*$/u.test(word) && !TITLES.has(nameKey(word)) && !/^(?:\p{Lu}\.)+$/u.test(word));

// These also end a sentence: "He said no. Example left."
const LAST_WORDS = words("no jr sr");
/** Whether the word after this text is the first one of a sentence. The full stop of "Gov." and of "J." ends none. */
function opensSentence(before) {
  const [, word, signs] = before.match(/([\p{L}\p{N}]*)([^\p{L}\p{N}]*)$/u);
  const key = word.toLowerCase();
  const isTitle = /^\p{Lu}/u.test(word) && TITLES.has(key) && !LAST_WORDS.has(key);
  const isShortened = /^\.\s*$/u.test(signs) && (isTitle || /^\p{Lu}$/u.test(word));
  return !word || (!isShortened && /[.!?…:\n"“”‘«¿¡]|(?:^|\s)'$/u.test(signs));
}

/** Whether both are forms of one ordinary word, such as "funding" and "Fund", or "new" and "News". */
function isFormOf(from, to) {
  if (isAcronym(from)) return false;
  const [said, name] = [nameKey(from), nameKey(to)];
  const isLonger = said.startsWith(name) && /^(?:e?s|ing|ed|(?:wo)?m[ae]n)$/u.test(said.slice(name.length));
  return isLonger || (name.startsWith(said) && /^e?s$/u.test(name.slice(said.length)));
}

/** The words without "the" and the like. A word such as "Will" before another capital letter is a part of a name. */
function contentWords(text) {
  const all = text.split(/\s+/u).filter(nameKey);
  const isUpper = (word) => /^\P{L}*\p{Lu}/u.test(word ?? "");
  const content = all.filter(
    (word, index) => !OPENERS.has(bareWord(word).toLowerCase()) || (isUpper(word) && isUpper(all[index + 1])),
  );
  // "when" can be a wrong "Nguyen".
  return content.length ? content : all;
}

/** Whether one first name is a short form of the other, such as "Mike" and "Michael". Both can be right. */
function isShortForm(one, other) {
  const sound = (name) =>
    nameKey(name)
      .replace(/c?k|ch?/gu, "k")
      .replace(/th/gu, "t")
      .replace(/(.)\1/gu, "$1");
  const [short, full] = [sound(one), sound(other)].sort((a, b) => a.length - b.length);
  // "Corey" and "Cory" are two spellings of one name.
  const [bareShort, bareFull] = [short, full].map((name) => name.replace(/(?:ey|ie|[eiy])$/u, ""));
  if (bareShort === bareFull) return false;
  const stem = short.replace(/(?:ie|[ey])$/u, "");
  // One letter more can be a wrong spelling: "Dan" and "Dana", and so can another last vowel: "Marie" and "Maria".
  if (short.length === full.length || full.length - stem.length < 2) return false;
  return (stem.length > 1 && full.startsWith(stem)) || (stem.length > 2 && full.includes(stem));
}

/** Whether two names differ only in a short form of the first name: "Mike Lobb" and "Michael Lobb". */
function isShortFullName(from, wanted, sources) {
  const said = nameWords(from);
  // In "Johnson Jr." of "Mark Johnson Jr.", the first word is no first name.
  const hasFirstName = wanted.length > 1 && sources.every((name) => nameWords(name)[0] === wanted[0]);
  return hasFirstName && said.slice(1).join(" ") === wanted.slice(1).join(" ") && isShortForm(said[0] ?? "", wanted[0]);
}

// First names that are a last name with one "s" more. No other rule tells "Williams" from "Democrats" when the list has
// only that one word, for example from a tag.
const FIRST_NAMES_OF_LAST_NAMES = new Set(
  (
    "abram adam andrew daniel edward jacob matthew michael peter phillip richard robert robin roger steven stephen " +
    "william"
  ).split(" "),
);

// The share of letters that can differ between a name and ordinary words that sound like it.
const SAME_SOUND = 0.7;

/**
 * Whether the change can correct a name. Each suggestion passes here when the transcript opens, also one that was stored
 * before. `written` holds the words that the transcript has without a capital letter.
 */
function correctsName({ from, to }, known, written = new Set()) {
  const wanted = nameWords(to);
  // Only the title differs, and the name after it is right.
  if (!wanted.length || crossesSentence(from) || isOtherWord(from, to)) return false;
  const inOneName = (name) => ` ${nameWords(name).join(" ")} `.includes(` ${wanted.join(" ")} `);
  const sources = known.filter((name) => isName(name) && inOneName(name));
  if (!sources.length) return false;
  const said = contentWords(from);
  const hasCapital = said.some((word) => /\p{Lu}/u.test(word));
  const isLess = !hasCapital || said.length < to.split(" ").length;
  if (isLess && difference(said.join(""), to) > SAME_SOUND) return false;
  if (hasCapital && isShortFullName(from, wanted, sources)) return false;
  if (said.length !== 1 || wanted.length !== 1) return true;
  const [word] = said;
  const [key] = wanted;
  // "funding" and "Fund": the transcript has both as ordinary words.
  if (!hasCapital && written.has(key)) return false;
  // "Democrat" is no wrong "Democrats", but "William" can be a wrong "Williams" when somebody has that last name,
  // also when the list has only "Gov. Williams" or "Williams".
  const isOneWord = sources.every((name) => !/\s/u.test(name)) && !FIRST_NAMES_OF_LAST_NAMES.has(nameKey(word));
  const isWord = !hasCapital || TITLE_WORDS.has(nameKey(word)) || isOneWord;
  if (isWord && isFormOf(word, key)) return false;
  const isFirstName = sources.every((name) => nameWords(name).length > 1 && nameWords(name).at(-1) !== key);
  return !(hasCapital && isFirstName && isShortForm(word, key));
}

/** The heard names that can correct a name of the transcript. */
function fittingNames(heard, known, segments) {
  if (!heard.length) return [];
  const all = segments.flatMap((segment) => segment.text.split(/\s+/u).map(bareWord));
  const written = new Set(all.filter((word) => word && !/\p{Lu}/u.test(word)).map(nameKey));
  return heard.filter((change) => correctsName(change, known, written));
}

/**
 * Names in the text that are close to a known name and not equal to it. The text stays as it is: staff decide. One word
 * counts only beside the last word of a name, because first names are often close to each other.
 */
function nameSuggestions(text, known) {
  const right = new Set(known.flatMap((name) => [name, ...name.split(" ")]).map(nameKey));
  return unique(namesIn(text)).flatMap((from) => {
    const parts = from.split(" ");
    // One short word is close to too many names. The second run can still hear one.
    const isShort = parts.length === 1 && from.length <= 4 && !isAcronym(from);
    if (isShort || !text.includes(from) || parts.every((part) => right.has(nameKey(part)))) return [];
    const [best] = known
      .flatMap((name) => {
        const whole = name.split(" ");
        const to = parts.length === whole.length ? name : parts.length === 1 ? whole.at(-1) : null;
        if (!to || nameKey(to)[0] !== nameKey(from)[0]) return [];
        const pairs = to.split(" ").map((word, index) => difference(word, parts[index]));
        const total = difference(from, to);
        const isNear = total <= 0.34 && Math.max(...pairs) <= 0.5;
        return isNear && correctsName({ from, to }, known) ? [{ from, to, total }] : [];
      })
      .sort((a, b) => a.total - b.total);
    return best ? [{ from: best.from, to: best.to }] : [];
  });
}

const unique = (names) => [...new Map(names.map((name) => [nameKey(name), name])).values()].filter(nameKey);

/** What the saved transcript of one video teaches. `before` holds the words of the machine. */
function taughtNames({ before, after, speakerNames }) {
  const names = [];
  const removed = [];
  after.forEach((segment, index) => {
    const machine = before[index];
    if (!machine || machine.text === segment.text) return;
    const old = namesIn(machine.text);
    const now = namesIn(segment.text);
    const keysOf = (list) => new Set(list.map(nameKey));
    const [oldKeys, nowKeys] = [keysOf(old), keysOf(now)];
    // The words must differ, or a moved full stop would make a machine name look like the name of a person.
    const written = now.filter((name) => !oldKeys.has(nameKey(name)) && !saysWords(machine.text, name));
    names.push(...written);
    // A name can also go because staff cut the sentence. It is wrong only when staff wrote another spelling.
    removed.push(...old.filter((name) => !nowKeys.has(nameKey(name)) && written.some((other) => isClose(name, other))));
  });
  const speakers = Object.values(speakerNames ?? {}).flatMap((name) => speakerName(name) ?? []);
  const short = (list) => unique(list).slice(0, MAX_NAMES_PER_VIDEO);
  return { speakers: short(speakers), names: short(names), removed: short(removed) };
}

/** The newest rows that fit in the list. */
function newestRows(videos) {
  let bytes = firestoreDocumentBytes({ videos: {} }, NAMES);
  const rows = Object.entries(videos).sort(([, a], [, b]) => b.at - a.at);
  const end = rows.findIndex(([id, row]) => (bytes += firestoreDocumentBytes({ [id]: row })) > MAX_LIST_BYTES);
  return Object.fromEntries(end < 0 ? rows : rows.slice(0, end));
}

/**
 * Replaces the row of the video after a save in the transcript editor. Two saves can finish here in the other order, so
 * the row keeps the revision that it comes from. A save without names leaves an empty row, or a late older save would
 * bring the names back.
 */
async function learnNames({ firestore, job, before, after, now = Date.now() }) {
  const taught = taughtNames({ before, after, speakerNames: job.speakerNames });
  return firestore.runTransaction(async (tx) => {
    const ref = firestore.doc(NAMES);
    const videos = (await tx.get(ref)).data()?.videos ?? {};
    const saved = videos[job.assetId];
    if (saved?.transcriptId === job.id && saved.revision > job.editRevision) return false;
    const asset = (await tx.get(firestore.collection("mediaSourceAssets").doc(job.assetId))).data();
    const { id: transcriptId, editRevision: revision } = job;
    // An unrelated edit does not make the names newer, or a spelling that another video took back would return.
    const same = ["speakers", "names", "removed"].every(
      (field) => JSON.stringify(saved?.[field]) === JSON.stringify(taught[field]),
    );
    const at = same ? saved.at : now;
    videos[job.assetId] = { ...taught, tags: asset?.tags ?? [], transcriptId, revision, at };
    tx.set(ref, { videos: newestRows(videos) });
    return true;
  });
}

/** The names of the list for a video. Its own names come first, then those of related videos, then the frequent ones. */
function listedNames(videos, { id, tags }) {
  const own = new Set(tags.map(nameKey));
  const removedAt = new Map();
  const found = new Map();
  for (const [video, row] of Object.entries(videos)) {
    for (const name of row.removed) removedAt.set(nameKey(name), Math.max(row.at, removedAt.get(nameKey(name)) ?? 0));
    const shared = video === id ? Infinity : row.tags.filter((tag) => own.has(nameKey(tag))).length;
    for (const name of unique([...row.speakers, ...row.names])) {
      const entry = found.get(nameKey(name)) ?? { shared: 0, videos: 0, at: 0 };
      found.set(nameKey(name), {
        name: row.at > entry.at ? name : entry.name,
        shared: Math.max(shared, entry.shared),
        videos: entry.videos + 1,
        at: Math.max(row.at, entry.at),
      });
    }
  }
  return [...found]
    .filter(([key, { at }]) => !(removedAt.get(key) >= at))
    .map(([, entry]) => entry)
    .filter((entry) => entry.shared || entry.videos > 1)
    .sort((a, b) => Number(b.shared > a.shared) - Number(a.shared > b.shared) || b.videos - a.videos || b.at - a.at)
    .map(({ name }) => name);
}

/** The names in the title and the description of the video. */
const describedNames = (asset) =>
  unique([...(isHeadline(asset.name) ? [] : namesIn(asset.name)), ...namesIn(asset.description)]);

/** The names in the title, the description and the tags of the video itself. */
function ownNames(asset) {
  return [...describedNames(asset), ...asset.tags.filter((tag) => /\p{Lu}/u.test(tag))];
}

/**
 * How the transcript spells the names of the title and the description. `absent` says nothing about the transcript,
 * because nobody may have said the name. The words are not checked by a person, so this is a sign and not an error rate.
 */
function spelledNames(asset, segments) {
  const text = segments.map((segment) => segment.text).join("\n");
  const names = describedNames({ ...asset, name: asset.name ?? "" });
  const near = new Set(nameSuggestions(text, names).map(({ to }) => nameKey(to)));
  const counts = { right: 0, close: 0, absent: 0 };
  for (const name of names) {
    const last = name.split(" ").at(-1);
    const isNear = (spelling) => near.has(nameKey(spelling));
    // People often say only the last name. The whole name decides first, or "Sampel Falls" would count for its "Falls".
    if (saysWords(text, name)) counts.right++;
    else if (isNear(name)) counts.close++;
    else if (last.length > 3 && saysWords(text, last)) counts.right++;
    else if (isNear(last)) counts.close++;
    else counts.absent++;
  }
  return counts;
}

/** Adds one finished transcript to the numbers of its month, so months can be compared without a scan. */
function countMonth(tx, firestore, counts, now) {
  const withNames = Number(counts.right + counts.close + counts.absent > 0);
  addToMonth(tx, firestore, { transcripts: 1, withNames, ...counts }, now);
}

function addToMonth(tx, firestore, fields, now) {
  tx.set(
    firestore.collection("mediaTranscriptNames").doc(`month-${new Date(now).toISOString().slice(0, 7)}`),
    Object.fromEntries(Object.entries(fields).map(([field, count]) => [field, FieldValue.increment(count)])),
    { merge: true },
  );
}

/** The names to listen for: those that people typed for the video, and those of the site that its words are close to. */
const namesToHear = (job) => unique([...(job.knownNames ?? []), ...(job.closeNames ?? []).map(({ to }) => to)]);

/** Asks for a second run over the names of a finished transcript. */
function queueNameCheck(tx, firestore, job, now) {
  if (!namesToHear(job).length) return;
  const waiting = { transcriptId: job.id, active: true, phase: "queued", attempt: 0, leaseToken: null, leaseUntil: 0 };
  tx.set(firestore.collection(NAME_CHECKS).doc(job.id), { ...waiting, createdAt: now });
}

/** The newest published stories that share a tag with the video. */
async function storyNames(firestore, tags) {
  // The database takes at most 30 values here.
  if (!tags.length) return [];
  const stories = await firestore
    .collection("cmsPosts")
    .where("published.metadata.tags", "array-contains-any", tags.slice(0, 30))
    .where("publiclyVisible", "==", true)
    .orderBy("published.metadata.date", "desc")
    .limit(STORIES)
    .select(...["title", "excerpt", "summary", "credits"].map((field) => `published.metadata.${field}`))
    .get();
  return stories.docs.flatMap((row) => {
    const { title = "", excerpt = "", summary = "", credits } = row.data().published.metadata;
    const authors = Array.isArray(credits) ? credits.map((credit) => credit.displayName ?? credit.name ?? "") : [];
    return [...authors, ...(isHeadline(title) ? [] : namesIn(title)), ...namesIn(excerpt), ...namesIn(summary)];
  });
}

/** The names that people already typed for the video of this job, the most related ones first. */
async function knownNamesFor({ firestore, job, log = logger }) {
  const snapshot = await firestore.collection("mediaSourceAssets").doc(job.assetId).get();
  const asset = parseSourceMediaAsset(snapshot.id, snapshot.data());
  if (!asset) return [];
  // One source that fails does not take the names of the others.
  const without = (source, fallback) => (error) => {
    log.warn("Known names of one source were not read", { source, code: error?.code ?? null });
    return fallback;
  };
  const [stories, videos] = await Promise.all([
    storyNames(firestore, asset.tags).catch(without("stories", [])),
    firestore
      .doc(NAMES)
      .get()
      .then((list) => list.data()?.videos ?? {})
      .catch(without("list", {})),
  ]);
  return unique([...ownNames(asset), ...stories, ...listedNames(videos, asset)])
    .filter(isName)
    .slice(0, MAX_KNOWN);
}

module.exports = {
  NAMES,
  NAME_CHECKS,
  TITLE_WORDS,
  bareWord,
  nameKey,
  difference,
  isClose,
  isFormOf,
  isHeadline,
  isPeopleOf,
  isOtherWord,
  opensSentence,
  unique,
  namesIn,
  saysWords,
  speakerName,
  taughtNames,
  learnNames,
  newestRows,
  listedNames,
  ownNames,
  knownNamesFor,
  nameSuggestions,
  fittingNames,
  spelledNames,
  countMonth,
  addToMonth,
  namesToHear,
  queueNameCheck,
};

"use strict";

// The names that people wrote anywhere on the site, to find a wrong spelling in a free transcript.
//
// - The list has the text of each published story and the title, description and tags of each video. A transcript never
//   enters it. A story that is withdrawn and a video that is deleted leave it at once.
// - One compressed document holds it, so a finished transcript costs one read. Each changed story or video replaces its
//   own text there. Only a missing list is made from a full read, after the first release or when somebody deletes it.
// - The text decides which words are wrong. A word that somebody wrote is right ("Jets" is no wrong "Mets"), and a word
//   that somebody wrote without a capital letter is no name ("manager"). Each other word must be close and start with
//   the same letter.
// - Measured on 141 drafts against 177 stories: 93 full names in 43 videos. None is wrong by reading, and one stays in
//   doubt. The spelling limits of nameSuggestions alone gave 294 more names, and most single words in them were wrong.

const { brotliCompressSync, brotliDecompressSync, constants } = require("node:zlib");
const { parseSourceMediaAsset } = require("./source-media-contract");
const {
  TITLE_WORDS,
  bareWord,
  difference,
  fittingNames,
  isClose,
  isFormOf,
  isHeadline,
  nameKey,
  namesIn,
  unique,
} = require("./video-transcript-names");

const SITE = "mediaTranscriptNames/site";
// Firestore refuses a document over 1 MiB. In December 2026 the list had 170 KB for 318 stories and videos, so this is
// room for about 1,700. The texts that nobody changed for the longest time make room.
const MAX_BYTES = 900_000;
// The same limits as nameSuggestions: the letters that can differ in the whole name, and in one word of it.
const NEAR_NAME = 0.34;
const NEAR_WORD = 0.5;

const SMALL_WORDS = new Set("a an the and of for in on at to new".split(" "));
const SUFFIXES = new Set("jr sr ii iii iv junior senior".split(" "));
const NOT_TEXT = /url|href|id$|type|style|html_class/i;

const plain = (html) =>
  html
    .replace(/<[^>]+>|&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&[lr]squo;|&#39;/g, "’")
    .replace(/&\w+;/g, " ");

/** The strings of the blocks that a reader can see. One lowercase word is a setting, such as "left". */
function blockTexts(value) {
  if (typeof value === "string") return /\s|^\p{Lu}/u.test(value) ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(blockTexts);
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => (NOT_TEXT.test(key) ? [] : blockTexts(child)));
}

/** What people wrote in a published story, or null when readers cannot see it. */
function storyEntry(snapshot) {
  const post = snapshot?.data();
  if (!post?.publiclyVisible || !post.published) return null;
  const { title, excerpt, summary, credits } = post.published.metadata ?? {};
  const authors = Array.isArray(credits) ? credits.map((credit) => credit.displayName ?? credit.name) : [];
  const text = [title, excerpt, summary, ...authors, ...blockTexts(post.published.blocks)].filter(Boolean).join("\n");
  return { text: plain(text), tags: [] };
}

/** What people wrote about a video, or null when it is deleted. */
function videoEntry(snapshot) {
  const asset = snapshot?.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
  return asset && { text: [asset.name, asset.description].filter(Boolean).join("\n"), tags: asset.tags };
}

const SOURCES = {
  story: { collection: "cmsPosts", entryOf: storyEntry },
  video: { collection: "mediaSourceAssets", entryOf: videoEntry },
};

const unpack = (snapshot) => JSON.parse(brotliDecompressSync(snapshot.data().texts).toString("utf8"));

/** The compressed list. The first entries are the oldest. */
function pack(entries) {
  const options = { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } };
  let kept = entries;
  let texts = brotliCompressSync(JSON.stringify(kept), options);
  while (texts.length > MAX_BYTES) {
    kept = kept.slice(Math.ceil(kept.length / 20));
    texts = brotliCompressSync(JSON.stringify(kept), options);
  }
  return { texts };
}

/** Every published story and every video, the ones that changed last at the end. */
async function readSite(firestore) {
  const [stories, videos] = await Promise.all([
    firestore
      .collection("cmsPosts")
      .where("publiclyVisible", "==", true)
      .select(
        "publiclyVisible",
        "published.blocks",
        ...["title", "excerpt", "summary", "credits"].map((field) => `published.metadata.${field}`),
      )
      .get(),
    firestore.collection("mediaSourceAssets").where("lifecycle", "==", "active").get(),
  ]);
  const rows = (kind, { docs }) =>
    docs.map((row) => ({ row, id: `${kind}/${row.id}`, entry: SOURCES[kind].entryOf(row) }));
  return [...rows("story", stories), ...rows("video", videos)]
    .filter(({ entry }) => entry)
    .sort((a, b) => a.row.updateTime.toMillis() - b.row.updateTime.toMillis())
    .map(({ id, entry }) => [id, entry]);
}

/** Runs for each write of a story or a video. A write that changes none of its text reads nothing. */
async function updateSiteNames({ firestore, kind, before, after }) {
  const { collection, entryOf } = SOURCES[kind];
  if (JSON.stringify(entryOf(before)) === JSON.stringify(entryOf(after))) return false;
  const { id } = after ?? before;
  const ref = firestore.doc(SITE);
  // The list that this makes has the change too, but another writer can be first with an older list.
  const made = (await ref.get()).exists ? null : pack(await readSite(firestore));
  return firestore.runTransaction(async (tx) => {
    const list = await tx.get(ref);
    if (!list.exists) {
      if (!made) throw new Error("The list of names was deleted during a change");
      tx.set(ref, made);
      return true;
    }
    // Events can come late or in another order, so the document of today decides.
    const entry = entryOf(await tx.get(firestore.collection(collection).doc(id)));
    const others = unpack(list).filter(([other]) => other !== `${kind}/${id}`);
    tx.set(ref, pack(entry ? [...others, [`${kind}/${id}`, entry]] : others));
    return true;
  });
}

const wordsOf = (text) =>
  text
    .split(/[\s—–/-]+/u)
    .map(bareWord)
    .filter(nameKey);

/** The words of a name without the titles before it and without "Jr." after it. */
function coreWords(name) {
  const words = name.split(" ");
  while (words.length && TITLE_WORDS.has(nameKey(words[0]))) words.shift();
  while (words.length && SUFFIXES.has(nameKey(words.at(-1)))) words.pop();
  return words;
}

/** Whether a name has two words that say who or what it is. "The Samples" and "U.S. Samples" have one. */
const isFullName = (words) =>
  words.filter(
    (word) =>
      !TITLE_WORDS.has(nameKey(word)) &&
      !SMALL_WORDS.has(word.toLowerCase()) &&
      !/^\p{Lu}[\p{Lu}\p{N}.&-]+$/u.test(word),
  ).length > 1;

/** The full names of the list, and the words that people wrote. */
function readVocabulary(entries) {
  const written = new Set();
  const ordinary = new Set();
  const names = new Map();
  for (const [, { text, tags }] of entries) {
    for (const word of wordsOf(text)) {
      written.add(nameKey(word));
      if (!/\p{Lu}/u.test(word)) ordinary.add(nameKey(word));
    }
    // People type tags without capital letters, also for a name.
    for (const word of tags.flatMap(wordsOf)) written.add(nameKey(word));
    // The capitals of a headline show no names. A sentence with many names is no headline.
    const lines = text.split("\n").filter((line) => /[.!?]["'”’)]*\s*$/u.test(line) || !isHeadline(line));
    for (const name of [...lines, ...tags].flatMap(namesIn)) {
      const words = coreWords(name);
      if (isFullName(words)) names.set(nameKey(words.join(" ")), words);
    }
  }
  return { written, ordinary, names };
}

/** Whether the word of the transcript can be a wrong spelling of the word of the name. */
function isWrongWord(said, right, { written, ordinary }) {
  if (wordsOf(said).every((word) => written.has(nameKey(word))) || ordinary.has(nameKey(right))) return false;
  const [short, long] = [said, right].map(nameKey).sort((a, b) => a.length - b.length);
  if (short[0] !== long[0] || isFormOf(said, right) || isFormOf(right, said)) return false;
  // "Northwest" is no wrong "North", and "Ronnie" no wrong "Ron".
  if (long.startsWith(short) && long.length - short.length > 1) return false;
  return difference(said, right) <= NEAR_WORD;
}

/** The closest full name for these words, or null. */
function closestName(words, vocabulary) {
  const isSame = (word, index) => nameKey(word) === nameKey(words[index]);
  const said = words.join(" ");
  if (vocabulary.names.has(nameKey(said))) return null;
  const [best] = [...vocabulary.names.values()]
    .filter(
      (name) =>
        name.length === words.length &&
        !name.every(isSame) &&
        name.every((word, index) => isSame(word, index) || isWrongWord(words[index], word, vocabulary)),
    )
    .map((name) => ({ to: name.join(" "), total: difference(said, name.join(" ")) }))
    .filter(({ total }) => total <= NEAR_NAME)
    .sort((a, b) => a.total - b.total);
  return best?.to ?? null;
}

const hasWords = (text, words) => ` ${wordsOf(text).join(" ")} `.includes(` ${wordsOf(words).join(" ")} `);

/** The full names in the text that are close to a name of the site. */
function closeFullNames(spoken, vocabulary) {
  const found = new Map();
  for (const words of spoken)
    for (let start = 0; start < words.length; start++)
      for (let end = start + 2; end <= words.length; end++) {
        const run = words.slice(start, end);
        const to = closestName(run, vocabulary);
        if (to) found.set(run.join(" "), to);
      }
  return found;
}

/** The last names in the text that are close to the last name of a person whom the video names in full. */
function closeLastNames(spoken, people, vocabulary) {
  const found = new Map();
  for (const words of spoken) {
    if (words.length !== 1) continue;
    const [said] = words;
    const [best] = people
      .map((name) => name.at(-1))
      .filter((last) => isClose(said, last) && isWrongWord(said, last, vocabulary))
      .sort((a, b) => difference(said, a) - difference(said, b));
    if (best) found.set(said, best);
  }
  return found;
}

/**
 * The names in the passages that are close to a name of the site, as { index, from, to } with the number of the passage.
 * A last name counts only when the whole name, or a close form of it, is in the transcript or in the text of the video.
 */
function closeNames(segments, entries, assetId) {
  const vocabulary = readVocabulary(entries);
  const text = segments.map((segment) => segment.text).join("\n");
  const spoken = unique(namesIn(text)).map(coreWords);
  const full = closeFullNames(spoken, vocabulary);
  const own = entries.find(([id]) => id === `video/${assetId}`)?.[1];
  const near = [text, own?.text ?? "", ...(own?.tags ?? [])];
  const corrected = new Set(full.values());
  const people = [...vocabulary.names.values()].filter((words) => {
    const name = words.join(" ");
    return corrected.has(name) || near.some((part) => part.includes(name));
  });
  const all = [...full, ...closeLastNames(spoken, people, vocabulary)].map(([from, to]) => ({ from, to }));
  const known = [...people.map((words) => words.join(" ")), ...corrected];
  const changes = fittingNames(all, known, segments);
  return segments.flatMap((segment, index) => {
    const here = changes.filter(({ from }) => segment.text.includes(from) && hasWords(segment.text, from));
    const isPart = ({ from }) => here.some((other) => other.from !== from && hasWords(other.from, from));
    return here.filter((change) => !isPart(change)).map((change) => ({ index, ...change }));
  });
}

/** The close names of a finished transcript. Without a list there are none. */
async function readCloseNames({ firestore, segments, assetId }) {
  if (!segments.length) return [];
  const list = await firestore.doc(SITE).get();
  return list.exists ? closeNames(segments, unpack(list), assetId) : [];
}

module.exports = { SITE, storyEntry, videoEntry, updateSiteNames, closeNames, readCloseNames };

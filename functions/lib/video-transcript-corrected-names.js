"use strict";

// The names that Boardwalk itself corrected in the text of an automatic draft: see video-transcript-sure-names.js.
//
// - `correctedNames` of the job has each correction as { from, to }, with `index` when it is for one passage only, and
//   with `places` when it is for some of the equal words there only, counted from 0. A new correction starts from the
//   words of the machine again, so the same corrections always give the same text.
// - `correctedNames` of a passage also says which of the equal names in its text are corrections (`places`), because the
//   passage can have had the right name too. The editor marks these places and gives the old words back.
// - A corrected name is text of the machine. `machineText` gives it to learnNames beside the first words, so a person who
//   keeps a corrected name does not teach it.

const { nameKey, saysWords } = require("./video-transcript-names");

const normalized = (text) => text.trim().replace(/\s+/gu, " ");

/** Finds whole names only, so "Sampel" stays in "Sampelton". A longer name goes first. */
function wholeNames(names, flags = "gu") {
  const choices = [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${choices.join("|")})(?![\\p{L}\\p{N}])`, flags);
}

/** The changes to the text as { from, to, start, end }. A passage in capitals gets the name in capitals. */
function findChanges(text, corrections) {
  const isCapitals = !/\p{Ll}/u.test(text);
  const found = corrections
    .flatMap(({ from, to, places }) =>
      [...text.matchAll(wholeNames([from]))]
        .filter((_, place) => !places || places.includes(place))
        .map(({ index }) => ({
          from,
          to: isCapitals ? to.toUpperCase() : to,
          start: index,
          end: index + from.length,
        })),
    )
    .sort((a, b) => a.start - b.start || b.end - a.end);
  let end = 0;
  return found.filter((change) => {
    if (change.start < end) return false;
    end = change.end;
    return change.to !== change.from;
  });
}

/** The timed words with the changes. The first and the last time of each name stay as they are. */
function changeWords(words, changes) {
  const changed = [...words];
  let end = -1;
  const spans = words.map(({ text }) => {
    const start = end + 1;
    end = start + text.trim().length;
    return { start, end };
  });
  // From the end, so the places before a change stay right.
  for (const change of changes.toReversed()) {
    const first = spans.findIndex((span) => span.end > change.start);
    const last = spans.findIndex((span) => span.end >= change.end);
    const said = changed.slice(first, last + 1);
    const text = said.map((word) => word.text.trim()).join(" ");
    const offset = change.start - spans[first].start;
    const parts = (text.slice(0, offset) + change.to + text.slice(offset + change.end - change.start)).split(" ");
    const count = Math.min(said.length, parts.length);
    const named = said.slice(0, count).map((word, index) => ({ ...word, text: parts[index] }));
    named[count - 1].text = parts.slice(count - 1).join(" ");
    named[count - 1].endSeconds = said.at(-1).endSeconds;
    changed.splice(first, said.length, ...named);
  }
  return changed;
}

function correctPassage(segment, corrections) {
  const changes = corrections.length ? findChanges(segment.text, corrections) : [];
  if (!changes.length) return segment;
  let text = "";
  let end = 0;
  const starts = changes.map((change) => {
    text += segment.text.slice(end, change.start);
    end = change.end;
    text += change.to;
    return text.length - change.to.length;
  });
  text += segment.text.slice(end);
  const correctedNames = new Map();
  changes.forEach(({ from, to }, index) => {
    const place = [...text.matchAll(wholeNames([to]))].findIndex((match) => match.index === starts[index]);
    const id = JSON.stringify([from, to]);
    const entry = correctedNames.get(id) ?? { from, to, places: [] };
    if (place >= 0) entry.places.push(place);
    correctedNames.set(id, entry);
  });
  const spoken = segment.words && normalized(segment.words.map((word) => word.text.trim()).join(" "));
  // Without the same words as the text, the times already count for nothing.
  const isTimed = spoken !== undefined && spoken === normalized(segment.text);
  return {
    ...segment,
    text,
    ...(isTimed ? { words: changeWords(segment.words, findChanges(spoken, corrections)) } : {}),
    correctedNames: [...correctedNames.values()],
  };
}

const forPassage = (corrections, place) => corrections.filter(({ index }) => index === undefined || index === place);

/** The words of the machine with the corrections. */
const correctSegments = (segments, corrections = []) =>
  segments.map((segment, place) => correctPassage(segment, forPassage(corrections, place)));

/** The changes in each passage. */
const changesIn = (segments, corrections) =>
  segments.map((segment, place) => findChanges(segment.text, forPassage(corrections, place)));

/** Pairs of equal words, as [index in a, index in b], in the order of both texts. */
function equalWords(a, b) {
  const longest = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      longest[i][j] = a[i] === b[j] ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
  /** @type {[number, number][]} */
  const pairs = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (longest[i + 1][j] >= longest[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** The marks that still fit after a person changed the text of the passage: their words stand in both texts. */
function keptMarks({ correctedNames = [] }, before, after) {
  const words = (text) => [...text.matchAll(/\S+/gu)];
  const [a, b] = [words(before), words(after)];
  if (!correctedNames.length || Math.max(a.length, b.length) > 1000) return [];
  const keys = (list) => list.map(([word]) => nameKey(word));
  // The start and the end of the texts count as equal words.
  const moved = new Map([[-1, -1], ...equalWords(keys(a), keys(b)), [a.length, b.length]]);
  const isIn = (word, { index }) => word && index >= word.index && index < word.index + word[0].length;
  return correctedNames.flatMap((mark) => {
    const [old, now] = [before, after].map((text) => [...text.matchAll(wholeNames([mark.to]))]);
    const places = mark.places.flatMap((place) => {
      const from = a.findIndex((entry) => isIn(entry, old[place]));
      const to = moved.get(from);
      // The same name can also stand where a person typed it. A word beside it tells the two apart.
      const hasNeighbor = moved.get(from - 1) === to - 1 || moved.get(from + 1) === to + 1;
      const word = hasNeighbor ? b[to] : undefined;
      const kept = now.findIndex((match) => isIn(word, match));
      return kept < 0 ? [] : [kept];
    });
    return places.length ? [{ ...mark, places }] : [];
  });
}

/**
 * Whether Boardwalk already corrected these words here. When they are back, a person took the old words back. A
 * correction with `places` leaves other equal words in the passage. While its mark is there, those are the words.
 */
const wasCorrected = (corrections = [], place, { from }, marks = []) =>
  forPassage(corrections, place).some(
    (correction) =>
      saysWords(from, correction.from) && !(correction.places && marks.some((mark) => mark.from === correction.from)),
  );

/** Every word that the machine wrote in each passage, before and after its own corrections. */
const machineText = (segments, corrections) =>
  correctSegments(segments, corrections).map((segment, index) =>
    segment === segments[index] ? segment : { ...segment, text: `${segments[index].text}\n${segment.text}` },
  );

/** Whether a person changed or reviewed the text. A correction by Boardwalk gives a new revision too. */
const hasPersonEdit = (job) => (job.editRevision ?? 0) !== (job.correctedRevision ?? 0);

module.exports = {
  wholeNames,
  changesIn,
  correctSegments,
  equalWords,
  keptMarks,
  wasCorrected,
  machineText,
  hasPersonEdit,
};

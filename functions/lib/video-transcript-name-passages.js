"use strict";

// The passages of a finished transcript that the free worker hears again: see video-transcript-name-check.js. The choice
// is made when the transcript is saved, so a transcript without such a passage never waits for a second run. It is made
// again from the same text when the worker gets the job, and when its answer arrives.

const { difference, isOtherWord, nameKey, namesIn, unique } = require("./video-transcript-names");

const MAX_PASSAGES = 100;
// The model hears fewer names with a longer list. Measured on public recordings of 3 minutes: 6 to 15 names gave
// 9 right spellings in 9 recordings, and 47 names gave 1 in 12.
const NAMES_FOR_PASSAGE = 15;
const MAX_NAME_CHARACTERS = 80;
// In the 9 recordings these limits found each passage with a wrong name, in 20% of the speech.
const NEAR_NAME = 0.25;
const UNSURE = 0.6;
// One wrong letter is a large part of a last name such as "Pou" or "Kean". There a word counts only with the capital
// letter of a name, so "put" and "keen" stay ordinary words.
const SHORT_NAME = 4;
const NEAR_SHORT_NAME = 0.5;

const textWords = (text) => text.split(/\s+/u).filter((word) => nameKey(word));
const wordKey = (word) => nameKey(word.replace(/['’]s(?=[^\p{L}\p{N}]*$)/u, ""));

const isShortName = (name) => nameKey(name).length > 2 && nameKey(name).length <= SHORT_NAME;

/** The names that a run of words in the passage is close to, whatever its capitals and spaces. */
function nearNames(text, known) {
  const named = namesIn(text).filter((name) => !name.includes(" "));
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
  const isNearShort = (last) =>
    isShortName(last) &&
    named.some(
      (word) =>
        nameKey(word)[0] === nameKey(last)[0] &&
        !right.has(nameKey(word)) &&
        difference(word, last) <= NEAR_SHORT_NAME &&
        !isOtherWord(word, last),
    );
  const isNearLast = (last) => isNear(last) || isNearShort(last);
  return known.filter((name) => isNear(name) || (name.includes(" ") && isNearLast(name.split(" ").at(-1))));
}

/**
 * The passages where the model can have written a name wrong, with the names to listen for. `closeNames` has the
 * spellings in the text that are close to a name of the site.
 */
function passagesToCheck(segments, knownNames, closeNames = []) {
  // The worker refuses a very long name, and nobody says one.
  const known = knownNames.filter((name) => nameKey(name) && name.length <= MAX_NAME_CHARACTERS);
  if (!known.length) return [];
  const found = segments.flatMap((segment, index) => {
    const close = closeNames.filter(({ from }) => segment.text.includes(from)).map(({ to }) => to);
    const near = unique([...close, ...nearNames(segment.text, known)]);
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

module.exports = { MAX_PASSAGES, NEAR_NAME, isShortName, passagesToCheck, textWords, wordKey };

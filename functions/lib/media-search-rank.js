"use strict";

// Keyword search for the media library and every media picker. Each space-separated term
// must appear in the record's search text, in any order, and a plural term also matches its
// singular forms, so "studios" finds "studio". Matches rank by field: name, then tags, then alt
// text, then description, then the remaining text. Inside that order a match at the start of a
// word, and a field that holds the whole phrase (with or without its spaces), rank first, so
// "news room" ranks a "newsroom" tag first among tag matches.
//
// A term also matches two neighbouring words of one value that spell it together, so "newsroom"
// finds "news room" and "broll" finds "b-roll". The pair must start and end at word edges (a
// final s may follow), which keeps "cart" from matching "music arts".

const WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u;
const VOWEL = /[aeiouy]/u;
// Words that end in s but are not plurals. Spelling cannot tell "news" from a plural of "new",
// so this follows the Snowball English stemmer's invariant forms (snowballstem.org).
const INVARIANT = new Set(["news", "atlas", "cosmos", "bias", "andes", "howe"]);
const MIN_FORM_LENGTH = 3;
// Two words written with one of these between them match the term that joins them. The hyphen
// stays last, where a regular expression class reads it as a character and not as a range.
const JOIN_SEPARATORS = [" ", "_", "-"];
const MIN_JOINED_LENGTH = 4;
// "a" and "i" are words of their own: "along" must not match "a long".
const LONE_WORDS = new Set(["a", "i"]);
// Search text splits into terms at spaces and at punctuation that separates words, as in
// "dusk,harbor", "dusk/harbor" or "dusk—harbor". Other punctuation at either end of a term
// drops, and text of punctuation alone stays as typed.
//
// Hyphens, apostrophes, periods and underscores stay inside a term, and the term matches as
// typed: "b-roll" (184 production videos), "o'brien", "u.s.", "101526_news". Splitting them
// would turn "b-roll" into a one-letter term that matches nearly every record. "dusk.harbor"
// therefore does not find "Dusk harbor" (coordinator decision, Dec. 1, 2026, review round 3).
//
// A single letter or digit keeps a "+", "++" or "#" that ends it: "C++", "C#", "A+". Without
// the sign it would be a term that matches nearly every record.
const SIGNED_WORD = /(?<![\p{L}\p{M}\p{N}])[\p{L}\p{N}](?:\+{1,2}|#)(?![\p{L}\p{M}\p{N}+#])/u;
const PLAIN_WORD = /[^\s,;:/\\|+&()[\]{}<>"“”«»!?\u2013\u2014]+/u;
const TERM = new RegExp(`(?<signed>${SIGNED_WORD.source})|${PLAIN_WORD.source}`, "gu");
const EDGE_PUNCTUATION = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;

function lower(text) {
  return text.toLocaleLowerCase("en-US");
}

// The forms a term matches: the term, then its singular forms when it reads as a plural, after
// Snowball's step 1a.
function termForms(term) {
  if (INVARIANT.has(term) || !term.endsWith("s") || term.endsWith("ss")) return [term];
  const singulars = term.endsWith("ies")
    ? [`${term.slice(0, -3)}y`, term.slice(0, -1)]
    : /(?:s|x|z|ch|sh)es$/u.test(term)
      ? [term.slice(0, -2), term.slice(0, -1)]
      : // A final s drops only after a vowel earlier than the letter before it: "menus" finds
        // "menu", while "gas", "bus" and "yes" stay as typed.
        VOWEL.test(term.slice(0, -2))
        ? [term.slice(0, -1)]
        : [];
  return [term, ...singulars.filter((form) => form.length >= MIN_FORM_LENGTH)];
}

// Matches the text of two words that spell one of the forms, or null when no form can split.
function joinedPattern(forms) {
  const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&");
  const splits = forms
    .filter((form) => form.length >= MIN_JOINED_LENGTH)
    .flatMap((form) => Array.from({ length: form.length - 1 }, (_, i) => [form.slice(0, i + 1), form.slice(i + 1)]))
    .filter((pair) => !pair.some((word) => LONE_WORDS.has(word)))
    .map((pair) => pair.map(escaped).join(`[${JOIN_SEPARATORS.join("")}]`));
  if (!splits.length) return null;
  const word = "[\\p{L}\\p{M}\\p{N}]";
  return new RegExp(`(?<!${word})(?:${splits.join("|")})s?(?!${word})`, "u");
}

/**
 * Three-letter grams of which every text that matches the term holds at least one, or null when
 * a form is too short to have one. A match inside one word, and a pair whose first word has three
 * or more letters, holds the start of the form. After a shorter first word, the second word holds
 * the letters that follow it; the pair of a four-letter form ("hd tv") holds them around the break.
 */
function candidateGrams({ forms }) {
  if (forms.some((form) => form.length < 3)) return null;
  const grams = new Set();
  for (const form of forms) {
    grams.add(form.slice(0, 3));
    if (form.length < MIN_JOINED_LENGTH) continue;
    if (!LONE_WORDS.has(form[0])) grams.add(form.slice(1, 4));
    if (form.length > 4) grams.add(form.slice(2, 5));
    else for (const separator of JOIN_SEPARATORS) grams.add(form[1] + separator + form[2]);
  }
  return [...grams];
}

/**
 * The distinct lowercase terms of a search. `forms` lists what each term matches, and `joined`
 * is the pattern of two words that spell a form.
 */
function mediaSearchTerms(q) {
  const words = [...lower(q).matchAll(TERM)]
    .map(({ 0: text, groups }) => groups.signed ?? text.replace(EDGE_PUNCTUATION, ""))
    .filter(Boolean);
  const terms = words.length ? words : lower(q).split(/\s+/u).filter(Boolean);
  return [...new Set(terms)].map((term) => {
    const forms = termForms(term);
    return { term, forms, joined: joinedPattern(forms) };
  });
}

function startsWord(text, index) {
  return index === 0 || !WORD_CHARACTER.test(text[index - 1]);
}

// Where the lowercase text holds the term, or null: the first match at the start of a word, else
// a match inside a word, else two words that spell the term.
function termMatch(text, { forms, joined }) {
  let inside = null;
  for (const needle of forms) {
    for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) {
      if (startsWord(text, index)) return { index, length: needle.length, wordStart: true };
      inside ??= { index, length: needle.length, wordStart: false };
    }
  }
  if (inside) return inside;
  const pair = joined?.exec(text);
  return pair ? { index: pair.index, length: pair[0].length, wordStart: false } : null;
}

// Score of one term in one field: 0 when absent, else four times the field weight, plus two
// at a word start. The field decides the order; a word start only breaks ties inside it. Two
// words that spell the term score like a match inside a word.
function fieldScore(text, term, weight) {
  const match = termMatch(text, term);
  return match ? weight * 4 + (match.wordStart ? 2 : 0) : 0;
}

/** Whether the lowercase text holds a match of the term. */
function matchesTerm(text, term) {
  return fieldScore(text, term, 1) > 0;
}

function weightedFields(asset) {
  const strings = (values) => values.filter((value) => typeof value === "string");
  return [
    [6, strings([asset.name])],
    [5, strings(asset.tags ?? [])],
    [4, strings([asset.altText])],
    [3, strings([asset.description])],
  ].map(([weight, values]) => [weight, lower(values.join("\n"))]);
}

/**
 * The relevance of an asset for the parsed terms, or 0 when a term is missing. The lowercase
 * search text (`mediaSearchText`: names, tags, alt text, description, filename, credit,
 * license, categories and labels, voiceover fields) decides whether a term matches; the
 * weighted fields only order the matches. The values of `all` must be on lines of their own, so
 * the end of one value and the start of the next never join into a match.
 */
function mediaSearchScore(asset, terms, all) {
  if (!terms.length) return 0;
  const fields = weightedFields(asset);
  let score = 0;
  for (const term of terms) {
    const anywhere = fieldScore(all, term, 1);
    if (!anywhere) return 0;
    score += Math.max(anywhere, ...fields.map(([weight, text]) => fieldScore(text, term, weight)));
  }
  if (terms.length < 2) return score;
  // The whole phrase only breaks ties, below one field step, so it never lifts a lower field.
  const phrase = terms.map(({ term }) => term).join(" ");
  const joined = phrase.replaceAll(" ", "");
  return score + (fields.some(([, text]) => text.includes(phrase) || text.includes(joined)) ? 1 : 0);
}

const MAX_EXCERPT_LENGTH = 80;
// A card shows one line, so only a word or two comes before the match.
const EXCERPT_LEAD = 12;

// The text around `match`, at most MAX_EXCERPT_LENGTH characters, cut between words where it can.
function excerptAround(text, match) {
  let start = Math.max(0, match.index - EXCERPT_LEAD);
  if (start > 0) {
    const gap = text.slice(start - 1, match.index).search(/[^\p{L}\p{M}\p{N}]/u);
    if (gap !== -1) start += gap;
  }
  let end = Math.min(text.length, start + MAX_EXCERPT_LENGTH - 2);
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space >= match.index + match.length) end = space;
  }
  return `${start > 0 ? "…" : ""}${text.slice(start, end).toWellFormed()}${end < text.length ? "…" : ""}`;
}

// The excerpt in pieces, in reading order, with `match: true` on each piece that matched a term.
function markedParts(text, terms) {
  const lowered = lower(text);
  const matches = terms
    .map((term) => termMatch(lowered, term))
    .filter((match) => match !== null)
    .sort((left, right) => left.index - right.index);
  const parts = [];
  let end = 0;
  for (const { index, length } of matches) {
    if (index < end) continue;
    if (index > end) parts.push({ text: text.slice(end, index) });
    end = index + length;
    parts.push({ text: text.slice(index, end), match: true });
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}

/**
 * Where a search result matched, as `{ field, excerpt }`, or null when its name holds every term
 * and so already shows the match. `fields` lists `[field, values]` pairs, best first. The first
 * field that holds the most of the terms missing from the name gives the quote.
 */
function mediaSearchMatch(name, terms, fields) {
  const nameText = lower(name);
  const missing = terms.filter((term) => !matchesTerm(nameText, term));
  let best = null;
  for (const [field, values] of missing.length ? fields : []) {
    const joined = values.filter((value) => typeof value === "string").join(", ");
    const lowered = lower(joined);
    // Lowercasing can lengthen a letter, and the positions below must fit the quoted text.
    const text = lowered.length === joined.length ? joined : lowered;
    const matches = missing.map((term) => termMatch(lowered, term)).filter((match) => match !== null);
    if (matches.length > (best?.matches.length ?? 0)) best = { field, text, matches };
  }
  if (!best) return null;
  // One space for each line break or tab keeps the match in its place. The match comes from the
  // stored text, where a line break never joins two words.
  const shown = best.text.replace(/\s/gu, " ");
  return { field: best.field, excerpt: markedParts(excerptAround(shown, best.matches[0]), terms) };
}

module.exports = { candidateGrams, matchesTerm, mediaSearchMatch, mediaSearchScore, mediaSearchTerms };

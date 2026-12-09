"use strict";

// Keyword search for the media library and every media picker. Each space-separated term
// must appear in the record's search text, in any order, and a plural term also matches its
// singular forms, so "studios" finds "studio". Matches rank by field: name, then tags, then alt
// text, then description, then the remaining text. Inside that order a match at the start of a
// word, and a field that holds the whole phrase (with or without its spaces), rank first, so
// "news room" ranks a "newsroom" tag first among tag matches.

const WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u;
const VOWEL = /[aeiouy]/u;
// Words that end in s but are not plurals. Spelling cannot tell "news" from a plural of "new",
// so this follows the Snowball English stemmer's invariant forms (snowballstem.org).
const INVARIANT = new Set(["news", "atlas", "cosmos", "bias", "andes", "howe"]);
const MIN_FORM_LENGTH = 3;
// Search text splits into terms at spaces and at punctuation that separates words, as in
// "dusk,harbor", "dusk/harbor" or "dusk—harbor". Other punctuation at either end of a term
// drops, and text of punctuation alone stays as typed.
//
// Hyphens, apostrophes, periods and underscores stay inside a term, and the term matches as
// typed: "b-roll" (184 production videos), "o'brien", "u.s.", "101526_news". Splitting them
// would turn "b-roll" into a one-letter term that matches nearly every record. "dusk.harbor"
// therefore does not find "Dusk harbor" (coordinator decision, Dec. 1, 2026, review round 3).
const TERM_SEPARATOR = /[\s,;:/\\|+&()[\]{}<>"“”«»!?\u2013\u2014]+/u;
const EDGE_PUNCTUATION = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;

function lower(text) {
  return text.toLocaleLowerCase("en-US");
}

// The forms a term matches: the term, then its singular forms when it reads as a plural, after
// Snowball's step 1a. Every form shares the term's first letters, so the candidate gram drawn
// from the shared root is stored for every match.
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

function commonPrefix(forms) {
  let prefix = forms[0];
  for (const form of forms) while (!form.startsWith(prefix)) prefix = prefix.slice(0, -1);
  return prefix;
}

/**
 * The distinct lowercase terms of a search. `forms` lists what each term matches; `root` is
 * the prefix every form shares, which the indexed read draws its candidate gram from.
 */
function mediaSearchTerms(q) {
  const words = lower(q)
    .split(TERM_SEPARATOR)
    .map((term) => term.replace(EDGE_PUNCTUATION, ""))
    .filter(Boolean);
  const terms = words.length ? words : lower(q).split(/\s+/u).filter(Boolean);
  return [...new Set(terms)].map((term) => {
    const forms = termForms(term);
    return { term, forms, root: commonPrefix(forms) };
  });
}

function startsWord(text, index) {
  return index === 0 || !WORD_CHARACTER.test(text[index - 1]);
}

// Score of one term in one field: 0 when absent, else four times the field weight, plus two
// at a word start. The field decides the order; a word start only breaks ties inside it.
function fieldScore(text, forms, weight) {
  let best = 0;
  for (const needle of forms) {
    for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) {
      if (startsWord(text, index)) return weight * 4 + 2;
      best = weight * 4;
    }
  }
  return best;
}

function weightedFields(asset) {
  const strings = (values) => values.filter((value) => typeof value === "string");
  return [
    [6, strings([asset.name])],
    [5, strings(asset.tags ?? [])],
    [4, strings([asset.altText])],
    [3, strings([asset.description])],
  ].map(([weight, values]) => [weight, lower(values.join(" "))]);
}

/**
 * The relevance of an asset for the parsed terms, or 0 when a term is missing. The lowercase
 * search text (`mediaSearchText`: names, tags, alt text, description, filename, credit,
 * license, categories and labels, voiceover fields) decides whether a term matches; the
 * weighted fields only order the matches.
 *
 * A term matches inside one value only, so "newsroom" does not match "news room". Joined-word
 * matching is out of scope here by coordinator ruling on #927: it must keep the indexed
 * candidate read complete while category labels stay out of the index, and #934 tracks it.
 */
function mediaSearchScore(asset, terms, all) {
  if (!terms.length) return 0;
  const fields = weightedFields(asset);
  let score = 0;
  for (const { forms } of terms) {
    const anywhere = fieldScore(all, forms, 1);
    if (!anywhere) return 0;
    score += Math.max(anywhere, ...fields.map(([weight, text]) => fieldScore(text, forms, weight)));
  }
  if (terms.length < 2) return score;
  // The whole phrase only breaks ties, below one field step, so it never lifts a lower field.
  const phrase = terms.map(({ term }) => term).join(" ");
  const joined = phrase.replaceAll(" ", "");
  return score + (fields.some(([, text]) => text.includes(phrase) || text.includes(joined)) ? 1 : 0);
}

module.exports = { mediaSearchScore, mediaSearchTerms };

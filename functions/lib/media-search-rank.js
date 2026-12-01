"use strict";

// Keyword search for the media library and every media picker. Each space-separated term
// must appear in the record's search text, in any order, and a plural term also matches its
// singular stem, so "studios" finds "studio". Matches rank by field: name, then tags, then alt
// text, then description, then the remaining text. A match at the start of a word counts
// double. A search of several terms also scores the whole phrase, with and without its spaces,
// so "news room" ranks a "newsroom" tag and "news desk" ranks "NJ PBS News desk" first.

const WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u;

function lower(text) {
  return text.toLocaleLowerCase("en-US");
}

function singular(term) {
  if (term.length <= 3 || !term.endsWith("s") || term.endsWith("ss")) return term;
  const stem = term.endsWith("ies") ? term.slice(0, -3)
    : /(?:s|x|z|ch|sh)es$/u.test(term) ? term.slice(0, -2)
      : term.slice(0, -1);
  return stem.length >= 3 ? stem : term;
}

/** The distinct lowercase terms of a search, each with the stem it may also match. */
function mediaSearchTerms(q) {
  return [...new Set(lower(q).split(/\s+/u).filter(Boolean))].map((term) => ({ term, stem: singular(term) }));
}

function startsWord(text, index) {
  return index === 0 || !WORD_CHARACTER.test(text[index - 1]);
}

// Score of one term in one field: 0 when absent, the weight inside a word, double at a word start.
function fieldScore(text, { term, stem }, weight) {
  let best = 0;
  for (const needle of term === stem ? [term] : [term, stem]) {
    for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) {
      if (startsWord(text, index)) return weight * 2;
      best = weight;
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
  for (const term of terms) {
    const anywhere = fieldScore(all, term, 1);
    if (!anywhere) return 0;
    score += Math.max(anywhere, ...fields.map(([weight, text]) => fieldScore(text, term, weight)));
  }
  if (terms.length < 2) return score;
  const phrase = terms.map(({ term }) => term).join(" ");
  const joined = phrase.replaceAll(" ", "");
  const phraseScore = Math.max(...fields.map(([weight, text]) =>
    Math.max(fieldScore(text, { term: phrase, stem: phrase }, weight), fieldScore(text, { term: joined, stem: joined }, weight))));
  return score + phraseScore * terms.length;
}

module.exports = { mediaSearchScore, mediaSearchTerms };

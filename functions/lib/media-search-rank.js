"use strict";

// Keyword search for the media library and every media picker. Each space-separated term
// must appear in the record's search text, in any order, and a plural term also matches its
// singular forms, so "studios" finds "studio". Matches rank by field: name, then tags, then alt
// text, then description, then the remaining text; inside one field a match at the start of a
// word ranks first. A search of several terms also scores the whole phrase, with and without
// its spaces, so "news room" ranks a "newsroom" tag and "news desk" ranks "NJ PBS News desk" first.

const WORD_CHARACTER = /[\p{L}\p{M}\p{N}]/u;
// A singular form shorter than this collides with unrelated short words: "news" would match
// "new", which nearly every New Jersey record holds. Shorter plurals match only as typed.
const MIN_SINGULAR_LENGTH = 4;

function lower(text) {
  return text.toLocaleLowerCase("en-US");
}

// The forms a term matches: the term, then its singular forms when it reads as a plural.
// Words ending in -ss, -us or -is are singular (glass, campus, basis). Every form shares the
// term's first letters, so the candidate gram drawn from them is stored for every match.
function termForms(term) {
  if (!term.endsWith("s") || /(?:ss|us|is)$/u.test(term)) return [term];
  const singulars = term.endsWith("ies") ? [`${term.slice(0, -3)}y`, term.slice(0, -1)]
    : /(?:s|x|z|ch|sh)es$/u.test(term) ? [term.slice(0, -2), term.slice(0, -1)]
      : [term.slice(0, -1)];
  return [term, ...singulars.filter((form) => form.length >= MIN_SINGULAR_LENGTH)];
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
  return [...new Set(lower(q).split(/\s+/u).filter(Boolean))].map((term) => {
    const forms = termForms(term);
    return { term, forms, root: commonPrefix(forms) };
  });
}

function startsWord(text, index) {
  return index === 0 || !WORD_CHARACTER.test(text[index - 1]);
}

// Score of one term in one field: 0 when absent, else twice the field weight, plus one at a
// word start. The field decides the order; a word start only breaks ties inside a field.
function fieldScore(text, forms, weight) {
  let best = 0;
  for (const needle of forms) {
    for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) {
      if (startsWord(text, index)) return weight * 2 + 1;
      best = weight * 2;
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
  const phrase = terms.map(({ term }) => term).join(" ");
  const joined = phrase.replaceAll(" ", "");
  const phraseScore = Math.max(...fields.map(([weight, text]) =>
    Math.max(fieldScore(text, [phrase], weight), fieldScore(text, [joined], weight))));
  return score + phraseScore * terms.length;
}

module.exports = { mediaSearchScore, mediaSearchTerms };

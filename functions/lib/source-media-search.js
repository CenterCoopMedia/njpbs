"use strict";

// Keyword search for shared videos. It uses the media library's ranked word matcher
// (media-search-rank.js) over each video's name, tags and description, so the Videos tab, the
// All media Videos column and the image library match and order the same search text the same
// way: every term in any order and field, plural forms, name matches first.

const { mediaSearchScore, mediaSearchTerms } = require("./media-search-rank");
const { objectKeyWithinSource } = require("./media-sources");
const { parseSourceMediaAsset } = require("./source-media-contract");
const { sourceMediaQuery } = require("./source-media-query");

// A search reads every active video of a source, page by page, and keeps only the matches. The
// video library held 456 active videos on Dec. 1, 2026: one read of about 280 ms.
const READ_PAGE_SIZE = 1_000;

// Search text is NFKC-normalized and lowercased (normalizeSearchPrefix), so stored text is too.
function normalized(text) {
  return typeof text === "string" ? text.toWellFormed().normalize("NFKC").toLocaleLowerCase("en-US") : null;
}

function searchFields(asset) {
  const tags = (asset.tags ?? []).map(normalized).filter((tag) => tag !== null);
  const fields = { name: normalized(asset.name), tags, description: normalized(asset.description) };
  const text = [fields.name, ...tags, fields.description].filter((value) => value !== null).join("\n");
  return { fields, text };
}

/** Best match first; equal scores in document id order, which edits never change. */
function compareRanked(left, right) {
  return right.score - left.score || Buffer.compare(Buffer.from(left.asset.id), Buffer.from(right.asset.id));
}

/** The ranked entries after a page boundary `{ score, id }`, or all of them without one. */
function rankedAfter(ranked, boundary) {
  if (!boundary) return ranked;
  const position = { score: boundary.score, asset: { id: boundary.id } };
  return ranked.filter((entry) => compareRanked(entry, position) > 0);
}

/**
 * Every active video of the source that matches each term of `request.q`, as `{ asset, score }`
 * in `compareRanked` order. `request` may carry the Videos tab's equality filters; `accept`
 * filters a parsed asset further.
 */
async function rankedSourceAssets(firestore, source, request, documentIdField, accept = () => true) {
  const terms = mediaSearchTerms(request.q);
  if (!terms.length) return [];
  const ranked = [];
  let cursor = null;
  for (;;) {
    const { query } = sourceMediaQuery(firestore, source.id,
      { ...request, cursor, sort: "updated_desc" }, documentIdField);
    const { docs } = await query.limit(READ_PAGE_SIZE).get();
    for (const document of docs) {
      const asset = parseSourceMediaAsset(document.id, document.data());
      if (!asset || asset.sourceId !== source.id || !objectKeyWithinSource(source, asset.objectKey) || !accept(asset)) {
        continue;
      }
      const { fields, text } = searchFields(asset);
      const score = mediaSearchScore(fields, terms, text);
      if (score > 0) ranked.push({ asset, score });
    }
    if (docs.length < READ_PAGE_SIZE) break;
    const last = docs.at(-1);
    cursor = { sort: last.data().updatedAtSort, id: last.id };
  }
  return ranked.sort(compareRanked);
}

module.exports = { READ_PAGE_SIZE, compareRanked, rankedAfter, rankedSourceAssets };

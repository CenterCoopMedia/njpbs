"use strict";

// Keyword search for shared videos. It uses the media library's ranked word matcher
// (media-search-rank.js) over each video's name, tags and description, so the Videos tab, the
// All media Videos column and the image library match and order the same search text the same
// way: every term in any order and field, plural forms, name matches first.

const { mediaSearchScore, mediaSearchTerms } = require("./media-search-rank");
const { objectKeyWithinSource } = require("./media-sources");
const { parseSourceMediaAsset } = require("./source-media-contract");
const { sourceMediaQuery } = require("./source-media-query");

// A search reads a source's active videos, newest update first, and ranks them in memory. The
// video library held 456 active videos on Dec. 1, 2026: one read of about 280 ms. A source
// past this bound is ranked over its most recently updated videos.
const MAX_RANKED_VIDEOS = 5_000;

function videoSearchText(asset) {
  return [asset.name, ...(asset.tags ?? []), asset.description]
    .filter((value) => typeof value === "string")
    .join("\n")
    .toLocaleLowerCase("en-US");
}

/**
 * The source's active videos that match every term of `request.q`, best match first, ties in
 * newest update order. `request` may carry the Videos tab's equality filters; `accept` filters
 * a parsed asset further. Each entry is `{ asset, score }`.
 */
async function rankedSourceAssets(firestore, source, request, documentIdField, accept = () => true) {
  const terms = mediaSearchTerms(request.q);
  if (!terms.length) return [];
  const { query } = sourceMediaQuery(firestore, source.id,
    { ...request, cursor: null, sort: "updated_desc" }, documentIdField);
  const { docs } = await query.limit(MAX_RANKED_VIDEOS).get();
  const ranked = [];
  for (const document of docs) {
    const asset = parseSourceMediaAsset(document.id, document.data());
    if (!asset || asset.sourceId !== source.id || !objectKeyWithinSource(source, asset.objectKey) || !accept(asset)) {
      continue;
    }
    const score = mediaSearchScore(asset, terms, videoSearchText(asset));
    if (score > 0) ranked.push({ asset, score });
  }
  // Array sort is stable, so equal scores keep the read's update order.
  return ranked.sort((left, right) => right.score - left.score);
}

module.exports = { MAX_RANKED_VIDEOS, rankedSourceAssets };

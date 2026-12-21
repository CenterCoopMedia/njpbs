"use strict";

// Keyword search for shared videos. It uses the media library's ranked word matcher
// (media-search-rank.js) over each video's name, tags and description, so the Videos tab, the
// All media Videos column and the image library match and order the same search text the same
// way: every term in any order and field, plural forms, name matches first.

const { readCursor, writeCursor } = require("./media-discovery-cursor");
const { mediaSearchScore, mediaSearchTerms } = require("./media-search-rank");
const { objectKeyWithinSource } = require("./media-sources");
const { parseSourceMediaAsset } = require("./source-media-contract");
const { sourceMediaQuery } = require("./source-media-query");

// A continuation is one Firestore document, which holds at most 1 MiB and 40,000 index entries.
// The library held 483 active videos on Dec. 21, 2026.
const MAX_CONTINUATION_IDS = 5_000;

// Search text is NFKC-normalized and lowercased (normalizeSearchPrefix), so stored text is too.
function normalized(text) {
  return typeof text === "string" ? text.normalize("NFKC").toLocaleLowerCase("en-US") : null;
}

function searchFields(asset) {
  const tags = (asset.tags ?? []).map(normalized).filter((tag) => tag !== null);
  const fields = { name: normalized(asset.name), tags, description: normalized(asset.description) };
  const text = [fields.name, ...tags, fields.description].filter((value) => value !== null).join("\n");
  return { fields, text };
}

/** The search score of one asset; 0 when a term is missing. */
function searchScore(asset, terms) {
  const { fields, text } = searchFields(asset);
  return mediaSearchScore(fields, terms, text);
}

/** The test `rankedSourceAssets` applies through its query and scores, for a record read by its id. */
function storedMatch(request, accept) {
  const terms = mediaSearchTerms(request.q);
  return (asset, data) =>
    (!request.tag || data.tags?.includes(request.tag)) &&
    (!request.createdBy || data.createdBy === request.createdBy) &&
    (!request.rightsStatus || data.rightsStatus === request.rightsStatus) &&
    (!request.metadataUpdateRequested || data.metadataUpdateRequested === true) &&
    searchScore(asset, terms) > 0 &&
    accept(asset);
}

/** Best match first; equal scores in document id order. */
function compareRanked(left, right) {
  return right.score - left.score || Buffer.compare(Buffer.from(left.asset.id), Buffer.from(right.asset.id));
}

function sourceAsset(sourcesById, id, data) {
  const asset = parseSourceMediaAsset(id, data);
  const source = asset && sourcesById.get(asset.sourceId);
  return source && objectKeyWithinSource(source, asset.objectKey) ? asset : null;
}

/**
 * Every active video of the source that matches each term of `request.q`, as `{ asset, score }`
 * in `compareRanked` order. One query reads the whole source at one point in time; the video
 * library held 456 active videos on Dec. 1, 2026 (about 280 ms). `request` may carry the Videos
 * tab's equality filters; `accept` filters a parsed asset further.
 * @param {(asset: NonNullable<ReturnType<typeof parseSourceMediaAsset>>) => boolean} [accept]
 */
async function rankedSourceAssets(firestore, source, request, documentIdField, accept = () => true) {
  const terms = mediaSearchTerms(request.q);
  if (!terms.length) return [];
  const { query } = sourceMediaQuery(
    firestore,
    source.id,
    { ...request, cursor: null, sort: "updated_desc" },
    documentIdField,
  );
  const { docs } = await query.get();
  const sources = new Map([[source.id, source]]);
  const ranked = [];
  for (const document of docs) {
    const asset = sourceAsset(sources, document.id, document.data());
    if (!asset || !accept(asset)) continue;
    const score = searchScore(asset, terms);
    if (score > 0) ranked.push({ asset, score });
  }
  return ranked.sort(compareRanked);
}

/**
 * One page of a ranked video search. The first page calls `rank` and stores the ranked ids in a
 * continuation, at most MAX_CONTINUATION_IDS of them, so a later page reads only its own records and keeps the order staff saw first,
 * whatever edits happen in between. A record deleted or moved out of the sources since then is
 * left out of its page. With `request`, so is a record edited so that it no longer matches: the
 * Videos tab reloads a later page after an edit on it. No continuation is written when
 * `canContinue()` is false after ranking.
 */
async function rankedVideoPage(
  firestore,
  { token, binding, limit, sources, rank, request = null, accept = () => true, canContinue = () => true },
) {
  let ids;
  let offset = 0;
  let assets;
  if (token === undefined || token === null) {
    const ranked = await rank();
    ids = ranked.slice(0, MAX_CONTINUATION_IDS).map(({ asset }) => asset.id);
    assets = ranked.slice(0, limit).map(({ asset }) => asset);
  } else {
    ({ ids, offset } = (await readCursor(firestore, token, binding)).after);
    const sourcesById = new Map(sources.map((source) => [source.id, source]));
    const matches = request && storedMatch(request, accept);
    const pageIds = ids.slice(offset, offset + limit);
    const documents = pageIds.length
      ? await firestore.getAll(...pageIds.map((id) => firestore.collection("mediaSourceAssets").doc(id)))
      : [];
    assets = documents.flatMap((document) => {
      const data = document.exists ? document.data() : null;
      const asset = data && sourceAsset(sourcesById, document.id, data);
      return asset && (!matches || matches(asset, data)) ? [asset] : [];
    });
  }
  const end = offset + limit;
  const nextCursor =
    canContinue() && ids.length > end ? await writeCursor(firestore, binding, { ids, offset: end }, ids.length) : null;
  return { assets, nextCursor };
}

module.exports = { compareRanked, rankedSourceAssets, rankedVideoPage };

"use strict";

const { FieldPath } = require("firebase-admin/firestore");
const { hasCapability } = require("./rbac");
const { isAudioReadAdmitted, mayUseMedia } = require("./media-access");
const {
  DEFAULT_MEDIA_KINDS,
  isMediaAssetId,
  mediaAssetSummary,
  mediaSearchText,
  withSearchMatch,
  matchesLibraryMetadata,
} = require("./media-library");
const { hasMetadataBounds } = require("./media-browse-metadata");
const {
  MEDIA_DISCOVERY_SCHEMA,
  MEDIA_DISCOVERY_STATE,
  BROWSE_TERM,
  OVERFLOW_TERM,
  INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT,
  discoveryTerm,
  isCurrentMediaDiscovery,
  storedActiveMediaCount,
} = require("./media-discovery");
const { candidateGrams, matchesTerm, mediaSearchScore, mediaSearchTerms } = require("./media-search-rank");
const {
  CURSOR_COLLECTION,
  CURSOR_LIFETIME_MS,
  MediaDiscoveryError,
  discoveryDigest,
  readCursor,
  writeCursor,
} = require("./media-discovery-cursor");

const MAX_DISCOVERY_CANDIDATES = 120;
// A filtered or merged list drops some candidates, so a longer page reads more of them.
const DISCOVERY_CANDIDATES_PER_ROW = 4;
const DEFAULT_DISCOVERY_PAGE_SIZE = 30;
// Favorite states for a page come with it, and one read answers up to 100 items.
const MAX_DISCOVERY_PAGE_SIZE = 100;
const OWNER_CHUNK_SIZE = 6;
// A keyword search drops the summaries that cannot reach the first page after this many
// candidates, so the summaries it holds stay bounded as the library grows.
const SEARCH_PRUNE_INTERVAL = 100;
const SORT_KEYS = Object.freeze({
  name: "nameKey",
  createdAt: "createdAtKey",
  updatedAt: "updatedAtKey",
  sizeBytes: "sizeBytesKey",
});

function authorizedOwners(principal, kind, audioReadAdmitted = false) {
  const capabilities =
    kind === "audio" && audioReadAdmitted === true
      ? ["media.audio.read", "media.upload", "media.manage"]
      : ["media.image.read", "media.upload", "media.manage"];
  // Categories never authorize a media read. A held media capability uses one
  // bounded site-wide branch, including when the role grant names content areas.
  return capabilities.some((capability) => hasCapability(principal, capability)) ? null : [];
}

// Live labels are deliberately excluded from stored grams. A term matches inside one value of
// the search text, and every match holds one of the term's candidate grams. When no label matches
// the term, the value that matches is stored, so those grams select every match. Use the longest
// such term; otherwise read every candidate through the browse term.
function searchCandidateTerms(q, categoryLabels) {
  const labels = Object.values(categoryLabels).map((label) => label.toLocaleLowerCase("en-US"));
  const selected = mediaSearchTerms(q)
    .filter((term) => candidateGrams(term) && !labels.some((label) => matchesTerm(label, term)))
    .sort((left, right) => right.term.length - left.term.length)[0];
  return selected ? candidateGrams(selected).map(discoveryTerm) : null;
}

function ownerChunkSize(kinds) {
  // Two kinds and two search terms expand each owner into four five-filter clauses.
  // Four owners keep filters plus sort orders below Firestore's 100-constraint limit.
  return kinds?.length === 2 ? 4 : OWNER_CHUNK_SIZE;
}

function discoveryQueries(firestore, { owners, kinds, terms, sort, direction, after = null, limit, fields }) {
  const chunks = owners === null ? [null] : [];
  if (owners !== null) {
    const chunkSize = ownerChunkSize(kinds);
    for (let i = 0; i < owners.length; i += chunkSize) chunks.push(owners.slice(i, i + chunkSize));
  }
  return chunks.map((chunk) => {
    let query = firestore
      .collection("media_assets")
      .where("mediaDiscovery.schema", "==", MEDIA_DISCOVERY_SCHEMA)
      .where("mediaDiscovery.eligible", "==", true)
      .where(
        "mediaDiscovery.terms",
        terms === null ? "array-contains" : "array-contains-any",
        terms === null ? BROWSE_TERM : [...terms, OVERFLOW_TERM],
      );
    if (kinds?.length === 1) query = query.where("kind", "==", kinds[0]);
    else if (kinds?.length === 2) query = query.where("kind", "in", kinds);
    if (chunk) query = query.where("category", "in", chunk);
    query = query.orderBy(`mediaDiscovery.${SORT_KEYS[sort]}`, direction);
    if (sort !== "name") query = query.orderBy("mediaDiscovery.nameKey", direction);
    query = query.orderBy(FieldPath.documentId(), direction);
    if (after) query = query.startAfter(...after);
    if (fields) query = query.select(...fields, "mediaDiscovery");
    return query.limit(limit);
  });
}

function position(document, sort) {
  const index = document.get("mediaDiscovery");
  return sort === "name" ? [index.nameKey, document.id] : [index[SORT_KEYS[sort]], index.nameKey, document.id];
}

function comparePositions(left, right, direction) {
  for (let i = 0; i < left.length; i++) {
    const comparison =
      typeof left[i] === "number"
        ? Math.sign(left[i] - right[i])
        : Buffer.compare(Buffer.from(left[i]), Buffer.from(right[i]));
    if (comparison) return direction === "asc" ? comparison : -comparison;
  }
  return 0;
}

function matchesFilters(summary, query) {
  if (!(query.kinds.length ? query.kinds : DEFAULT_MEDIA_KINDS).includes(summary.kind)) return false;
  return (
    matchesLibraryMetadata(summary, query) &&
    (!query.categories.length || summary.categories.some((id) => query.categories.includes(id)))
  );
}

function matches(summary, query, terms, labels) {
  return mediaSearchScore(summary, terms, mediaSearchText(summary, labels)) > 0 && matchesFilters(summary, query);
}

function emptyLibrary(query, records, nextCursor, matched) {
  return {
    records,
    paging: "cursor",
    nextCursor,
    total: nextCursor === null ? matched : null,
    allCount:
      !query.q &&
      !query.categories.length &&
      !query.kinds.length &&
      !query.metadataUpdateRequested &&
      !hasMetadataBounds(query) &&
      nextCursor === null
        ? matched
        : null,
    page: query.page,
    pageCount: null,
    categoryCounts: null,
    kindCounts: null,
  };
}

// Every record a search returns must carry a current index entry, so the check runs on matches.
// A match keeps its id, score and sort position, plus its summary until pruning drops it.
function scoreCandidate(document, query, searchTerms, categoryLabels, usable) {
  const data = document.data();
  const summary = mediaAssetSummary(document.id, data);
  if (!usable(summary) || !matchesFilters(summary, query)) return null;
  const score = mediaSearchScore(summary, searchTerms, mediaSearchText(summary, categoryLabels));
  if (!score) return null;
  if (!isCurrentMediaDiscovery(document.id, data)) {
    throw new MediaDiscoveryError(503, "Media search index needs repair.");
  }
  return { id: document.id, summary, score, position: position(document, query.sort) };
}

function rankOrder(query) {
  const byRelevance = query.sort === "updatedAt" && query.direction === "desc";
  return (left, right) => {
    const leftExact = left.id === query.q;
    if (leftExact !== (right.id === query.q)) return leftExact ? -1 : 1;
    if (byRelevance && left.score !== right.score) return right.score - left.score;
    return comparePositions(left.position, right.position, query.direction);
  };
}

// Release the summaries that cannot reach the first page. An exact id only joins at the front.
function keepLeadingSummaries(ranked, order, keep) {
  ranked.sort(order);
  for (let i = keep; i < ranked.length; i++) ranked[i].summary = null;
}

// A keyword search reads every candidate that holds its gram, keeps the records whose text
// holds every term, and ranks them before paging. The active library is capped at
// INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT records, so one read per owner branch is complete.
// Each read is streamed and each candidate is scored as it arrives: a candidate's index terms
// (up to 514) are needed only for its freshness check, so a search holds a few candidates'
// terms rather than the whole library's. With every candidate held, four to six searches at
// once exceeded the 256 MiB instance. Branches stream one after another for the same reason.
// The default sort (newest update first) ranks by relevance and breaks ties by that sort; any
// other sort keeps its own order. An exact asset id always comes first. The continuation keeps
// the ranked ids, so a later page reads only its own records. The binding returns the caller to
// the first page when access, labels or the query change. A media write does not: staff edit and
// delete from a later page and stay on it, so a page leaves out each record that was deleted or
// no longer matches.
async function rankedMatches(
  firestore,
  { query, categoryLabels, summaryFields, owners, indexedKinds, searchTerms, usable, pageSize },
) {
  const exactRead = isMediaAssetId(query.q)
    ? firestore
        .getAll(firestore.collection("media_assets").doc(query.q), { fieldMask: summaryFields })
        .then(([doc]) => doc)
    : Promise.resolve(null);
  // A failed exact read is reported after the candidate reads, not as an unhandled rejection.
  exactRead.catch(() => {});
  const order = rankOrder(query);
  const ranked = [];
  const candidateQueries = discoveryQueries(firestore, {
    owners,
    kinds: indexedKinds,
    terms: searchCandidateTerms(query.q, categoryLabels),
    sort: query.sort,
    direction: query.direction,
    limit: INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT,
    fields: summaryFields,
  });
  let scored = 0;
  for (const candidateQuery of candidateQueries) {
    for await (const document of candidateQuery.stream()) {
      const match = scoreCandidate(document, query, searchTerms, categoryLabels, usable);
      if (match) ranked.push(match);
      if (++scored % SEARCH_PRUNE_INTERVAL === 0) keepLeadingSummaries(ranked, order, pageSize);
    }
  }
  const exactSnapshot = await exactRead;
  const exact = exactSnapshot?.exists ? mediaAssetSummary(exactSnapshot.id, exactSnapshot.data()) : null;
  if (
    usable(exact) &&
    matches(exact, query, searchTerms, categoryLabels) &&
    !ranked.some(({ id }) => id === exact.id)
  ) {
    ranked.push({ id: exact.id, summary: exact, score: 0, position: null });
  }
  keepLeadingSummaries(ranked, order, pageSize);
  return ranked;
}

async function readyDiscoveryState(firestore) {
  const state = (await firestore.doc(MEDIA_DISCOVERY_STATE).get()).data();
  if (state?.schema !== MEDIA_DISCOVERY_SCHEMA || state?.state !== "ready") {
    throw new MediaDiscoveryError(503, "Media search index is not ready. Try again after migration.");
  }
  return state;
}

// What a keyword search needs to read and score the records of `query.kinds` this user may use.
function searchContext(user, query, categoryLabels, summaryFields, pageSize) {
  const audioReadAdmitted = isAudioReadAdmitted(user);
  const requestedKinds = query.kinds.length ? query.kinds : DEFAULT_MEDIA_KINDS;
  return {
    query,
    categoryLabels,
    summaryFields,
    pageSize,
    owners: authorizedOwners(user.principal, query.kinds.length === 1 ? query.kinds[0] : undefined, audioReadAdmitted),
    indexedKinds: requestedKinds.length <= 2 ? requestedKinds : undefined,
    searchTerms: mediaSearchTerms(query.q),
    usable: (summary) => summary && mayUseMedia(user.principal, summary.category, summary.kind, audioReadAdmitted),
  };
}

/**
 * Every library record that matches a keyword search, as `{ id, score, summary }` in the order
 * the media library lists them. An exact asset id always comes first, so its score is infinite.
 * Only the first `limit` keep their summary.
 */
async function rankedLibrary(firestore, user, query, categoryLabels, summaryFields, limit) {
  await readyDiscoveryState(firestore);
  const ranked = await rankedMatches(firestore, searchContext(user, query, categoryLabels, summaryFields, limit));
  return ranked.map((match) => (match.id === query.q ? { ...match, score: Infinity } : match));
}

const LIBRARY_CHANGED = "The media library changed. Return to the first page.";

async function continuationPage(
  firestore,
  { cursor, pageSize, summaryFields, query, searchTerms, categoryLabels, usable },
) {
  const { offset, ids } = cursor.after ?? {};
  if (!Number.isSafeInteger(offset) || offset < 0 || !Array.isArray(ids) || !ids.every(isMediaAssetId)) {
    throw new MediaDiscoveryError(409, LIBRARY_CHANGED);
  }
  const pageIds = ids.slice(offset, offset + pageSize);
  const documents = pageIds.length
    ? await firestore.getAll(...pageIds.map((id) => firestore.collection("media_assets").doc(id)), {
        fieldMask: summaryFields,
      })
    : [];
  const records = documents
    .map((document) => (document.exists ? mediaAssetSummary(document.id, document.data()) : null))
    .filter((summary) => usable(summary) && matches(summary, query, searchTerms, categoryLabels));
  const kept = records.map(({ id }) => id);
  return {
    ids: [...ids.slice(0, offset), ...kept, ...ids.slice(offset + pageIds.length)],
    end: offset + kept.length,
    records,
  };
}

async function readRankedMedia(firestore, context) {
  const { cursor, query, binding, pageSize, stateRef, revision, countRevision, includeContinuation } = context;
  const { searchTerms, categoryLabels } = context;
  let page;
  if (cursor) {
    page = await continuationPage(firestore, context);
  } else {
    const ranked = await rankedMatches(firestore, context);
    page = {
      ids: ranked.map(({ id }) => id),
      end: pageSize,
      records: ranked.slice(0, pageSize).map(({ summary }) => summary),
    };
  }
  const freshState = (await stateRef.get()).data();
  if (freshState?.state !== "ready" || freshState.revision !== revision) {
    throw new MediaDiscoveryError(409, LIBRARY_CHANGED);
  }
  const nextCursor =
    page.ids.length > page.end && includeContinuation
      ? await writeCursor(firestore, binding, { offset: page.end, ids: page.ids }, page.ids.length, countRevision)
      : null;
  return {
    records: page.records.map((summary) => withSearchMatch(summary, searchTerms, categoryLabels)),
    paging: "cursor",
    nextCursor,
    // Every ranked id is known on the first page, so each page reports the final total until a
    // media write can have changed it.
    total: countRevision === (revision ?? 0) ? page.ids.length : null,
    allCount: null,
    page: query.page,
    pageCount: null,
    categoryCounts: null,
    kindCounts: null,
  };
}

async function readIndexedMedia(
  firestore,
  user,
  query,
  categoryLabels,
  summaryFields,
  { includeContinuation = true, onActiveCount = null } = {},
) {
  if (user.approvedActive !== true) throw new MediaDiscoveryError(403, "You do not have permission to list media.");
  const stateRef = firestore.doc(MEDIA_DISCOVERY_STATE);
  const state = await readyDiscoveryState(firestore);
  onActiveCount?.(storedActiveMediaCount(state));
  const pageSize = Math.min(query.pageSize ?? DEFAULT_DISCOVERY_PAGE_SIZE, MAX_DISCOVERY_PAGE_SIZE);
  const context = searchContext(user, query, categoryLabels, summaryFields, pageSize);
  const { owners, indexedKinds, usable } = context;
  const binding = discoveryDigest({
    uid: user.uid,
    principal: user.principal,
    owners,
    labels: categoryLabels,
    schema: MEDIA_DISCOVERY_SCHEMA,
    query: { ...query, page: 1, cursor: undefined },
  });
  const cursor = query.cursor ? await readCursor(firestore, query.cursor, binding) : null;
  // The library revision the stored count belongs to. Later cursors keep it, so once a media
  // write makes the count uncertain, every later page reports it as unknown.
  const countRevision = cursor ? (cursor.revision ?? 0) : (state.revision ?? 0);
  const records = [];
  let matched = cursor?.matched ?? 0;
  let after = cursor?.after ?? null;
  if (query.q) {
    return readRankedMedia(firestore, {
      ...context,
      cursor,
      binding,
      stateRef,
      revision: state.revision,
      countRevision,
      includeContinuation,
    });
  }
  const branches = owners === null ? 1 : Math.ceil(owners.length / ownerChunkSize(indexedKinds));
  // Plain browse already constrains kind and authorized primary owners in Firestore.
  // Descriptive filters and merging owner branches need a larger bounded slice.
  const candidateBudget =
    query.categories.length || query.metadataUpdateRequested || hasMetadataBounds(query) || branches > 1
      ? Math.max(MAX_DISCOVERY_CANDIDATES, pageSize * DISCOVERY_CANDIDATES_PER_ROW)
      : pageSize;
  const branchLimit = Math.max(1, Math.floor(candidateBudget / Math.max(branches, 1)));
  const snapshots = await Promise.all(
    discoveryQueries(firestore, {
      owners,
      kinds: indexedKinds,
      terms: null,
      sort: query.sort,
      direction: query.direction,
      after,
      limit: branchLimit + Number(includeContinuation),
      fields: summaryFields,
    }).map((candidateQuery) => candidateQuery.get()),
  );
  const offsets = snapshots.map(() => 0);
  let hasMore = false;
  while (records.length < pageSize) {
    // A branch that consumed its bounded batch can have an unseen next row before the
    // other heads. Continue from the last consumed global key instead of skipping it.
    if (snapshots.some((snapshot, i) => offsets[i] >= branchLimit && snapshot.size > branchLimit)) {
      hasMore = true;
      break;
    }
    let selected = -1;
    for (let i = 0; i < snapshots.length; i++) {
      if (offsets[i] >= snapshots[i].size) continue;
      if (
        selected < 0 ||
        comparePositions(
          position(snapshots[i].docs[offsets[i]], query.sort),
          position(snapshots[selected].docs[offsets[selected]], query.sort),
          query.direction,
        ) < 0
      )
        selected = i;
    }
    if (selected < 0) break;
    const document = snapshots[selected].docs[offsets[selected]++];
    const data = document.data();
    after = position(document, query.sort);
    const summary = mediaAssetSummary(document.id, data);
    if (!summary || !isCurrentMediaDiscovery(document.id, data)) {
      throw new MediaDiscoveryError(503, "Media search index needs repair.");
    }
    if (!usable(summary)) continue;
    if (!matchesFilters(summary, query)) continue;
    records.push(summary);
    matched++;
  }
  hasMore ||= snapshots.some((snapshot, i) => offsets[i] < snapshot.size);
  const freshState = (await stateRef.get()).data();
  if (freshState?.state !== "ready" || freshState.revision !== state.revision) {
    throw new MediaDiscoveryError(409, "The media library changed. Return to the first page.");
  }
  const nextCursor =
    hasMore && includeContinuation ? await writeCursor(firestore, binding, after, matched, countRevision) : null;
  return emptyLibrary(query, records, nextCursor, countRevision === (state.revision ?? 0) ? matched : null);
}

// Production readiness must exercise both scoped and global shapes for every supported sort.
// The emulator cannot prove composite indexes are built.
async function probeDiscoveryIndexes(firestore) {
  const queries = [];
  for (const owners of [null, ["general", "news", "programs", "education"]]) {
    for (const sort of Object.keys(SORT_KEYS)) {
      for (const direction of ["asc", "desc"]) {
        for (const terms of [null, [discoveryTerm("xyz")]]) {
          for (const kinds of [undefined, ["audio"], DEFAULT_MEDIA_KINDS]) {
            queries.push(
              discoveryQueries(firestore, { owners, kinds, sort, direction, terms, limit: 1, fields: ["name"] })[0],
            );
          }
        }
      }
    }
  }
  // Bound readiness work while avoiding one network round trip per shape.
  for (let offset = 0; offset < queries.length; offset += 8) {
    await Promise.all(queries.slice(offset, offset + 8).map((query) => query.get()));
  }
  return queries.length;
}

module.exports = {
  MediaDiscoveryError,
  MAX_DISCOVERY_CANDIDATES,
  MAX_DISCOVERY_PAGE_SIZE,
  CURSOR_COLLECTION,
  CURSOR_LIFETIME_MS,
  SORT_KEYS,
  authorizedOwners,
  searchCandidateTerms,
  discoveryQueries,
  comparePositions,
  rankedLibrary,
  readIndexedMedia,
  probeDiscoveryIndexes,
};

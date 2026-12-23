"use strict";

// One keyword search across every media source the person may use: images and documents, audio,
// and the video sources. All of them share one matcher (lib/media-search-rank.js), so their
// scores compare. The best score comes first; equal scores keep the source order of the response
// and, inside a source, that source's own order. Each source is read and can fail on its own:
// the response lists each source with the fields it searched and whether it answered. The first
// page also has each source's number of matches, the same number that source's own tab lists.

const { FieldPath } = require("firebase-admin/firestore");
const logger = require("firebase-functions/logger");
const { AuthError, ForbiddenError, requirePrincipal } = require("./lib/auth");
const { cmsOnRequest } = require("./lib/cms-edge");
const { db } = require("./lib/firebase");
const { SUMMARY_FIELDS, readMediaAssetSummariesByIds, readMediaCategoryLabels } = require("./list-media");
const { JsonRequestError, validateBoundedJsonRequest } = require("./lib/http-json");
const { MediaDiscoveryError, discoveryDigest } = require("./lib/media-discovery-cursor");
const { isAudioReadAdmitted, mayUseMedia } = require("./lib/media-access");
const { rankedLibrary } = require("./lib/media-discovery-query");
const { MAX_MEDIA_SEARCH_LENGTH, parseMediaListRequest } = require("./lib/media-library");
const { runtimeRegistry } = require("./lib/media-source-runtime");
const { MediaSourceAccessError, authorizeMediaSource, hasActiveArchiveCategory } = require("./lib/media-sources");
const { SourceMediaValidationError, normalizeSearchPrefix } = require("./lib/source-media-contract");
const { compareRanked, rankedPage, rankedSourceAssets, videosById } = require("./lib/source-media-search");
const { safeStorageDiagnostic } = require("./lib/source-original-state");

const MAX_PAGE_SIZE = 30;
const MEDIA_KINDS = ["image", "document", "audio", "video"];
const VIDEO_FIELDS = ["name", "tags", "description", "shootLocation"];
// The parts of a library record that `mediaSearchText` reads.
const LIBRARY_FIELDS = [
  "name",
  "tags",
  "altText",
  "description",
  "originalName",
  "credit",
  "license",
  "categories",
  "id",
];
const LIBRARY_SOURCES = [
  {
    id: "media-library",
    label: "Images and documents",
    kinds: ["image", "document"],
    fields: [...LIBRARY_FIELDS, "shootLocation"],
  },
  { id: "audio-library", label: "Audio", kinds: ["audio"], fields: [...LIBRARY_FIELDS, "voiceover"] },
];
const ACCESS_DENIED = "You do not have permission to search media.";

function parseSearchRequest(body) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !["q", "kinds", "limit", "cursor"].includes(key))
  ) {
    throw new MediaDiscoveryError(400, "Search requests accept only q, kinds, limit and cursor.");
  }
  const typed = typeof body.q === "string" ? body.q.trim() : "";
  // Normalizing can lengthen the text, so the limit applies to the text as typed.
  const q = normalizeSearchPrefix(typed, Infinity);
  const { kinds, limit = MAX_PAGE_SIZE, cursor } = body;
  if (!q) throw new MediaDiscoveryError(400, "Enter text to search for media.");
  if (typed.length > MAX_MEDIA_SEARCH_LENGTH) {
    throw new MediaDiscoveryError(400, `Search text must be ${MAX_MEDIA_SEARCH_LENGTH} characters or fewer.`);
  }
  if (!Array.isArray(kinds) || !kinds.length || kinds.some((kind) => !MEDIA_KINDS.includes(kind))) {
    throw new MediaDiscoveryError(400, `Kinds must list one or more of ${MEDIA_KINDS.join(", ")}.`);
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new MediaDiscoveryError(400, `Limit must be a whole number from 1 through ${MAX_PAGE_SIZE}.`);
  }
  // Video text is stored normalized and library text as typed, so each is searched in its own form.
  return { q, typed, kinds: MEDIA_KINDS.filter((kind) => kinds.includes(kind)), limit, cursor };
}

async function authorizedVideoSources(firestore, actor, registry) {
  let archiveCategoryActive;
  const options = {
    firestore,
    actor,
    operation: "browse",
    isApprovedActiveAccountFn: async () => actor.approvedActive,
    archiveCategoryActiveFn: () => (archiveCategoryActive ??= hasActiveArchiveCategory(firestore)),
  };
  const sources = [];
  // Keep the authorization roster stable across registry iteration orders.
  for (const id of [...registry.keys()].sort()) {
    const source = registry.get(id);
    try {
      await authorizeMediaSource({ ...options, source });
      sources.push(source);
    } catch (error) {
      if (!(error instanceof MediaSourceAccessError) || error.status !== 403) throw error;
    }
  }
  return sources;
}

/** The library sources that hold a requested kind this person may use, each with those kinds. */
function authorizedLibrarySources(actor, kinds) {
  const audioReadAdmitted = isAudioReadAdmitted(actor);
  return LIBRARY_SOURCES.map((source) => ({
    ...source,
    kinds: source.kinds.filter(
      (kind) => kinds.includes(kind) && mayUseMedia(actor.principal, null, kind, audioReadAdmitted),
    ),
  })).filter((source) => source.kinds.length);
}

async function authorizedSources(firestore, actor, kinds, registryFn) {
  if (actor.approvedActive !== true) throw new MediaDiscoveryError(403, ACCESS_DENIED);
  const library = authorizedLibrarySources(actor, kinds);
  const videos = kinds.includes("video") ? await authorizedVideoSources(firestore, actor, registryFn()) : [];
  if (!library.length && !videos.length) throw new MediaDiscoveryError(403, ACCESS_DENIED);
  return { library, videos };
}

// A continuation holds one list of ids for every source, so each id names its collection.
const LIBRARY_KEY = "library/";
const VIDEO_KEY = "video/";

function idsUnder(prefix, keys) {
  return keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
}

function videoRecord({ id, sourceId, kind, name }) {
  return { id, sourceId, kind, name, thumbnail: null };
}

function libraryRecord(sources, asset) {
  const source = sources.find(({ kinds }) => kinds.includes(asset.kind));
  if (!source) return null;
  const thumbnail = asset.kind === "image" ? (asset.thumbnails?.[0]?.url ?? asset.url) : null;
  return { id: asset.id, sourceId: source.id, kind: asset.kind, name: asset.name, thumbnail };
}

// Ranking happens on the first page only; later pages read their own records from the
// continuation (source-media-search.js).
async function searchSources({ firestore, actor, library, videos, request, documentIdField, log }) {
  const { q, typed, limit } = request;
  let labels;
  const searches = [
    ...library.map((source) => ({
      source,
      fields: source.fields,
      run: async () => {
        labels ??= readMediaCategoryLabels(firestore);
        const query = parseMediaListRequest({ paging: "cursor", q: typed, kinds: source.kinds });
        const ranked = await rankedLibrary(firestore, actor, query, await labels, SUMMARY_FIELDS, limit);
        return ranked.map(({ id, score, summary }) => ({
          id: LIBRARY_KEY + id,
          score,
          record: summary && libraryRecord(library, summary),
        }));
      },
    })),
    ...videos.map((source) => ({
      source,
      fields: VIDEO_FIELDS,
      run: () => rankedSourceAssets(firestore, source, { q }, documentIdField),
    })),
  ];
  let coverage = searches.map(({ source: { id, label }, fields }) => ({
    id,
    label,
    fields,
    status: "searched",
    total: null,
  }));
  let complete = true;
  const rank = async () => {
    const results = await Promise.allSettled(searches.map(({ run }) => run()));
    coverage = results.map((result, index) => {
      if (result.status === "fulfilled") return { ...coverage[index], total: result.value.length };
      log.warn("Media search source unavailable", {
        sourceId: coverage[index].id,
        ...safeStorageDiagnostic(result.reason),
      });
      complete = false;
      return { ...coverage[index], status: "unavailable", error: "Could not search this source. Retry this page." };
    });
    const found = results.map((result) => (result.status === "fulfilled" ? result.value : []));
    const videoMatches = found
      .slice(library.length)
      .flat()
      .sort(compareRanked)
      .map(({ asset, score }) => ({ id: VIDEO_KEY + asset.id, score, record: videoRecord(asset) }));
    // Array sort is stable, so equal scores keep the order of the sources and of each source.
    return [...found.slice(0, library.length).flat(), ...videoMatches].sort((left, right) => right.score - left.score);
  };
  const read = async (keys) => {
    const libraryIds = idsUnder(LIBRARY_KEY, keys);
    const [assets, videoAssets] = await Promise.all([
      libraryIds.length ? readMediaAssetSummariesByIds(firestore, libraryIds) : { records: [], failedIds: [] },
      videosById(firestore, videos, idsUnder(VIDEO_KEY, keys)),
    ]);
    if (assets.failedIds.length) throw new MediaDiscoveryError(503, "Could not read this page. Retry this page.");
    return new Map([
      ...assets.records.flatMap((asset) => {
        const record = libraryRecord(library, asset);
        return record ? [[LIBRARY_KEY + asset.id, record]] : [];
      }),
      ...[...videoAssets.values()].map((asset) => [VIDEO_KEY + asset.id, videoRecord(asset)]),
    ]);
  };
  const { records, nextCursor } = await rankedPage(firestore, {
    token: request.cursor,
    // A continuation returns the person to the first page when their access or the search changes.
    binding: discoveryDigest({
      scope: "media-search",
      uid: actor.uid,
      q: typed,
      sources: [...library.map(({ id, kinds }) => [id, kinds]), ...videos.map((source) => [source.id, source.prefix])],
    }),
    limit,
    rank,
    read,
    // A failed source could hold results above this page, so the caller retries the first page.
    canContinue: () => complete,
  });
  return { success: true, records, sources: coverage, nextCursor };
}

function createCmsSearchMediaHandler({
  firestore = db,
  requirePrincipalFn = requirePrincipal,
  registryFn = runtimeRegistry,
  documentIdField = FieldPath.documentId(),
  log = logger,
} = {}) {
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }
    try {
      validateBoundedJsonRequest(req, 2 * 1024);
      const request = parseSearchRequest(req.body);
      const actor = await requirePrincipalFn(req, { includeAccountStatus: true });
      const { library, videos } = await authorizedSources(firestore, actor, request.kinds, registryFn);
      const result = await searchSources({ firestore, actor, library, videos, request, documentIdField, log });
      res.status(200).json(result);
    } catch (error) {
      if (
        error instanceof MediaDiscoveryError ||
        error instanceof JsonRequestError ||
        error instanceof SourceMediaValidationError ||
        error instanceof AuthError ||
        error instanceof ForbiddenError
      ) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      log.error("Media search failed", safeStorageDiagnostic(error));
      res.status(500).json({ error: "Could not search media. Retry this page." });
    }
  };
}

const cmsSearchMedia = cmsOnRequest(
  { cors: true, maxInstances: 10, timeoutSeconds: 30, cpu: 1, concurrency: 80 },
  createCmsSearchMediaHandler(),
);

module.exports = { cmsSearchMedia, createCmsSearchMediaHandler };

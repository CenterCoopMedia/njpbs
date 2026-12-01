"use strict";

const { FieldPath } = require("firebase-admin/firestore");
const logger = require("firebase-functions/logger");
const { AuthError, ForbiddenError, requirePrincipal } = require("./lib/auth");
const { cmsOnRequest } = require("./lib/cms-edge");
const { db } = require("./lib/firebase");
const { JsonRequestError, validateBoundedJsonRequest } = require("./lib/http-json");
const { MediaDiscoveryError, discoveryDigest, readCursor, writeCursor } = require("./lib/media-discovery-cursor");
const { runtimeRegistry } = require("./lib/media-source-runtime");
const { MediaSourceAccessError, authorizeMediaSource, hasActiveArchiveCategory } = require("./lib/media-sources");
const { SourceMediaValidationError, normalizeSearchPrefix } = require("./lib/source-media-contract");
const { rankedSourceAssets } = require("./lib/source-media-search");
const { safeStorageDiagnostic } = require("./lib/source-original-state");

const MAX_PAGE_SIZE = 30;
const SEARCH_FIELDS = ["name", "tags", "description"];
const ACCESS_DENIED = "You do not have permission to search media.";

function parseSearchRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(key => !["q", "limit", "cursor"].includes(key))) {
    throw new MediaDiscoveryError(400, "Search requests accept only q, limit and cursor.");
  }
  const q = normalizeSearchPrefix(body.q);
  const { limit = MAX_PAGE_SIZE, cursor } = body;
  if (!q) throw new MediaDiscoveryError(400, "Enter text to search for media.");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new MediaDiscoveryError(400, `Limit must be a whole number from 1 through ${MAX_PAGE_SIZE}.`);
  }
  return { q, limit, cursor };
}

async function authorizedSources(firestore, actor, registry) {
  if (actor.approvedActive !== true) throw new MediaDiscoveryError(403, ACCESS_DENIED);
  let archiveCategoryActive;
  const options = {
    firestore, actor, operation: "browse",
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
  if (sources.length === 0) throw new MediaDiscoveryError(403, ACCESS_DENIED);
  return sources;
}

// Search ranks every matching video of every authorized source in one read per source, so a
// page is complete and a cursor only keeps the position of the next result. Across sources,
// equal scores fall back to newest update, then document id.
function compareRanked(left, right) {
  return right.score - left.score ||
    Buffer.compare(Buffer.from(right.asset.updatedAtSort), Buffer.from(left.asset.updatedAtSort)) ||
    Buffer.compare(Buffer.from(left.asset.id), Buffer.from(right.asset.id));
}

async function searchVideoSources({ firestore, actor, sources, request, documentIdField, log }) {
  const { q, limit } = request;
  const binding = discoveryDigest({
    scope: "registered-video-search-ranked", uid: actor.uid, q,
    sources: sources.map(source => [source.id, source.prefix]),
  });
  const continuation = request.cursor === undefined ? null : await readCursor(firestore, request.cursor, binding);
  const offset = continuation?.after?.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new MediaDiscoveryError(409, "Return to the first page of results.");
  const searches = await Promise.allSettled(sources.map(source =>
    rankedSourceAssets(firestore, source, { q }, documentIdField)));
  const ranked = [];
  const coverage = searches.map((search, index) => {
    const { id, label } = sources[index];
    if (search.status === "fulfilled") {
      ranked.push(...search.value);
      return { id, label, fields: SEARCH_FIELDS, status: "searched" };
    }
    log.warn("Media search source unavailable", { sourceId: id, ...safeStorageDiagnostic(search.reason) });
    return { id, label, fields: SEARCH_FIELDS, status: "unavailable", error: "Could not search this source. Retry this page." };
  });
  ranked.sort(compareRanked);
  const end = offset + limit;
  const records = ranked.slice(offset, end)
    .map(({ asset }) => ({ id: asset.id, sourceId: asset.sourceId, kind: asset.kind, name: asset.name }));
  // A failed source could hold results above this page, so pause here and let the caller retry.
  const complete = searches.every(search => search.status === "fulfilled");
  const nextCursor = complete && ranked.length > end ? await writeCursor(firestore, binding, { offset: end }) : null;
  return { success: true, records, sources: coverage, nextCursor };
}

function createCmsSearchMediaHandler({
  firestore = db, requirePrincipalFn = requirePrincipal, registryFn = runtimeRegistry,
  documentIdField = FieldPath.documentId(), log = logger,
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
      const sources = await authorizedSources(firestore, actor, registryFn());
      const result = await searchVideoSources({ firestore, actor, sources, request, documentIdField, log });
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof MediaDiscoveryError || error instanceof JsonRequestError ||
          error instanceof SourceMediaValidationError || error instanceof AuthError || error instanceof ForbiddenError) {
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

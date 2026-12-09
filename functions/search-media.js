"use strict";

const { FieldPath } = require("firebase-admin/firestore");
const logger = require("firebase-functions/logger");
const { AuthError, ForbiddenError, requirePrincipal } = require("./lib/auth");
const { cmsOnRequest } = require("./lib/cms-edge");
const { db } = require("./lib/firebase");
const { JsonRequestError, validateBoundedJsonRequest } = require("./lib/http-json");
const { MediaDiscoveryError, discoveryDigest } = require("./lib/media-discovery-cursor");
const { runtimeRegistry } = require("./lib/media-source-runtime");
const { MediaSourceAccessError, authorizeMediaSource, hasActiveArchiveCategory } = require("./lib/media-sources");
const { SourceMediaValidationError, normalizeSearchPrefix } = require("./lib/source-media-contract");
const { compareRanked, rankedSourceAssets, rankedVideoPage } = require("./lib/source-media-search");
const { safeStorageDiagnostic } = require("./lib/source-original-state");

const MAX_PAGE_SIZE = 30;
const SEARCH_FIELDS = ["name", "tags", "description"];
const ACCESS_DENIED = "You do not have permission to search media.";

function parseSearchRequest(body) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !["q", "limit", "cursor"].includes(key))
  ) {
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
  if (sources.length === 0) throw new MediaDiscoveryError(403, ACCESS_DENIED);
  return sources;
}

// Search ranks every matching video of every authorized source, then pages through the ranked
// list (source-media-search.js). Ranking happens on the first page only; later pages read
// their own records from the continuation.
async function searchVideoSources({ firestore, actor, sources, request, documentIdField, log }) {
  const { q, limit } = request;
  const binding = discoveryDigest({
    scope: "registered-video-search-ranked",
    uid: actor.uid,
    q,
    sources: sources.map((source) => [source.id, source.prefix]),
  });
  let coverage = sources.map(({ id, label }) => ({ id, label, fields: SEARCH_FIELDS, status: "searched" }));
  let complete = true;
  const rank = async () => {
    const searches = await Promise.allSettled(
      sources.map((source) => rankedSourceAssets(firestore, source, { q }, documentIdField)),
    );
    coverage = searches.map((search, index) => {
      if (search.status === "fulfilled") return coverage[index];
      log.warn("Media search source unavailable", {
        sourceId: sources[index].id,
        ...safeStorageDiagnostic(search.reason),
      });
      complete = false;
      return { ...coverage[index], status: "unavailable", error: "Could not search this source. Retry this page." };
    });
    return searches.flatMap((search) => (search.status === "fulfilled" ? search.value : [])).sort(compareRanked);
  };
  // A failed source could hold results above this page, so the caller retries the first page.
  const { assets, nextCursor } = await rankedVideoPage(firestore, {
    token: request.cursor,
    binding,
    limit,
    sources,
    rank,
    canContinue: () => complete,
  });
  const records = assets.map((asset) => ({
    id: asset.id,
    sourceId: asset.sourceId,
    kind: asset.kind,
    name: asset.name,
  }));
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
      const sources = await authorizedSources(firestore, actor, registryFn());
      const result = await searchVideoSources({ firestore, actor, sources, request, documentIdField, log });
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

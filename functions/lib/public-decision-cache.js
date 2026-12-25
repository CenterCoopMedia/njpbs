"use strict";

const { createHash } = require("node:crypto");
const { gzipSync, gunzipSync } = require("node:zlib");
const { PUBLIC_CONTEXT_PATH } = require("./public-context-revision");
const { ADMISSION_PATH } = require("./no-build-post-admission");
const { PAGE_CAPABILITY_PATH } = require("./no-build-page-ownership");
const { CAPABILITY_PATH: POST_CAPABILITY_PATH } = require("./no-build-post-ownership");
const { HOME_PAGE_OWNER_PATH } = require("./no-build-home-ownership");

// Every admitted public dependency advances the public context document in its
// owning transaction. The other documents are operator and release controls
// that can change without it: deployment pointer, runtime admission (the pause),
// both serving capabilities, and the Home owner's provider refresh state.
// A change to any of them makes the next request rebuild its decision.
const VALIDATOR_PATHS = Object.freeze([
  PUBLIC_CONTEXT_PATH,
  "system/publicDeployment",
  ADMISSION_PATH,
  PAGE_CAPABILITY_PATH,
  POST_CAPABILITY_PATH,
  HOME_PAGE_OWNER_PATH,
]);
// Bounds dependencies outside these documents, such as the clock.
const DEFAULT_TTL_MS = 60_000;
const POST_CATALOG_TTL_MS = 5 * DEFAULT_TTL_MS;
const DEFAULT_MAX_ENTRIES = 256;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;

function documentVersion(snapshot) {
  if (!snapshot?.exists) return "missing";
  const time = snapshot.updateTime;
  if (!time) throw new Error("Public decision validator has no update time");
  return `${time.seconds}.${time.nanoseconds}`;
}

/** One small batch read per request. A version switch is not cacheable, except
 * for a Post or Page decision: it depends on these documents and the candidate
 * record, so switchKey names both. Without it every catalog read in a switch
 * reads each Post owner again, and the Worker's 3 s limit ends that read. */
async function readPublicDecisionValidator(firestore) {
  const snapshots = await firestore.getAll(...VALIDATOR_PATHS.map((path) => firestore.doc(path)));
  const pointer = snapshots[1]?.data();
  const key = snapshots.map(documentVersion).join("|");
  if (pointer?.state === "idle") {
    // The operator and release controls, and the counts of withdrawals and of settings publications
    // (the alert banner is a setting). An edit of other content changes none of them.
    const { withdrawalRevision = 0, settingsRevision = 0 } = snapshots[0].data() ?? {};
    const controls = [...snapshots.slice(1, 5).map(documentVersion), withdrawalRevision, settingsRevision].join("|");
    return { key, cacheable: true, controls };
  }
  if (!["deploying", "reconciling"].includes(pointer?.state) || typeof pointer.candidateBuildBatchId !== "string")
    return { key, cacheable: false };
  const candidate = await firestore
    .doc(`system/publicDeployment/buildBatches/${pointer.candidateBuildBatchId}/candidates/worker`)
    .get();
  return { key, cacheable: false, switchKey: `${key}|${documentVersion(candidate)}` };
}

/** The identity of every control document a stable decision was built under. */
const publicDecisionDigest = (validator) =>
  validator?.cacheable ? createHash("sha256").update(validator.key).digest("hex") : null;

/** The identity of a published Page while nothing public was withdrawn, no setting was published and
 * the Page itself was not published again. It outlives an edit elsewhere: a finished copy under it can serve one more time
 * while the Worker makes the next one (#1651).
 * @param {{cacheable?: boolean, controls?: string} | null} validator
 * @param {{pageId: string, operationId?: string}} page */
const publicRemovalDigest = (validator, { pageId, operationId }) =>
  validator?.cacheable && pageId && operationId
    ? createHash("sha256")
        .update(JSON.stringify([validator.controls, pageId, operationId]))
        .digest("hex")
    : null;

/** In-instance reply cache. An entry serves only while every validator
 * document is unchanged and its age is under the TTL. Stores gzip bytes. */
function createPublicDecisionCache({
  ttlMs = DEFAULT_TTL_MS,
  maxEntries = DEFAULT_MAX_ENTRIES,
  maxBytes = DEFAULT_MAX_BYTES,
  clock = Date.now,
} = {}) {
  const entries = new Map();
  let bytes = 0;
  const remove = (key) => {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    bytes -= entry.gzip.length;
  };
  return {
    get(requestKey, validatorKey) {
      const entry = entries.get(requestKey);
      if (!entry) return null;
      if (entry.validatorKey !== validatorKey || clock() >= entry.expiresAt) {
        remove(requestKey);
        return null;
      }
      // Map order is the eviction order; a hit becomes the newest entry.
      entries.delete(requestKey);
      entries.set(requestKey, entry);
      return entry;
    },
    set(
      requestKey,
      validatorKey,
      body,
      gzip = gzipSync(body),
      postCatalog = false,
      reuseUntil = undefined,
      removalDigest = null,
    ) {
      remove(requestKey);
      if (gzip.length > maxBytes) return;
      // A decision ends at the Page's next clock change, so a scheduled Post or banner shows on time.
      const expiresAt = Math.min(clock() + (postCatalog ? POST_CATALOG_TTL_MS : ttlMs), reuseUntil ?? Infinity);
      const entry = { validatorKey, gzip, expiresAt, reuseUntil, removalDigest, postCatalog };
      entries.set(requestKey, entry);
      bytes += gzip.length;
      while (entries.size > maxEntries || bytes > maxBytes) remove(entries.keys().next().value);
      return entries.get(requestKey);
    },
    get size() {
      return entries.size;
    },
  };
}

function acceptsGzip(req) {
  const header = req?.headers?.["accept-encoding"];
  if (typeof header !== "string") return false;
  return header.split(",").some((part) => {
    const [coding, ...params] = part
      .trim()
      .toLowerCase()
      .split(";")
      .map((value) => value.trim());
    if (coding !== "gzip") return false;
    const q = params.find((param) => param.startsWith("q="));
    return !q || Number(q.slice(2)) > 0;
  });
}

/** Sends a 200 JSON body. Gzip only when the caller asks for it. */
function sendJson(req, res, body, gzip) {
  res.set("Vary", "Accept-Encoding");
  res.set("Content-Type", "application/json; charset=utf-8");
  if (acceptsGzip(req)) {
    res.set("Content-Encoding", "gzip");
    return res.status(200).send(gzip ?? gzipSync(body));
  }
  return res.status(200).send(body ?? gunzipSync(gzip).toString("utf8"));
}

module.exports = {
  VALIDATOR_PATHS,
  DEFAULT_TTL_MS,
  POST_CATALOG_TTL_MS,
  readPublicDecisionValidator,
  publicDecisionDigest,
  publicRemovalDigest,
  createPublicDecisionCache,
  acceptsGzip,
  sendJson,
};

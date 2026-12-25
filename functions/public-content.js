"use strict";

const { gzipSync, gunzipSync } = require("node:zlib");
const { isDeepStrictEqual } = require("node:util");
const { contentLinkReadFits } = require("./lib/content-link");
const { postSlugForPath } = require("./lib/post-slug-contract");
const { readNoBuildPostDecision } = require("./lib/no-build-post-publication");
const { readNoBuildPageDecision } = require("./lib/no-build-page-serving");
const { readSelectedNoBuildPageProjection } = require("./lib/no-build-page-source");
const { createPostBackgroundOutputs } = require("./lib/post-background-outputs");
const { createPostBackgroundStorage } = require("./lib/post-background-storage");
const { createPostListMemory } = require("./lib/post-list-memory");
const {
  readPublicBackgroundContextInTransaction,
  publicContextDigest,
  publicContextDigestInRange,
} = require("./lib/public-context-revision");
const { deploymentPublicationTarget, publicationPostCacheTag } = require("./lib/publication-target");
const logger = require("firebase-functions/logger");
const { cmsOnRequest } = require("./lib/cms-edge");
const { app, db } = require("./lib/firebase");
const {
  PublicContentProjectionError,
  projectPublicPageDocument,
  publicAssetRequirementsForDocument,
} = require("./lib/public-content-projection");
const { assertPublishedAssetProjection } = require("./lib/published-media-safety");
const {
  assertMediaPublicationReady,
  PublicDeploymentFenceError,
  assertPublicDeploymentPointer,
} = require("./lib/public-deployment-pointer");
const {
  acceptsGzip,
  createPublicDecisionCache,
  publicDecisionDigest,
  publicRemovalDigest,
  readPublicDecisionValidator,
  sendJson,
} = require("./lib/public-decision-cache");
const { LARGE_FILE_BYTES, sendLargeFile } = require("./lib/large-file-reply");
const { pageReuseUntil, pageClockEnd, keepPageReuse } = require("./lib/public-page-reuse");
const { sharedDecisionName, readSharedDecision, writeSharedDecision } = require("./lib/public-shared-decision");
const { timePublicRead, timeStage, noteReadSource } = require("./lib/public-read-timing");

const SHARED_REBUILD_MS = 5_000;
const BACKGROUND_READ_ATTEMPTS = 3;

async function readPublicPageProjection({ firestore, pageId, now = new Date() }) {
  const selected = await readSelectedNoBuildPageProjection({ firestore, pageId, now });
  if (selected !== null) return selected;
  const pageSnapshot = await firestore.collection("cmsPages").doc(pageId).get();
  const document = pageSnapshot.exists ? pageSnapshot.data() : null;
  const { assetIds, documentAssetIds, imageAssetIds } = publicAssetRequirementsForDocument({ pageId, document, now });
  const assetRefs = assetIds.flatMap((assetId) => [
    firestore.collection("media_assets").doc(assetId),
    firestore.collection("media_assets_public").doc(assetId),
  ]);
  const assetSnapshots = assetRefs.length > 0 ? await firestore.getAll(...assetRefs) : [];
  const hasUploadedMedia = assetIds.some((_assetId, index) => assetSnapshots[index * 2]?.data()?.source === "upload");
  let uploadedMediaReady = false;
  if (hasUploadedMedia) {
    const deploymentSnapshot = await firestore.collection("system").doc("publicDeployment").get();
    let pointer = null;
    try {
      pointer = assertPublicDeploymentPointer(deploymentSnapshot?.data());
      assertMediaPublicationReady(pointer);
      uploadedMediaReady = true;
    } catch (error) {
      if (pointer !== null && !(error instanceof PublicDeploymentFenceError)) throw error;
      // The per-asset assertion below returns the same public-content refusal
      // used by the static-build preflight without exposing pointer details.
    }
  }
  const assets = new Map();
  for (const [index, assetId] of assetIds.entries()) {
    assets.set(
      assetId,
      assertPublishedAssetProjection({
        assetId,
        owner: `published page ${pageId}`,
        privateSnapshot: assetSnapshots[index * 2],
        publicSnapshot: assetSnapshots[index * 2 + 1],
        uploadedMediaReady,
        requiresPdf: documentAssetIds.includes(assetId),
        requiresImage: imageAssetIds.includes(assetId),
      }),
    );
  }
  return projectPublicPageDocument({ pageId, document, assets, now });
}

/** A request this reader cannot accept. It answers 400, not 503. */
function invalidRequest(message) {
  return Object.assign(new Error(message), { invalidRequest: true });
}

function createCmsGetPublicPageHandler(deps = {}) {
  const readProjectionFn = deps.readProjectionFn ?? readPublicPageProjection;
  const firestore = deps.firestore ?? db;
  const log = deps.log ?? logger;
  const now = deps.now ?? (() => new Date());

  const decisionCache = deps.decisionCache ?? null;
  const listMemory = createPostListMemory();
  const flights = new Map();
  const reply = (req, res, result) => {
    if (!acceptsGzip(req)) return res.status(200).json(result);
    return sendJson(req, res, JSON.stringify(result));
  };
  // Reads the validator before the decision, so a stored decision is never
  // older than the validator key it is stored under. Errors are not stored.
  const cachedDecision = async (req, res, requestKey, read, storable, { duringSwitch = false, shared = null } = {}) => {
    const validator = decisionCache ? await timeStage("validator", () => readPublicDecisionValidator(firestore)) : null;
    const send = (entry, body, gzip) => {
      const lease = entry && decisionCache.lease(entry);
      if (lease) res.set("x-njpbs-public-decision-valid-until", String(lease.validUntil));
      const digest = lease?.reuseUntil && publicDecisionDigest(validator);
      if (digest) {
        res.set("x-njpbs-public-decision-digest", digest);
        res.set("x-njpbs-public-decision-reuse-until", String(lease.reuseUntil));
        if (entry.removalDigest) res.set("x-njpbs-public-decision-removal-digest", entry.removalDigest);
      }
      return sendJson(req, res, body, entry?.gzip ?? gzip);
    };
    const validatorKey = validator?.cacheable ? validator.key : duringSwitch ? validator?.switchKey : undefined;
    if (validatorKey) {
      const hit = decisionCache.get(requestKey, validatorKey);
      if (hit) {
        noteReadSource("stored");
        return send(hit, null);
      }
    }
    // A release in progress has no shared reply: its key can change at any moment.
    const sharedName = validator?.cacheable ? shared : null;
    const rebuild = async () => {
      if (sharedName) {
        const stored = await timeStage("shared", () =>
          readSharedDecision({
            firestore,
            name: sharedName,
            requestKey,
            validatorKey,
            now: decisionCache.now(),
            log,
          }),
        );
        if (stored) {
          noteReadSource("shared");
          const { gzip, endsAt, hasReuse } = stored;
          const entry = decisionCache.set(requestKey, validatorKey, undefined, {
            gzip,
            endsAt,
            reuseUntil: hasReuse ? endsAt : undefined,
          });
          return { gzip, entry };
        }
      }
      noteReadSource("rebuilt");
      const result = await timeStage("read", read);
      if (!validatorKey || !storable(result)) return { result };
      const [body, gzip] = await timeStage("pack", () => {
        const json = JSON.stringify(result);
        return [json, gzipSync(json)];
      });
      const reuseUntil = pageReuseUntil(result);
      // The admitted Post catalog follows only the validator documents. Home also has a clock, which
      // names its next change. Without one (its newsletters failed) it keeps the TTL and is not shared.
      const endsAt = result.kind === "receipts" ? null : pageClockEnd(result);
      if (sharedName && endsAt !== undefined) {
        const hasReuse = reuseUntil !== undefined;
        await timeStage("share", () =>
          writeSharedDecision({
            firestore,
            name: sharedName,
            requestKey,
            validatorKey,
            gzip,
            endsAt,
            hasReuse,
            log,
          }),
        );
        return { body, gzip, entry: decisionCache.set(requestKey, validatorKey, body, { gzip, reuseUntil, endsAt }) };
      }
      // Home shows a new Post on the next request, so it always waits for its next version.
      const renewable = result.kind === "page" && result.receipt.pageId !== "home";
      const removalDigest = renewable ? publicRemovalDigest(validator, result.receipt) : null;
      return {
        body,
        gzip,
        entry: decisionCache.set(requestKey, validatorKey, body, { gzip, reuseUntil, removalDigest }),
      };
    };
    const answer = (built) =>
      built.gzip === undefined ? reply(req, res, built.result) : send(built.entry, built.body, built.gzip);
    if (!validatorKey) return answer(await rebuild());
    // Equal requests share one rebuild. A request joins only after its own
    // validator read gives the key that the rebuild started under, so a
    // publication or withdrawal before the request starts a new rebuild. A failed
    // rebuild fails its waiters too; together they would start the same load
    // again. Only a storable decision is shared: others can depend on the path.
    const flightKey = JSON.stringify([requestKey, validatorKey]);
    const open = flights.get(flightKey);
    if (open && Date.now() - open.startedAt < SHARED_REBUILD_MS) {
      noteReadSource("joined");
      const joined = await timeStage("joined", () => open.work);
      return answer(joined.gzip === undefined ? await rebuild() : joined);
    }
    const flight = { startedAt: Date.now(), work: rebuild() };
    flights.set(flightKey, flight);
    try {
      return answer(await flight.work);
    } finally {
      if (flights.get(flightKey) === flight) flights.delete(flightKey);
    }
  };

  // A Schedule or Live decision rebuild captures and qualifies current CODE and
  // packet authority. Reuse only the stable Page projection under that exact
  // capture and a fresh ordinary public validator.
  const readScheduledDecision = async ({ capture, read, path, rendererSha, method, target, pageStatus }) => {
    const schedules = require("./lib/no-build-page-schedule-reader");
    const identity = schedules.pageScheduleCaptureIdentity({ firestore, target, rendererSha, capture });
    const requestKey = JSON.stringify([
      pageStatus ? "scheduled-page-status" : "scheduled-page",
      path,
      rendererSha,
      method,
      identity,
    ]);
    const validator = await readPublicDecisionValidator(firestore);
    schedules.assertPageScheduleCapture({ firestore, target, rendererSha, capture });
    if (validator.cacheable) {
      const hit = decisionCache.get(requestKey, validator.key);
      if (hit) return keepPageReuse(JSON.parse(gunzipSync(hit.gzip).toString("utf8")), hit.reuseUntil);
    }
    const result = await read();
    if (
      validator.cacheable &&
      ["page", "context-page"].includes(result.kind) &&
      ["schedule", "live"].includes(result.receipt?.pageId ?? result.renderContext?.pageId)
    ) {
      const body = JSON.stringify(result);
      decisionCache.set(requestKey, validator.key, body, { reuseUntil: pageReuseUntil(result) });
    }
    return result;
  };

  const serve = async (req, res, attempt = 1) => {
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }
    const pageId = req.body?.pageId;
    try {
      if (req.body?.mode === "release-installed-consumers-v2") {
        require("./lib/public-release-pair").exact(req.body, ["mode", "nonce"]);
        return reply(
          req,
          res,
          require("./lib/public-release-installed-consumers").installedPublicReleaseConsumers({
            nonce: req.body.nonce,
          }),
        );
      }
      if (req.body?.mode === "release-selector-v2") {
        if (!(deps.releaseReadersEnabled ?? process.env.PUBLIC_RELEASE_READERS_ENABLED === "true"))
          throw new Error("Release readers are disabled");
        const environment = deps.target?.environment ?? process.env.CMS_DEPLOYMENT_ENVIRONMENT ?? "production";
        const result = await require("./lib/public-release-serving").readPublicReleaseSelector({
          firestore,
          environment,
        });
        return reply(req, res, result);
      }
      if (req.body?.mode === "dataset-download-v1") {
        if (Object.keys(req.body).length !== 2)
          throw Object.assign(new Error("Invalid dataset download request"), { invalidRequest: true });
        return reply(
          req,
          res,
          await require("./lib/dataset-download-reader").readDatasetDownload({ firestore, request: req.body.request }),
        );
      }
      if (req.body?.mode === "dataset-list-v1") {
        if (Object.keys(req.body).length !== 1)
          throw Object.assign(new Error("Invalid dataset list request"), { invalidRequest: true });
        return reply(req, res, await require("./lib/dataset-download-reader").readDatasetList({ firestore, log }));
      }
      if (req.body?.mode === "archive-story-v1") {
        const archive = require("./lib/spotlight-archive");
        const slug = postSlugForPath(req.body.path);
        if (!slug || !req.body.path.startsWith("/njspotlight/")) throw new Error("Invalid archive story request");
        return reply(req, res, {
          story: archive.spotlightArchiveEnabled() ? await archive.readArchiveStory(firestore, slug) : null,
        });
      }
      if (req.body?.mode === "archive-author-v1") {
        const enabled = require("./lib/spotlight-archive").spotlightArchiveEnabled();
        const { readArchiveAuthor } = require("./lib/spotlight-authors");
        return reply(req, res, { author: enabled ? await readArchiveAuthor(firestore, String(req.body.path)) : null });
      }
      if (req.body?.mode === "archive-author-paths-v1") {
        const enabled = require("./lib/spotlight-archive").spotlightArchiveEnabled();
        const { archiveAuthorPaths } = require("./lib/spotlight-authors");
        return reply(req, res, { paths: enabled ? await archiveAuthorPaths(firestore) : null });
      }
      if (req.body?.mode === "public-absence-v1") {
        const { path } = req.body;
        if (typeof path !== "string" || path.length > 512 || !/^\/(?:[^/%?#\\]+\/)+$/.test(path))
          throw new Error("Invalid public absence request");
        return reply(req, res, {
          absent: await require("./lib/public-absence").readPublicAbsence({ firestore, path }),
        });
      }
      if (req.body?.mode === "no-build-code-post-v1") {
        const { path, rendererSha, method = "GET" } = req.body;
        if (
          typeof path !== "string" ||
          path.length > 512 ||
          !postSlugForPath(path) ||
          !/^[a-f0-9]{40}$/.test(rendererSha ?? "") ||
          !["GET", "HEAD"].includes(method)
        )
          throw new Error("Invalid code Post request");
        const read = async () => {
          const result = await require("./lib/no-build-code-post-consumer").readCodePostConsumer({
            firestore,
            path,
            rendererSha,
            log,
            currentCodeRequest: deps.currentCodeRequest,
            target: require("./lib/no-build-page-target").pagePublicationTarget({ firestore, target: deps.target }),
          });
          if (!contentLinkReadFits(result, 8 * 1024 * 1024, "published"))
            throw new Error("Code Post context is too large");
          return result;
        };
        return await cachedDecision(
          req,
          res,
          JSON.stringify(["code-post", path, rendererSha, method]),
          read,
          (result) => result.kind !== "code-post-unavailable",
        );
      }
      // The Worker asks this before it serves a finished Page again. A release in progress has no
      // stable digest, so the answer is no and the Worker reads the full decision. With `removal`,
      // a no also says whether only an edit elsewhere ended the digest.
      if (req.body?.mode === "public-decision-current-v1") {
        const { digest, removal } = req.body;
        if (
          Object.keys(req.body).length !== (removal === undefined ? 2 : 3) ||
          !/^[a-f0-9]{64}$/.test(digest ?? "") ||
          (removal !== undefined &&
            (!/^[a-f0-9]{64}$/.test(removal?.digest ?? "") || !/^[A-Za-z0-9_-]{1,128}$/.test(removal?.pageId ?? "")))
        )
          throw invalidRequest("Invalid public decision digest request");
        const validator = await readPublicDecisionValidator(firestore);
        const current = publicDecisionDigest(validator) === digest;
        if (current || !removal) return reply(req, res, { kind: "decision-current", current });
        const { PAGE_OWNER_COLLECTION } = require("./lib/no-build-page-ownership");
        const owner = (await firestore.doc(`${PAGE_OWNER_COLLECTION}/${removal.pageId}`).get()).data();
        const { operationId } = owner ?? {};
        const renewable = publicRemovalDigest(validator, { pageId: removal.pageId, operationId }) === removal.digest;
        return reply(req, res, { kind: "decision-current", current, renewable });
      }
      if (req.body?.mode === "no-build-page-v1") {
        const { path, rendererSha, method = "GET", scheduleProof = false, pageStatus = false } = req.body;
        if (!["GET", "HEAD"].includes(method) || typeof pageStatus !== "boolean" || (pageStatus && method !== "HEAD"))
          throw new Error("Invalid public Page method");
        const target = require("./lib/no-build-page-target").pagePublicationTarget({ firestore, target: deps.target });
        const scheduleExport = require("./lib/no-build-page-schedule-reader").isPageScheduleExportPath(path);
        if (
          typeof scheduleProof !== "boolean" ||
          (scheduleProof && (target.environment !== "development" || !scheduleExport || method !== "GET")) ||
          (scheduleExport && !/^[a-f0-9]{40}$/.test(rendererSha ?? ""))
        ) {
          throw new Error("Invalid Schedule proof request");
        }
        const read = async () => {
          const result = await readNoBuildPageDecision({
            firestore,
            path,
            rendererSha: scheduleProof ? undefined : rendererSha,
            target,
            legacyStaffServing: true,
            pageStatus,
            currentCodeRequest: deps.currentCodeRequest,
            ...(decisionCache
              ? {
                  readScheduledDecision: ({ capture, read }) =>
                    readScheduledDecision({ capture, read, path, rendererSha, method, target, pageStatus }),
                }
              : {}),
          });
          const limit = result.kind === "schedule-export" ? 24 * 1024 * 1024 : 8 * 1024 * 1024;
          if (!contentLinkReadFits(result, limit, result.published ? "published" : "renderContext"))
            throw new Error("Published Page read too large");
          return result;
        };
        // Schedule exports qualify their capture before any projection cache hit
        // and never supply a lease for the Worker HTML cache.
        if (scheduleExport) return reply(req, res, await read());
        return await cachedDecision(
          req,
          res,
          JSON.stringify([pageStatus ? "page-status" : "page", path, rendererSha, method]),
          read,
          (result) => !["schedule-export", "schedule-unavailable"].includes(result.kind),
          { duringSwitch: true, shared: method === "GET" && !pageStatus ? sharedDecisionName(path) : null },
        );
      }
      if (req.body?.mode === "no-build-post-v1") {
        const {
          path,
          rendererSha,
          method = "GET",
          probe,
          withdrawalCatalog = false,
          withdrawnAddresses = false,
          meaningWithdrawalSources = false,
          retainedAggregate = false,
          held,
          liveRecords = false,
          withdrawnRecords = false,
          withdrawnLinks = false,
        } = req.body;
        if (
          typeof path !== "string" ||
          path.length > 512 ||
          !path.startsWith("/") ||
          /[%?#\\]/.test(path) ||
          new URL(path, "https://njpbs.org").pathname !== path ||
          !["GET", "HEAD"].includes(method) ||
          !/^[a-f0-9]{40}$/.test(rendererSha ?? "")
        )
          throw invalidRequest("Invalid public Post request");
        const {
          outputForPath,
          isBackgroundAssetPath,
          WITHDRAWN_ADDRESSES_HEADER,
          FILE_DIGEST_HEADER,
        } = require("./lib/post-background-outputs");
        // Only detail and receipt reads repeat expensive Post authority reads.
        // Background bytes keep their own post-serve authority check.
        if (
          !probe &&
          (postSlugForPath(path) || ["/_publication.json", "/_content-status.json"].includes(path)) &&
          !outputForPath(path) &&
          !isBackgroundAssetPath(path)
        ) {
          // Both receipt paths read the same catalog, and a stored catalog has the same bytes for both.
          const decisionPath = postSlugForPath(path) ? path : "/_publication.json";
          return await cachedDecision(
            req,
            res,
            JSON.stringify(["post", decisionPath, rendererSha, method]),
            async () => {
              const result = await (deps.readNoBuildPostFn ?? readNoBuildPostDecision)({
                firestore,
                path,
                rendererSha,
                probe,
                log,
              });
              if (result.kind === "background") throw new Error("Background output is outside the decision cache");
              delete result.backgroundBucket;
              if (!contentLinkReadFits(result, 2 * 1024 * 1024, "published"))
                throw new Error("Published read too large");
              return result;
            },
            (result) => ["pass", "post", "alias", "gone", "receipts"].includes(result.kind),
            { duringSwitch: true, shared: method === "GET" ? sharedDecisionName(decisionPath) : null },
          );
        }
        const result = await timeStage("authority", () =>
          (deps.readNoBuildPostFn ?? readNoBuildPostDecision)({ firestore, path, rendererSha, probe, log }),
        );
        if (result.kind === "background") {
          const identity = result.context ?? result.catalog ?? result.receipt;
          const owner = createPostBackgroundOutputs({
            firestore,
            enabled: true,
            accepting: false,
            postIds: [],
            contentApiEnabled: true,
            artifacts: deps.backgroundArtifacts ?? createPostBackgroundStorage(result.backgroundBucket, app),
            listMemory,
            readContextInTransaction: (transaction) => readPublicBackgroundContextInTransaction(transaction, firestore),
          });
          const recordAuthority = result.record?.visible
            ? {
                path,
                family: result.record.family,
                contextRevision: result.record.contextRevision,
                rendererSha: result.context.rendererSha,
              }
            : undefined;
          /** @type {Buffer | null} */
          let taken = null;
          // A Worker that keeps large files sends `held`: the digest of its copy, or "" without one (#2098).
          const keeps = typeof held === "string" && !result.record;
          /** @type {{digest: string, held: boolean} | null} */
          let file = null;
          const response =
            result.record?.visible === false
              ? new Response(null, {
                  status: 410,
                  headers: {
                    "cache-control": "no-store",
                    "x-njpbs-background-renderer-sha": result.context.rendererSha,
                    "x-njpbs-background-context-sha256": result.context.contextDigest,
                  },
                })
              : await timeStage("output", () =>
                  owner.serve(new Request(`https://njpbs.org${path}`, { method }), {
                    withdrawalCatalog: withdrawalCatalog === true,
                    withdrawnAddresses: withdrawnAddresses === true,
                    meaningWithdrawalSources: meaningWithdrawalSources === true,
                    retainedAggregate: retainedAggregate === true,
                    withdrawalReader: {
                      ...(withdrawnRecords === true ? { recordReaderSha: rendererSha } : {}),
                      removesLinks: withdrawnLinks === true,
                    },
                    recordAuthority,
                    ...(keeps ? { held } : {}),
                    takeBytes: (value, { digest, size }) => {
                      taken = value ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : Buffer.alloc(0);
                      if (keeps && (!value || size >= LARGE_FILE_BYTES)) file = { digest, held: !value };
                    },
                  }),
                );
          // An owned namespace never falls back to Assets when the fence is missing.
          if (!response) throw new Error("Background ownership is unavailable");
          let live = null;
          let liveUntil = null;
          if (result.record?.visible) {
            // A fenced owner (release rebuild, expired withdrawal) answers 503. That is not an
            // ordering fault; report it as itself (#1095: 23 owner 503s logged as "predates").
            // The prepared output has no page for a Program that is newer than it.
            if (response.status !== 200 && response.status !== 404)
              throw new Error(`Record output is unavailable (owner status ${response.status})`);
            const preparedRevision = Number(response.headers.get("x-njpbs-background-context-revision"));
            if (
              !Number.isSafeInteger(preparedRevision) ||
              preparedRevision < result.record.contextRevision ||
              publicContextDigest(preparedRevision) !== response.headers.get("x-njpbs-background-context-sha256")
            ) {
              // The accepted Program can be rendered from its own snapshot until the full build catches up (#1097).
              const detail = await require("./lib/no-build-record-live").readLiveProgram({
                firestore,
                owner,
                record: result.record,
                rendererSha,
                log,
              });
              if (!detail) throw new Error("Record output predates its accepted source");
              ({ published: live, expiresAt: liveUntil } = detail);
            }
          }
          // A list that predates the newest change of a Program or Post, or waits for a withdrawal, is rendered from the
          // accepted ones (#1097, #1022). A Worker that cannot render it gets the prepared reply.
          const listBehind = (contextRevision) =>
            Boolean(result.recordIndex) &&
            (response.status !== 200 ||
              !publicContextDigestInRange(response.headers.get("x-njpbs-background-context-sha256"), contextRevision, {
                floorRevision: result.recordIndex.contextRevision,
              }));
          if (liveRecords === true && listBehind(identity.contextRevision)) {
            const index = await timeStage("live", () =>
              result.recordIndex.family === "posts"
                ? require("./published-post-reader").readLivePostIndex({ firestore, rendererSha, log })
                : require("./lib/no-build-record-live").readLiveProgramIndex({ firestore, owner, rendererSha, log }),
            );
            if (index && contentLinkReadFits(index.published, 2 * 1024 * 1024))
              ({ published: live, expiresAt: liveUntil } = index);
          }
          const bytes = taken ?? Buffer.from(await response.arrayBuffer());
          if (bytes.length > 16 * 1024 * 1024) throw new Error("Background output is too large");
          // An aggregate catalog reply compares only its admission revision, so
          // the check reads that authority, not every Post again (#1140).
          const authorityOnly = !result.context && !postSlugForPath(path);
          const current = await timeStage("recheck", () =>
            (deps.readNoBuildPostFn ?? readNoBuildPostDecision)({
              firestore,
              path,
              rendererSha,
              probe,
              log,
              ...(authorityOnly ? { authorityOnly } : {}),
            }),
          );
          const currentIdentity = current.context ?? current.catalog ?? current.receipt;
          const identityField = result.context ? "contextDigest" : "admissionRevision";
          // Sealed bytes have their own receipt/freshness check in owner.serve.
          // An unrelated live context bump or successor enqueue cannot revoke the same aggregate
          // authority; withdrawals, Home changes and ownership still fence it.
          const sameAuthority = result.aggregateAuthority
            ? isDeepStrictEqual(current.aggregateAuthority, result.aggregateAuthority)
            : currentIdentity?.[identityField] === identity[identityField];
          if (
            current.kind !== "background" ||
            !sameAuthority ||
            Boolean(current.context) !== Boolean(result.context) ||
            current.backgroundBucket !== result.backgroundBucket ||
            JSON.stringify(current.record ?? null) !== JSON.stringify(result.record ?? null) ||
            JSON.stringify(current.recordIndex ?? null) !== JSON.stringify(result.recordIndex ?? null)
          ) {
            // A publish or a withdrawal came during this read. The next read starts from the new state (#2154).
            if (attempt < BACKGROUND_READ_ATTEMPTS) return await serve(req, res, attempt + 1);
            throw new Error("Background admission changed");
          }
          // A manifest reference is only an asset candidate. After every eligible
          // family declines the path, retain the original static asset route.
          if (isBackgroundAssetPath(path) && response.status === 404) return reply(req, res, { kind: "pass" });
          const target = deploymentPublicationTarget(firestore);
          if (live && !contentLinkReadFits(live, 2 * 1024 * 1024)) throw new Error("Published Program read too large");
          const withdrawn = response.headers.get(WITHDRAWN_ADDRESSES_HEADER);
          response.headers.delete(WITHDRAWN_ADDRESSES_HEADER);
          const fileDigest = response.headers.get(FILE_DIGEST_HEADER);
          response.headers.delete(FILE_DIGEST_HEADER);
          const answer = (encoded) => ({
            ...(live
              ? { kind: "record", published: live }
              : {
                  kind: "background",
                  bytes: encoded,
                  ...(withdrawn ? { withdrawn: JSON.parse(withdrawn) } : {}),
                  ...(file ? { file } : {}),
                }),
            status: live ? 200 : response.status,
            // The key-art files stop with the prepared output, so a live reply that names them has their deadline.
            headers: {
              ...(live
                ? liveUntil && { "x-njpbs-background-expires-at": liveUntil }
                : Object.fromEntries([...response.headers])),
              ...(result.record
                ? {
                    "x-njpbs-record-id": result.record.documentId,
                    "x-njpbs-record-family": result.record.family,
                    "x-njpbs-publication-operation": result.record.operationId,
                    "x-njpbs-source-version": String(result.record.sourceVersion),
                    "x-njpbs-record-generation": String(result.record.generation),
                    "x-njpbs-snapshot-sha256": result.record.snapshotDigest,
                    "x-njpbs-record-visible": String(result.record.visible),
                  }
                : {}),
              ...(result.context
                ? {
                    "x-njpbs-public-context-revision": String(identity.contextRevision),
                    "x-njpbs-admission-revision": String(identity.contextRevision),
                  }
                : { "x-njpbs-admission-revision": String(identity.admissionRevision) }),
              // The Worker makes a newer list in the background, and keeps it until the prepared one has this revision.
              // A prepared list that was completed during this read can be newer than `identity`, but not than `current`.
              ...(result.recordIndex?.family === "posts" && listBehind(currentIdentity.contextRevision)
                ? { "x-njpbs-list-revision": String(result.recordIndex.contextRevision) }
                : {}),
              "x-njpbs-background-purge-tag": publicationPostCacheTag(target, "background"),
            },
          });
          // The files in memory (fileDigest) keep their packed reply. Any other large file goes out in parts.
          if (!live && !fileDigest && bytes.length >= LARGE_FILE_BYTES)
            return await timeStage("send", () => sendLargeFile(req, res, answer(""), bytes));
          if (live || !fileDigest || file?.held || !acceptsGzip(req))
            return reply(req, res, answer(bytes.toString("base64")));
          // The digest stands for the bytes, so the key names the whole reply.
          const key = JSON.stringify([method, answer(fileDigest)]);
          const packed = await timeStage("pack", () =>
            listMemory.pack(fileDigest, key, () => gzipSync(JSON.stringify(answer(bytes.toString("base64"))))),
          );
          return sendJson(req, res, undefined, packed);
        }
        delete result.backgroundBucket;
        if (!contentLinkReadFits(result, 2 * 1024 * 1024, "published")) throw new Error("Published read too large");
        return reply(req, res, result);
      }
      const result = await readProjectionFn({
        firestore,
        pageId,
        now: now(),
      });
      reply(req, res, result);
    } catch (error) {
      if (res.headersSent) return;
      if (req.body?.mode === "no-build-page-v1" && ["schedule", "live"].includes(error.pageScheduleId)) {
        log.warn?.("Page schedule qualification refused", { path: req.body.path, pageId: error.pageScheduleId, error });
        return res
          .status(200)
          .json({ kind: "schedule-unavailable", path: req.body.path, pageId: error.pageScheduleId });
      }
      const status =
        error instanceof PublicContentProjectionError && error.status === 404
          ? 404
          : error?.invalidRequest === true
            ? 400
            : 503;
      // A malformed request (for example a crawler path with template text) is
      // the caller's fault. It is logged as a warning, not as a reader failure.
      log[status === 400 && log.warn ? "warn" : "error"]("cmsGetPublicPage failed", {
        pageId: typeof pageId === "string" ? pageId : null,
        // Every mode except the legacy pageId read names its request by mode and public path.
        mode: typeof req.body?.mode === "string" ? req.body.mode.slice(0, 64) : null,
        path: typeof req.body?.path === "string" ? req.body.path.slice(0, 512) : null,
        errorMessage: error?.message ?? String(error),
        errorClass: error?.constructor?.name ?? typeof error,
        errorCode: ["string", "number"].includes(typeof (error?.readerCode ?? error?.code))
          ? (error.readerCode ?? error.code)
          : null,
        errorStatus: typeof error?.status === "number" ? error.status : null,
      });
      res.status(status).json({
        error:
          status === 404
            ? "Public page not found"
            : status === 400
              ? "Invalid public content request"
              : "Public content is unavailable",
      });
    }
  };
  return (req, res) => timePublicRead(req.body, log, () => serve(req, res));
}

const cmsGetPublicPage = cmsOnRequest(
  // One instance reached 89% of 512 MiB. The Post catalog and list files in its memory grow with the Posts.
  { invoker: "public", minInstances: 0, memory: "1GiB" },
  createCmsGetPublicPageHandler({ decisionCache: createPublicDecisionCache() }),
);

module.exports = {
  cmsGetPublicPage,
  createCmsGetPublicPageHandler,
  readPublicPageProjection,
};

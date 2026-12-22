"use strict";

const { runReadOnlyTransaction } = require("./lib/read-only-transaction");
const { isDeepStrictEqual } = require("node:util");
const { FieldPath, FieldValue } = require("firebase-admin/firestore");
const logger = require("firebase-functions/logger");
const { adminLogEntry, AUDIT_COLLECTIONS } = require("./lib/audit");
const { requirePrincipal, verifyAppCheckToken } = require("./lib/auth");
const { cmsOnRequest } = require("./lib/cms-edge");
const { authorizeContentRead, contentResource, mayReadSomeContentRecord } = require("./lib/content-authorization");
const { db } = require("./lib/firebase");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { liveBlogVideoBlocks } = require("./lib/live-blog");
const { runtimeAwsConfig, runtimeRegistry } = require("./lib/media-source-runtime");
const { hasCapability } = require("./lib/rbac");
const { staffNames } = require("./lib/source-media-uploader");
const { authorizeMediaSource, objectKeyWithinSource } = require("./lib/media-sources");
const { contentPlace } = require("./lib/media-usage");
const { leadVideoBlocks } = require("./lib/post-lead-media");
const { publicCopies } = require("./lib/public-video-references");
const { createS3MediaRestoreCheck } = require("./lib/s3-media-source");
const {
  ID_PATTERN,
  encodeCursor,
  parseSourceMediaAsset,
  parseSourceMediaListRequest,
} = require("./lib/source-media-contract");
const { parseDeleteSourceMediaRequest } = require("./lib/source-media-upload-contract");
const { PREVIEW_JOBS, previewIdentity, sameOriginal } = require("./lib/video-preview-job");
const { enqueueVideoSearchShard } = require("./lib/video-search-outbox");
const { FUNCTION_SERVICE_ACCOUNT, respondWithError } = require("./source-media");

const USAGE_COLLECTIONS = ["cmsPosts", "cmsPages"];
const USAGE_BATCH_SIZE = 200;
const USAGE_SCAN_LIMIT = 5000;
const BIN_PAGE_SIZE = 24;
const problem = (status, message) => Object.assign(new Error(message), { status });

function parseRequest(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw problem(400, "Video recycle bin request is invalid.");
  const { action, ...fields } = value;
  if (action === "restore") return { action, ...parseDeleteSourceMediaRequest(fields) };
  if (action === "list" && Object.keys(fields).every((key) => key === "sourceId" || key === "cursor")) {
    return { action, ...parseSourceMediaListRequest(fields) };
  }
  if (action === "usage" && Object.keys(fields).every((key) => ["sourceId", "assetId", "cursor"].includes(key))) {
    const { cursor = "cmsPosts:0", ...lookup } = fields;
    const match = typeof cursor === "string" && /^(cmsPosts|cmsPages):(\d{1,4})$/.exec(cursor);
    const offset = match ? Number(match[2]) : -1;
    if (
      match &&
      offset < USAGE_SCAN_LIMIT &&
      offset % USAGE_BATCH_SIZE === 0 &&
      typeof lookup.assetId === "string" &&
      ID_PATTERN.test(lookup.assetId)
    ) {
      return { action, ...parseSourceMediaListRequest(lookup), collection: match[1], offset };
    }
  }
  throw problem(400, "Video recycle bin request is invalid.");
}

function binnedAsset(snapshot, source) {
  const stored = snapshot.data();
  if (
    stored?.lifecycle !== "deleted" ||
    stored.sourceId !== source.id ||
    !objectKeyWithinSource(source, stored.objectKey)
  )
    return null;
  return parseSourceMediaAsset(snapshot.id, { ...stored, lifecycle: "active" });
}

async function listBinnedVideos({ firestore, source, request, actor }) {
  let query = firestore
    .collection("mediaSourceAssets")
    .where("sourceId", "==", source.id)
    .where("lifecycle", "==", "deleted")
    .orderBy("updatedAtSort", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (request.cursor) query = query.startAfter(request.cursor.sort, request.cursor.id);
  const { docs } = await query.limit(BIN_PAGE_SIZE + 1).get();
  const page = docs.slice(0, BIN_PAGE_SIZE);
  const last = docs.length > BIN_PAGE_SIZE ? page.at(-1) : undefined;
  // Only staff who may see the staff list get a name, as in the bin for images.
  const names = hasCapability(actor.principal, "users.view")
    ? await staffNames(
        firestore,
        page.map((snapshot) => snapshot.data().deletedBy),
      )
    : new Map();
  return {
    records: page.flatMap((snapshot) => {
      const asset = binnedAsset(snapshot, source);
      if (!asset) return [];
      const { deletedBy } = snapshot.data();
      return [
        {
          id: asset.id,
          name: asset.name,
          version: asset.version,
          deletedAt: asset.updatedAtSort,
          deletedByName: deletedBy ? (names.get(deletedBy) ?? "A staff member") : null,
        },
      ];
    }),
    nextCursor: last
      ? encodeCursor({
          sourceId: source.id,
          q: "",
          id: last.id,
          sort: last.data().updatedAtSort,
        })
      : null,
  };
}

async function restoreBinnedVideo({ actor, firestore, request, source, verifyFiles, now, audit = adminLogEntry }) {
  const ref = firestore.collection("mediaSourceAssets").doc(request.assetId);
  const statsRef = firestore.collection("mediaSourceStats").doc(source.id);
  const conflict = () => problem(409, "This video changed. Refresh the bin before trying again.");
  const selected = await ref.get();
  const asset = binnedAsset(selected, source);
  if (!asset || asset.version !== request.expectedVersion) throw conflict();
  if (selected.data().rendition?.state === "ready" && asset.rendition?.state !== "ready") {
    throw problem(409, "The recorded viewing copy or poster is unavailable.");
  }
  const originalState = await verifyFiles(source, asset);

  const viewingCopyUnavailable = await firestore.runTransaction(async (transaction) => {
    const [fresh, statsSnapshot] = await Promise.all([transaction.get(ref), transaction.get(statsRef)]);
    // Background processing can change rendition metadata without advancing the asset version.
    if (!isDeepStrictEqual(fresh.data(), selected.data())) throw conflict();
    let orphanedRendition = false;
    if (asset.rendition?.state === "processing") {
      const job = (await transaction.get(firestore.collection(PREVIEW_JOBS).doc(previewIdentity(asset)))).data();
      orphanedRendition =
        job?.active !== true ||
        job.assetId !== asset.id ||
        job.attemptId !== asset.rendition.attemptId ||
        !sameOriginal({ ...asset, lifecycle: "active" }, job);
    }
    const updatedAt = now();
    transaction.update(ref, {
      lifecycle: "active",
      version: asset.version + 1,
      deletedAt: FieldValue.delete(),
      deletedBy: FieldValue.delete(),
      updatedAt,
      updatedAtSort: updatedAt,
      updatedBy: actor.uid,
      // Restore the surviving original. Keep an inactive job's attempt intact
      // so an uncertain provider execution can still be reconciled.
      ...(orphanedRendition
        ? {
            rendition: { ...asset.rendition, state: "failed", errorCode: "processing_failed", updatedAt },
          }
        : {}),
    });
    enqueueVideoSearchShard(transaction, firestore, asset.id, source.id);
    const stats = statsSnapshot.data();
    if (
      stats?.sourceId === source.id &&
      stats.exact === true &&
      Number.isSafeInteger(stats.activeCount) &&
      stats.activeCount >= 0 &&
      stats.activeCount < Number.MAX_SAFE_INTEGER
    ) {
      transaction.update(statsRef, { activeCount: stats.activeCount + 1, updatedAt });
    } else {
      transaction.set(statsRef, { sourceId: source.id, exact: false, updatedAt }, { merge: true });
    }
    transaction.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      audit({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        action: "media.library.restore",
        target: `mediaSourceAssets/${asset.id}`,
        before: { name: asset.name, lifecycle: "deleted", version: asset.version },
        after: { name: asset.name, lifecycle: "active", version: asset.version + 1 },
      }),
    );
    return orphanedRendition;
  });
  return {
    restored: true,
    ...(originalState === "archived" || originalState === "restoring" ? { originalState } : {}),
    ...(viewingCopyUnavailable ? { viewingCopyUnavailable } : {}),
  };
}

// A working copy uses a video in a video block or in any scroll story step, including a step
// that has no text yet and so does not render: deleting the video would still break the draft.
function workingVideoSelections(block) {
  if (block?.type === "video") return [block.data];
  if (block?.type !== "scroll_story" || !Array.isArray(block.data?.steps)) return [];
  return block.data.steps.flatMap((step) => (step?.video && typeof step.video === "object" ? [step.video] : []));
}

/** The public URL of the video's current web copy, or null when there is no such copy to compare. */
function currentPublicUrl(asset, publicRecord) {
  const web = asset?.rendition?.state === "ready" ? asset.rendition.web : null;
  if (!web || !publicRecord || publicRecord.revoked === true) return { known: false };
  return { known: true, url: publicRecord.webVersionId === web.objectVersionId ? publicRecord.media?.url : null };
}

function contentUsage(snapshot, actor, source, assetId, current) {
  const stored = snapshot.data();
  if (stored.deleted === true) return [];
  const collection = snapshot.ref.parent.id;
  const documentId = snapshot.id;
  const resource = contentResource({ collection, documentId, stored });
  if (!authorizeContentRead(actor.principal, { exists: true, resource }).allowed) return [];
  const working = [
    ...(Array.isArray(stored.blocks) ? stored.blocks : []),
    ...leadVideoBlocks(stored.leadMedia),
    ...liveBlogVideoBlocks(stored.type === "post" ? stored.liveBlog : undefined),
  ]
    .flatMap(workingVideoSelections)
    .some((data) => data?.sourceId === source.id && data.assetId === assetId);
  const copies = publicCopies(stored).filter((copy) => copy.assetId === assetId);
  const published = copies.length > 0;
  if (!working && !published) return [];
  const title =
    typeof stored.title === "string" && stored.title.trim() ? stored.title.trim().slice(0, 200) : documentId;
  // Drafts name only the video, so they always show its current copy. A published record holds the
  // exact copy that readers get.
  const webCopy = !published
    ? {}
    : !current.known
      ? { webCopy: "unrecorded" }
      : copies.some((copy) => copy.url.endsWith(".mp4") && copy.url !== current.url)
        ? { webCopy: "earlier" }
        : { webCopy: "current" };
  return [{ collection, documentId, title, working, published, ...webCopy, ...contentPlace(collection, stored) }];
}

/** An active video in this source, so the delete dialog can name its posts before a delete. */
function activeAsset(snapshot, source) {
  const stored = snapshot.data();
  return (
    stored?.lifecycle === "active" && stored.sourceId === source.id && objectKeyWithinSource(source, stored.objectKey)
  );
}

// Usage is read-only and needs the same delete authorization for an active video as for one in
// the bin. List and restore stay limited to the bin.
async function readVideoUsage({ actor, firestore, request, source }) {
  if (!mayReadSomeContentRecord(actor.principal)) {
    throw problem(403, "You do not have permission to read content usage.");
  }
  const assetRef = firestore.collection("mediaSourceAssets").doc(request.assetId);
  return runReadOnlyTransaction(firestore, async (transaction) => {
    const [asset, publicRecord] = await Promise.all([
      transaction.get(assetRef),
      transaction.get(firestore.collection("cmsPublicVideos").doc(request.assetId)),
    ]);
    if (!binnedAsset(asset, source) && !activeAsset(asset, source)) {
      throw problem(404, "This video is no longer in the recycle bin.");
    }
    const query = firestore
      .collection(request.collection)
      .orderBy(FieldPath.documentId())
      .offset(request.offset)
      .select(
        "title",
        "type",
        "blocks",
        "leadMedia",
        "liveBlog",
        "createdBy",
        "section",
        "deleted",
        "unassignedDraft",
        "status",
        "publiclyVisible",
        "publishBuildPending",
        "publicSourceVersion",
        "published.sourceVersion",
        "published.blocks",
        "published.metadata.type",
        "published.metadata.leadMedia",
        "published.metadata.liveBlog",
        "published.previousVideoCopies",
      );
    const current = currentPublicUrl(
      parseSourceMediaAsset(asset.id, { ...asset.data(), lifecycle: "active" }),
      publicRecord.data(),
    );
    const { docs } = await transaction.get(query.limit(USAGE_BATCH_SIZE + 1));
    const page = docs.slice(0, USAGE_BATCH_SIZE);
    const followingCollection = USAGE_COLLECTIONS[USAGE_COLLECTIONS.indexOf(request.collection) + 1];
    const nextOffset = request.offset + USAGE_BATCH_SIZE;
    const moreInCollection = docs.length > USAGE_BATCH_SIZE;
    const incomplete = moreInCollection && nextOffset >= USAGE_SCAN_LIMIT;
    return {
      items: page.flatMap((snapshot) => contentUsage(snapshot, actor, source, request.assetId, current)),
      // A continuation never discloses an unauthorized content document ID.
      nextCursor:
        moreInCollection && !incomplete
          ? `${request.collection}:${nextOffset}`
          : followingCollection
            ? `${followingCollection}:0`
            : null,
      incomplete,
    };
  });
}

function createVideoBinHandler(deps = {}) {
  const firestore = deps.firestore ?? db;
  let defaultVerifyFiles;
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      validateBoundedJsonRequest(req, 4096);
      const request = parseRequest(req.body);
      if (request.action === "restore") {
        await (deps.verifyAppCheck ?? verifyAppCheckToken)(req.headers?.["x-firebase-appcheck"]);
      }
      const actor = await (deps.requirePrincipal ?? requirePrincipal)(req);
      const source = (deps.registry ?? runtimeRegistry)().get(request.sourceId);
      await (deps.authorize ?? authorizeMediaSource)({ firestore, actor, source, operation: "delete" });
      const args = { actor, firestore, request, source };
      if (request.action === "list") {
        return res.status(200).json({ success: true, ...(await listBinnedVideos(args)) });
      }
      if (request.action === "usage") {
        return res.status(200).json({ success: true, ...(await readVideoUsage(args)) });
      }
      const verifyFiles = deps.verifyFiles ?? (defaultVerifyFiles ??= createS3MediaRestoreCheck(runtimeAwsConfig()));
      const now = deps.now ?? (() => new Date().toISOString());
      return res
        .status(200)
        .json({ success: true, ...(await restoreBinnedVideo({ ...args, verifyFiles, now, audit: deps.audit })) });
    } catch (error) {
      respondWithError(res, deps.log ?? logger, "complete the video recycle bin request", error);
    }
  };
}

const cmsSourceVideoBin = cmsOnRequest(
  { cors: true, timeoutSeconds: 30, maxInstances: 10, serviceAccount: FUNCTION_SERVICE_ACCOUNT },
  createVideoBinHandler(),
);

module.exports = { cmsSourceVideoBin, createVideoBinHandler };

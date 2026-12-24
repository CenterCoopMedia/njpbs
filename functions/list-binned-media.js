"use strict";

const { runReadOnlyTransaction } = require("./lib/read-only-transaction");
const { cmsOnRequest } = require("./lib/cms-edge");
const { db } = require("./lib/firebase");
const { requirePrincipal } = require("./lib/auth");
const { hasCapability, hasGlobalCapability } = require("./lib/rbac");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { mediaAssetSummary } = require("./lib/media-library");
const { SUMMARY_FIELDS, setPrivateNoStore } = require("./list-media");
const logger = require("firebase-functions/logger");
const { MEDIA_PURGE_CONTROL_PATH, isImmediatePurgeDelegate } = require("./lib/media-bin");
const { readPurgeDeployment } = require("./lib/media-purge-deployment");

const BIN_FIELDS = [...SUMMARY_FIELDS, "purgeAfter", "tombstonedAt", "tombstonedBy"];

// What each bin holds. The sources are every value an upload or a seed writes for that kind, and naming
// them lets both bins use the deletion-date index. A voiceover take has no restore, so it is not listed.
const BIN_SCOPES = Object.freeze({
  image: { lifecycles: ["tombstoned", "purging"], sources: ["upload", "site_seed"] },
  audio: { lifecycles: ["tombstoned"], sources: ["upload"] },
});

// One page, newest first, in the order of the deletion date. Firestore leaves out each record without the sort
// field, and only this date is safe: both writers of "tombstoned" (update-media, set-media-lifecycle) set
// it in the same write. Images deleted before removal dates existed have no purgeAfter.
function readBinPage(firestore, kind, page, pageSize) {
  const query = firestore
    .collection("media_assets")
    .where("lifecycle", "in", BIN_SCOPES[kind].lifecycles)
    .where("kind", "==", kind)
    .where("source", "in", BIN_SCOPES[kind].sources)
    .orderBy("tombstonedAt", "desc");
  return runReadOnlyTransaction(firestore, async (transaction) => {
    const { count: total } = (await transaction.get(query.count())).data();
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const currentPage = Math.min(page, pageCount);
    const snapshot = await transaction.get(
      query
        .offset((currentPage - 1) * pageSize)
        .limit(pageSize)
        .select(...BIN_FIELDS),
    );
    return { snapshot, total, pageCount, currentPage };
  });
}

function createCmsListBinnedMediaHandler(deps = {}) {
  const {
    firestore = db,
    requirePrincipalFn = requirePrincipal,
    log = logger,
    realDeletesEnabled = readPurgeDeployment().realDeletesEnabled,
  } = deps;
  return async (req, res) => {
    setPrivateNoStore(res);
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      validateBoundedJsonRequest(req, 4096);
      const user = await requirePrincipalFn(req);
      if (!hasCapability(user.principal, "media.manage")) {
        return res.status(403).json({ error: "You do not have permission to list binned media." });
      }
      const body = req.body;
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => !["kind", "page", "pageSize"].includes(key))
      ) {
        return res.status(400).json({ error: "The bin request accepts only kind, page and pageSize." });
      }
      const { kind = "image" } = body;
      const page = body.page ?? 1;
      const pageSize = body.pageSize ?? 30;
      if (kind !== "image" && kind !== "audio") {
        return res.status(400).json({ error: "The bin supports images and uploaded audio." });
      }
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !Number.isSafeInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 100
      ) {
        return res.status(400).json({ error: "Use a positive page and pageSize from 1 to 100." });
      }
      // Authorization precedes every response count and page selection.
      const { snapshot, total, pageCount, currentPage } = await readBinPage(firestore, kind, page, pageSize);
      const pageRecords = snapshot.docs.flatMap((document) => {
        const stored = document.data();
        const summary = mediaAssetSummary(document.id, { ...stored, lifecycle: "active" });
        if (!summary) {
          log.warn("A deleted file has an invalid record and cannot be listed", { assetId: document.id });
          return [];
        }
        return [
          {
            ...summary,
            lifecycle: stored.lifecycle,
            purgeAfter: kind === "image" ? (stored.purgeAfter ?? null) : null,
            tombstonedAt: stored.tombstonedAt ?? null,
            tombstonedBy: stored.tombstonedBy ?? null,
          },
        ];
      });
      const canViewUsers = hasCapability(user.principal, "users.view");
      // Match source-media-uploader's permission, deduplication and name limits.
      const uids = canViewUsers
        ? [
            ...new Set(
              pageRecords
                .map((record) => record.tombstonedBy)
                .filter((uid) => typeof uid === "string" && uid && !uid.includes("/")),
            ),
          ]
        : [];
      const names = new Map(
        await Promise.all(
          uids.map(async (uid) => {
            try {
              const snapshot = await firestore.collection("users").doc(uid).get();
              const name = snapshot.exists ? snapshot.data()?.displayName : null;
              return [uid, typeof name === "string" && name.trim() ? name.trim().slice(0, 200) : null];
            } catch {
              // Optional actor details must not prevent staff from restoring media.
              return [uid, null];
            }
          }),
        ),
      );
      let canDeletePermanently = false;
      if (kind === "image" && realDeletesEnabled && hasGlobalCapability(user.principal, "users.manage")) {
        try {
          const control = (await firestore.doc(MEDIA_PURGE_CONTROL_PATH).get()).data();
          canDeletePermanently =
            (control?.enabled === undefined || control.enabled === true) &&
            control?.dryRun === false &&
            isImmediatePurgeDelegate(user, control);
        } catch {
          log.warn("Immediate media purge availability could not be read");
        }
      }
      return res.status(200).json({
        success: true,
        total,
        canDeletePermanently,
        page: currentPage,
        pageCount,
        records: pageRecords.map((record) => {
          const presented = { ...record, tombstonedByName: names.get(record.tombstonedBy) ?? null };
          delete presented.tombstonedBy;
          return presented;
        }),
      });
    } catch (error) {
      const status = error.status || (error.code === 9 || error.code === "failed-precondition" ? 503 : 500);
      if (status >= 500) log.error("cmsListBinnedMedia failed", error);
      return res.status(status).json({ error: error.status ? error.message : "Failed to list binned media" });
    }
  };
}

const cmsListBinnedMedia = cmsOnRequest(
  { cors: true, maxInstances: 10, timeoutSeconds: 30 },
  createCmsListBinnedMediaHandler(),
);

module.exports = { cmsListBinnedMedia, createCmsListBinnedMediaHandler };

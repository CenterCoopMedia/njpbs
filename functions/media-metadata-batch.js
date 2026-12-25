"use strict";

// The durable bulk metadata operation for station media (images, documents and audio in
// media_assets). It shares the batch engine and request shape with the video library batch and
// writes each item through the same update as cmsUpdateMediaMetadata.

const logger = require("firebase-functions/logger");
const { cmsOnRequest } = require("./lib/cms-edge");
const { db } = require("./lib/firebase");
const { requirePrincipal } = require("./lib/auth");
const { adminLogEntry } = require("./lib/audit");
const { can, hasCapability } = require("./lib/rbac");
const { markMaskedRefusal } = require("./lib/permission-refusal");
const { JsonRequestError, requestHeader, validateBoundedJsonRequest } = require("./lib/http-json");
const { MediaValidationError } = require("./lib/media-contract");
const { MediaLibraryValidationError, isMediaAssetId } = require("./lib/media-library");
const { mediaReplacementRef, mediaReplacementRuns } = require("./lib/media-replacement");
const { digest, runMetadataBatch } = require("./lib/metadata-batch");
const { setPrivateNoStore } = require("./list-media");
const {
  NOT_FOUND_MESSAGE,
  UpdateMediaRejection,
  prepareMediaMetadataUpdate,
  validateMediaMetadataPatch,
} = require("./update-media");

const COLLECTION = "mediaMetadataBatches";
const MAX_BATCH_BYTES = 4 * 1024 * 1024;
const MAX_BATCH_ITEMS = 100;
// The fields the bulk editor writes; other metadata stays a one-item edit.
const BATCH_FIELDS = new Set(["description", "credit", "license", "shootLocation", "tags"]);

function reject(message) {
  return new UpdateMediaRejection(400, message);
}

function exactFields(value, fields, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw reject(`${label} must be an object`);
  const unknown = Object.keys(value).find((field) => !fields.has(field));
  if (unknown) throw reject(`Unknown ${label.toLowerCase()} field ${unknown}`);
}

function positiveInteger(value, message) {
  if (!Number.isSafeInteger(value) || value < 1) throw reject(message);
  return value;
}

function mediaId(value) {
  if (!isMediaAssetId(value)) throw reject("assetId must be a bounded media asset id");
  return value;
}

function parseEntry(value) {
  exactFields(value, new Set(["assetId", "expectedVersion", "changes"]), "Item");
  const assetId = mediaId(value.assetId);
  const expectedVersion = positiveInteger(value.expectedVersion, "Expected asset version is invalid");
  exactFields(value.changes, BATCH_FIELDS, "Metadata");
  if (Object.keys(value.changes).length) {
    const error = validateMediaMetadataPatch({ assetId, metadata: value.changes });
    if (error) throw reject(error);
  }
  return { assetId, expectedVersion, changes: value.changes };
}

function parseMediaMetadataBatchRequest(value) {
  const action = value?.action;
  const fields = new Set(["action"]);
  switch (action) {
    case "start":
      fields.add("entries");
      break;
    case "advance":
      fields.add("assetId");
      break;
    case "inspect":
    case "cancel":
      break;
    default:
      throw reject("Batch action is invalid");
  }
  if (action !== "inspect") fields.add("operationKey");
  exactFields(value, fields, "Request");
  if (action === "inspect") return { action };
  const request = { action, operationKey: positiveInteger(value.operationKey, "Batch operation key is invalid") };
  if (action === "advance") return { ...request, assetId: mediaId(value.assetId) };
  if (action === "cancel") return request;
  if (!Array.isArray(value.entries) || value.entries.length < 1 || value.entries.length > MAX_BATCH_ITEMS) {
    throw reject(`A batch must contain from 1 through ${MAX_BATCH_ITEMS} items`);
  }
  const entries = value.entries.map(parseEntry);
  if (new Set(entries.map((entry) => entry.assetId)).size !== entries.length) {
    throw reject("A media item is listed more than once");
  }
  return { ...request, entries };
}

function editable(snapshot) {
  const stored = snapshot.exists ? snapshot.data() : null;
  return stored?.lifecycle === "active" &&
    typeof stored.category === "string" &&
    Number.isSafeInteger(stored.version) &&
    stored.version >= 1
    ? stored
    : null;
}

function mediaStore({ firestore, user, adminLogEntryFn, now, source }) {
  const assets = firestore.collection("media_assets");
  return {
    changed: () =>
      new UpdateMediaRejection(409, "The media batch changed. Inspect the latest batch before continuing."),
    notInBatch: () => new UpdateMediaRejection(404, "This media item is not in the batch."),
    async readAssets(transaction, ids) {
      const snapshots = await transaction.getAll(...ids.map((id) => assets.doc(id)));
      return new Map(
        snapshots.map((snapshot) => {
          const stored = editable(snapshot);
          return [
            snapshot.id,
            stored && { version: stored.version, name: stored.name, originalName: stored.originalName },
          ];
        }),
      );
    },
    async prepareItem(transaction, item, metadata) {
      const assetId = item.assetId;
      const assetRef = assets.doc(assetId);
      const [snapshot, replacement] = await Promise.all([
        transaction.get(assetRef),
        transaction.get(mediaReplacementRef(firestore, assetId)),
      ]);
      const stored = editable(snapshot);
      if (!stored) return { status: "unavailable" };
      if (!can(user.principal, "media.manage")) {
        markMaskedRefusal();
        throw new UpdateMediaRejection(404, NOT_FOUND_MESSAGE);
      }
      if (stored.version !== item.expectedVersion) return { status: "stale" };
      // A replacement ends with a new version, so this item can resume once it finishes.
      if (mediaReplacementRuns(replacement)) {
        throw new UpdateMediaRejection(409, "A file replacement is in progress. Try again after it finishes.");
      }
      let update;
      try {
        update = await prepareMediaMetadataUpdate({
          transaction,
          firestore,
          assetId,
          assetRef,
          stored,
          metadata,
          user,
          adminLogEntryFn,
          now,
          source,
        });
      } catch (error) {
        // The stored record cannot take this patch; record it rather than block the batch.
        if (error instanceof MediaValidationError || (error instanceof UpdateMediaRejection && error.status === 409)) {
          return { status: "unavailable" };
        }
        throw error;
      }
      if (!update.changed) return { status: "unchanged" };
      return { status: "saved", savedVersion: update.asset.version, write: update.write };
    },
  };
}

function createCmsMediaMetadataBatchHandler(deps = {}) {
  const {
    firestore = db,
    requirePrincipalFn = requirePrincipal,
    adminLogEntryFn = adminLogEntry,
    now = () => new Date().toISOString(),
    log = logger,
  } = deps;

  return async (req, res) => {
    setPrivateNoStore(res);
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }
    try {
      validateBoundedJsonRequest(req, MAX_BATCH_BYTES);
      const user = await requirePrincipalFn(req);
      const request = parseMediaMetadataBatchRequest(req.body);
      if (!hasCapability(user.principal, "media.manage")) {
        markMaskedRefusal();
        throw new UpdateMediaRejection(404, NOT_FOUND_MESSAGE);
      }
      const source = requestHeader(req, "x-forwarded-for")?.split(",")[0]?.trim() || req.ip || null;
      const ref = firestore.collection(COLLECTION).doc(digest([user.uid]));
      const store = mediaStore({ firestore, user, adminLogEntryFn, now, source });
      res.status(200).json(await runMetadataBatch({ firestore, ref, request, store, nowFn: now }));
    } catch (error) {
      if (res.headersSent) return;
      const expected =
        error instanceof UpdateMediaRejection ||
        error instanceof MediaValidationError ||
        error instanceof MediaLibraryValidationError ||
        error instanceof JsonRequestError ||
        Number.isInteger(error?.status);
      const status = error?.status || (error?.code === "failed-precondition" ? 503 : 500);
      if (!expected || status >= 500) log.error("cmsMediaMetadataBatch failed", error);
      res.status(status).json({ error: expected ? error.message : "Failed to update the media batch" });
    }
  };
}

const cmsMediaMetadataBatch = cmsOnRequest(
  { cors: true, maxInstances: 10, timeoutSeconds: 30 },
  createCmsMediaMetadataBatchHandler(),
);

module.exports = { cmsMediaMetadataBatch, createCmsMediaMetadataBatchHandler };

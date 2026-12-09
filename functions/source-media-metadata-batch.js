"use strict";

const { cmsOnRequest } = require("./lib/cms-edge");
const { digest, runMetadataBatch } = require("./lib/metadata-batch");
const { parseMetadataBatchRequest } = require("./lib/source-media-upload-contract");
const {
  commonOptions,
  makeHandler,
  sourceMetadataAsset,
  SourceUploadError,
  writeSourceMetadata,
} = require("./source-media-uploads");

const COLLECTION = "mediaSourceMetadataBatches";
const MAX_BATCH_BYTES = 4 * 1024 * 1024;

function videoStore({ actor, adminLogEntryFn, firestore, source, nowFn }) {
  const assetsRef = firestore.collection("mediaSourceAssets");
  return {
    changed: () => new SourceUploadError(409, "The video batch changed. Inspect the latest batch before continuing."),
    notInBatch: () => new SourceUploadError(404, "Video is not in this batch"),
    async readAssets(transaction, ids) {
      const snapshots = await transaction.getAll(...ids.map((id) => assetsRef.doc(id)));
      return new Map(snapshots.map((snapshot) => [snapshot.id, sourceMetadataAsset(snapshot, source)]));
    },
    async prepareItem(transaction, item, patch) {
      const ref = assetsRef.doc(item.assetId);
      const current = sourceMetadataAsset(await transaction.get(ref), source);
      if (!current) return { status: "unavailable" };
      if (current.version !== item.expectedVersion) return { status: "stale" };
      return {
        status: "saved",
        savedVersion: current.version + 1,
        write: () =>
          writeSourceMetadata({ transaction, firestore, ref, current, patch, actor, adminLogEntryFn, now: nowFn() }),
      };
    },
  };
}

function runVideoMetadataBatch(args) {
  const { actor, firestore, request, source, nowFn } = args;
  const ref = firestore.collection(COLLECTION).doc(digest([actor.uid, source.id]));
  return runMetadataBatch({ firestore, ref, request, store: videoStore(args), nowFn });
}

function createCmsSourceMediaMetadataBatchHandler(deps) {
  return makeHandler(
    {
      maxBytes: MAX_BATCH_BYTES,
      parse: parseMetadataBatchRequest,
      operation: "metadata",
      run: runVideoMetadataBatch,
      usesUploader: false,
    },
    deps,
  );
}

const cmsSourceMediaMetadataBatch = cmsOnRequest(commonOptions, createCmsSourceMediaMetadataBatchHandler());

module.exports = { cmsSourceMediaMetadataBatch, createCmsSourceMediaMetadataBatchHandler };

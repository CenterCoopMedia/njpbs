"use strict";

const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { db } = require("./lib/firebase");
const { SEARCH_SHARDS, enqueueVideoSearchShard } = require("./lib/video-search-outbox");
const {
  buildVideoSearchShard,
  encodeVideoSearchShard,
  assetStamp,
  stampCurrent,
  bootstrapSearchShards,
} = require("./lib/video-search-shards");
const { updateVideoSearchWords } = require("./lib/video-search-words");
const { createVideoSearchShardStorage } = require("./lib/video-search-shard-storage");
const { createVideoTranscriptProcessor } = require("./lib/video-transcript-processor");
const { readAssetCorpus } = require("./video-search-corpus");
const { runtimeRegistry, FUNCTION_SERVICE_ACCOUNT } = require("./source-media");
const { transcriptConfig } = require("./video-transcript-config");

// A shard gets its text, then its place in the words file, then its vectors. Each pass clears its own mark, and that
// write starts the next one.
function nextPass(shard) {
  if (!shard || shard.wordsPending) return "words";
  if (shard.pending) return "text";
  return shard.vectorsPending ? "vectors" : null;
}

function createSearchShardWorker(dependencies = {}) {
  const firestore = dependencies.firestore ?? db;
  let storage, processor, encode;
  return async (event) => {
    if (!event.data) return;
    const shard = event.data.after.data();
    const pass = nextPass(shard);
    if (!pass) return;
    const config = (dependencies.configFn ?? transcriptConfig)();
    const source = (dependencies.registryFn ?? runtimeRegistry)().get("video-library");
    storage ??= dependencies.storage ?? createVideoSearchShardStorage(config);
    if (pass === "vectors") {
      encode ??= dependencies.encode ?? require("./lib/video-encoder").createVideoEncoder();
      await encodeVideoSearchShard({ firestore, ref: event.data.after.ref, storage, encode });
      return;
    }
    if (pass === "words") {
      if (source)
        await updateVideoSearchWords({
          firestore,
          source,
          config,
          storage,
          removed: shard ? [] : [event.data.before.id],
        });
      return;
    }
    await buildVideoSearchShard({
      firestore,
      ref: event.data.after.ref,
      source,
      config,
      storage,
      processor: dependencies.processor ?? (processor ??= createVideoTranscriptProcessor(config, { firestore })),
      readCorpus: dependencies.readCorpus ?? readAssetCorpus,
      getJob: dependencies.getJob,
    });
    // Advance cold bootstrap from committed outbox events, not one user visit per page.
    await bootstrapSearchShards(firestore);
  };
}

// Import and maintenance writers may predate the outbox. Reconcile their current
// catalog state, never the event payload, so delayed events cannot restore old data.
async function reconcileSearchAsset(event, firestore = db) {
  const snapshot = event.data?.after ?? event.data?.before;
  if (!snapshot) return;
  // A write that leaves the parsed asset as it was changes no shard, so it reads nothing.
  if (
    event.data?.before?.exists &&
    event.data?.after?.exists &&
    assetStamp(event.data.before) === assetStamp(event.data.after)
  )
    return;
  const assetRef = firestore.collection("mediaSourceAssets").doc(snapshot.id);
  const ref = firestore.collection(SEARCH_SHARDS).doc(snapshot.id);
  await firestore.runTransaction(async (tx) => {
    const [current, descriptor] = await Promise.all([tx.get(assetRef), tx.get(ref)]);
    const asset = current.data();
    const previous = descriptor.data();
    if (asset?.sourceId !== "video-library" && previous?.sourceId !== "video-library") return;
    if (previous?.pending || (previous && stampCurrent(previous.assetStamp, current))) return;
    enqueueVideoSearchShard(tx, firestore, snapshot.id);
  });
}
const workerOptions = {
  retry: true,
  serviceAccount: FUNCTION_SERVICE_ACCOUNT,
  maxInstances: 2,
  concurrency: 1,
  cpu: 1,
  memory: "512MiB",
  timeoutSeconds: 120,
};

module.exports = {
  createSearchShardWorker,
  reconcileSearchAsset,
  onVideoSearchAssetWrite: onDocumentWritten(
    { ...workerOptions, document: "mediaSourceAssets/{assetId}" },
    reconcileSearchAsset,
  ),
  onVideoSearchShardWrite: onDocumentWritten(
    {
      ...workerOptions,
      document: `${SEARCH_SHARDS}/{assetId}`,
      // The search model takes 510 MB. It encodes 1,000 characters in 0.14 s on a desktop, so the largest shard
      // (1 MB of text) takes 140 s there. This leaves time for a slower cloud processor. A normal video has 12,000
      // characters. Four at once, because a changed transcript waits in the same queue as the first fill.
      memory: "1GiB",
      timeoutSeconds: 540,
      maxInstances: 4,
    },
    createSearchShardWorker(),
  ),
};

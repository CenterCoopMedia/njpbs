"use strict";

const logger = require("firebase-functions/logger");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { db } = require("./lib/firebase");
const { IMAGE_FUNCTION_MEMORY } = require("./lib/media-contract");
const { processThumbnailTick } = require("./lib/media-thumbnail-job");
// media.js owns the R2 and public-origin configuration this job shares.
const { MEDIA_PUBLIC_ORIGIN, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, createDefaultStorage } = require("./media");

// One full-bound decode at a time keeps the instance inside its memory.
const onMediaThumbnailTick = onSchedule(
  {
    schedule: "every 1 minutes",
    retryCount: 0,
    memory: IMAGE_FUNCTION_MEMORY,
    concurrency: 1,
    maxInstances: 1,
    timeoutSeconds: 300,
    secrets: [R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY],
  },
  async () => {
    const results = await processThumbnailTick({
      firestore: db,
      storageFactory: createDefaultStorage,
      publicOrigin: MEDIA_PUBLIC_ORIGIN.value(),
      log: logger,
    });
    if (results.length)
      logger.info("Background thumbnails processed", { states: results.map((result) => result.state) });
  },
);

module.exports = { onMediaThumbnailTick };

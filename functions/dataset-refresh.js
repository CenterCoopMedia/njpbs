"use strict";
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { db } = require("./lib/firebase");
const { processDatasetRefreshJob } = require("./lib/dataset-refresh");
const { retryPendingFeeds } = require("./lib/plugin-feed");
function createDatasetRefreshHandler({ firestore = db, fetchImpl = fetch, now = () => new Date().toISOString() } = {}) {
  return async (event) => {
    const after = event.data?.after.data();
    const before = event.data?.before.data();
    if (!after) return;
    // A plugin feed held for this refresh runs again once it succeeds (docs/cms/plugins.md "Data path").
    if (after.status === "success") {
      if (before?.status !== "success")
        await retryPendingFeeds({ firestore, fetchImpl, datasetId: after.datasetId, now: now() });
      return;
    }
    if (before && before.retryNonce === after.retryNonce) return;
    await processDatasetRefreshJob({ firestore, jobId: event.params.jobId });
  };
}
const onDatasetRefresh = onDocumentWritten(
  {
    document: "cmsDatasetRefreshJobs/{jobId}",
    retry: true,
    timeoutSeconds: 60,
    minInstances: 0,
    maxInstances: 1,
    concurrency: 1,
  },
  async (event) => {
    if (process.env.FUNCTIONS_EMULATOR === "true") return;
    return createDatasetRefreshHandler()(event);
  },
);
module.exports = { createDatasetRefreshHandler, onDatasetRefresh };

"use strict";

const { isDeepStrictEqual } = require("node:util");
const logger = require("firebase-functions/logger");
const { defineSecret, defineString } = require("firebase-functions/params");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { db } = require("./lib/firebase");
const { TRANSPORT } = require("./lib/no-build-post-publication");
const { recoverNoBuildPostDetail, purgePublicHome } = require("./lib/no-build-post-recovery");
const { postProofDue } = require("./lib/no-build-post-proof-state");
const { confirmationErrorCauses } = require("./lib/confirmation-error-causes");
const {
  recoverNoBuildPageDetail,
  recoverNoBuildHomeCatalog,
  recoverNoBuildHomeRefresh,
  TRANSPORT: PAGE_TRANSPORT,
} = require("./lib/no-build-page-recovery");

const { publicationTarget } = require("./lib/publication-target");
const { CMS_EDGE_ORIGIN_SECRET } = require("./lib/cms-edge");
const DEVELOPMENT = process.env.CMS_DEPLOYMENT_ENVIRONMENT === "development";
const productionAlerts = DEVELOPMENT ? null : require("./bug-report-delivery");

const PURGE_TOKEN = defineSecret("CMS_MEDIA_CACHE_PURGE_TOKEN");
const ZONE_ID = defineString("CMS_MEDIA_CLOUDFLARE_ZONE_ID", { default: "" });
const DEV_ACCESS_ID = DEVELOPMENT ? defineSecret("CMS_DEV_ACCESS_CLIENT_ID") : null;
const DEV_ACCESS_SECRET = DEVELOPMENT ? defineSecret("CMS_DEV_ACCESS_CLIENT_SECRET") : null;
const confirmationSecrets = [
  PURGE_TOKEN,
  CMS_EDGE_ORIGIN_SECRET,
  ...(DEVELOPMENT ? [DEV_ACCESS_ID, DEV_ACCESS_SECRET] : []),
];
const purgeConfigFn = () => ({ zoneId: ZONE_ID.value(), token: PURGE_TOKEN.value() });
const readbackOptions = () => ({
  target: publicationTarget(DEVELOPMENT ? "development" : "production"),
  headers: DEVELOPMENT
    ? { "cf-access-client-id": DEV_ACCESS_ID.value(), "cf-access-client-secret": DEV_ACCESS_SECRET.value() }
    : {},
});

// The right answer can come later than ten seconds, and a missed check costs staff one to
// two minutes. The purge and this wait stay under the sixty-second limit and claim.
const PROOF_WAIT_MS = 40_000;

function createNoBuildPostConfirmationHandler(deps = {}) {
  const {
    firestore = db,
    config = purgeConfigFn,
    readback = readbackOptions,
    // The author pages of the NJ Spotlight archive are on development only (#1395).
    archiveAuthors = DEVELOPMENT,
    saveStories = DEVELOPMENT
      ? (changes) => require("./lib/spotlight-stories").saveStories(changes, { secret: CMS_EDGE_ORIGIN_SECRET.value() })
      : null,
    ...network
  } = deps;
  return async (event) => {
    const queue = event.data?.after.data();
    const before = event.data?.before?.data();
    if (queue?.transport === "public-context-no-build-v1" && before) {
      // Manual check results and recovery-index ordering never dispatch work.
      const previous = { ...before },
        current = { ...queue };
      delete previous.lastPublicCheck;
      delete current.lastPublicCheck;
      delete previous.consumerConfirmationPendingAt;
      delete current.consumerConfirmationPendingAt;
      if (queue.recordPublication) {
        delete previous.recordConfirmationPendingAt;
        delete current.recordConfirmationPendingAt;
        delete previous.recordPageLive;
        delete current.recordPageLive;
      }
      if (isDeepStrictEqual(previous, current)) return;
    }
    if (
      queue?.transport === "public-context-no-build-v1" &&
      queue.status === "success" &&
      before?.status !== "success" &&
      queue.aggregateReceipt
    ) {
      // Transient failures keep this event eligible for redelivery before it
      // starts public readback. The minute scheduler can confirm other owners.
      await require("./lib/settings-publication").resumeSupersededSettingsAfterContext({
        firestore,
        operationId: event.params.queueId,
      });
      // A dataset refresh also waits for this context. Its next approval is blocked until it is verified.
      await require("./lib/dataset-refresh").recoverDatasetRefreshJobs({ firestore });
    }
    if (queue?.datasetRefreshJobId && ["success", "failed"].includes(queue.status)) {
      await require("./lib/dataset-refresh").processDatasetRefreshJob({
        firestore,
        jobId: queue.datasetRefreshJobId,
        maxOwners: 2,
      });
    }
    if (queue?.transport === "public-context-no-build-v1") {
      // A list at the edge can name a Program that was just withdrawn, also while a pause holds the full build.
      if (queue.recordPublication && !before?.recordPublication) {
        try {
          /** @type {any} */
          const options = { ...network, target: readback().target, purgeConfig: config() };
          await purgePublicHome(options);
        } catch (error) {
          logger.warn("Public list purge failed after a record change", { causes: confirmationErrorCauses(error) });
        }
      }
      if (queue.recordPublication && queue.recordRegeneration) {
        const work = await require("./lib/no-build-record-retry").resumeDeferredRecordPublication({
          firestore,
          operationId: event.params.queueId,
        });
        if (work.paused || work.resumed) return;
      }
      if (["pending", "publishing", "success"].includes(queue.status)) {
        // Context acceptance and settlement both give a bounded natural wake.
        // Catalog failure cannot make another owner's context job fail.
        const deadline = Date.now() + 45_000;
        try {
          await recoverNoBuildHomeCatalog({ firestore, ...readback(), ...network, deadline });
        } catch {
          /* Later context/recovery wake retries. */
        }
        // A settings publication proves its Page and Home consumers on this
        // same wake. The minute scheduler remains the recovery path.
        if (queue.settingsPublication || queue.libraryCardPublication || queue.recordPublication) {
          // Loaded here: its import graph declares a secret that the development manifest must not carry.
          try {
            await require("./lib/no-build-page-settings-confirmation").confirmNoBuildPageSettings({
              firestore,
              operationId: event.params.queueId,
              ...readback(),
              ...network,
              deadline,
            });
          } catch {
            /* The minute scheduler repeats the settings consumer proof. */
          }
        }
        if (queue.recordPublication && Date.now() < deadline) {
          try {
            await require("./lib/no-build-record-confirmation").recoverNoBuildRecordPublication({
              firestore,
              operationId: event.params.queueId,
              ...readback(),
              ...network,
              deadline,
            });
          } catch {
            /* The same bounded recovery wake retains the accepted source. */
          }
        }
      }
      return;
    }
    if (queue?.transport === PAGE_TRANSPORT) {
      if (queue.status !== "pending" || queue.claim || queue.nextAttemptAt === null || queue.nextAttemptAt > Date.now())
        return;
      await recoverNoBuildPageDetail({
        firestore,
        ...readback(),
        ...network,
        operationId: event.params.queueId,
        proofWaitMs: PROOF_WAIT_MS,
      });
      return;
    }
    if (queue?.transport === TRANSPORT && queue.status === "success" && before?.status !== "success") {
      // Loaded here: production does not use them. A failure repeats this event.
      const { postId } = queue.noBuildPost;
      if (archiveAuthors) await require("./lib/spotlight-authors").followStory(firestore, postId);
      if (saveStories) await require("./lib/spotlight-stories").followStoryRow(firestore, postId, saveStories);
    }
    if (
      queue?.transport !== TRANSPORT ||
      (!postProofDue(queue, Date.now()) &&
        (queue.status !== "pending" || queue.claim || queue.nextAttemptAt === null || queue.nextAttemptAt > Date.now()))
    )
      return;
    const work = { firestore, ...readback(), ...network, purgeConfig: config(), proofWaitMs: PROOF_WAIT_MS };
    // The Home check of this publication has its own claim and no event of its own.
    const [post] = await Promise.allSettled([
      recoverNoBuildPostDetail({ ...work, operationId: event.params.queueId }),
      recoverNoBuildHomeRefresh(work),
    ]);
    if (post.status === "rejected") throw post.reason;
  };
}

// Both Functions run the settings proof of every Post and Page. With 256 MiB in
// production (#1096, Dec. 1 to 3, 2026) the scheduled one used 128 to 159 MiB
// after a start and 170 to 230 MiB after its first proofs, and six runs of 13 to
// 20 s ended above the limit. One proof of 126 Posts adds about 50 MiB here.
// Both Functions passed 512 MiB in the first site updates of v2.29.0 (#2220).
const CONFIRMATION_MEMORY = "1GiB";

// Acceptance and explicit retries wake detail confirmation independently of the
// publisher's build lock. The same durable claim deduplicates delivered events.
const onNoBuildPostConfirmation = onDocumentWritten(
  {
    document: "cmsPublishQueue/{queueId}",
    retry: true,
    timeoutSeconds: 60,
    minInstances: 0,
    maxInstances: 2,
    concurrency: 4,
    memory: CONFIRMATION_MEMORY,
    secrets: confirmationSecrets,
  },
  async (event) => {
    if (process.env.FUNCTIONS_EMULATOR === "true") return;
    await createNoBuildPostConfirmationHandler()(event);
  },
);

async function recoverNoBuildPublications({
  firestore = db,
  config = purgeConfigFn,
  readback = readbackOptions,
  now = Date.now,
  log = logger,
  ...network
} = {}) {
  const deadline = now() + 45_000;
  // Start each independent owner before another can spend the shared budget.
  const outcomes = await Promise.allSettled([
    recoverNoBuildPostDetail({ firestore, ...readback(), ...network, now, purgeConfig: config(), deadline }),
    recoverNoBuildPageDetail({ firestore, ...readback(), ...network, now, deadline }),
    require("./lib/no-build-record-confirmation").recoverNoBuildRecordPublication({
      firestore,
      ...readback(),
      ...network,
      now,
      deadline,
    }),
    require("./lib/dataset-refresh").recoverDatasetRefreshJobs({ firestore }),
    require("./lib/no-build-page-settings-confirmation").confirmPendingContextConsumers({
      firestore,
      ...readback(),
      ...network,
      now,
      deadline,
    }),
  ]);
  const errors = outcomes.filter((outcome) => outcome.status === "rejected").map((outcome) => outcome.reason);
  if (errors.length) {
    const owners = ["posts", "pages", "records", "datasets", "settings"];
    log.error("Public confirmation recovery failed", {
      failures: outcomes.flatMap((outcome, index) =>
        outcome.status === "rejected"
          ? [{ owner: owners[index], causes: confirmationErrorCauses(outcome.reason) }]
          : [],
      ),
    });
    throw new AggregateError(errors, "Public confirmation recovery is unavailable");
  }
}

const onNoBuildPostConfirmationRecovery = onSchedule(
  {
    schedule: "every 1 minutes",
    timeZone: "UTC",
    timeoutSeconds: 60,
    minInstances: 0,
    maxInstances: 1,
    concurrency: 1,
    memory: CONFIRMATION_MEMORY,
    retryCount: 0,
    secrets: DEVELOPMENT
      ? confirmationSecrets
      : [PURGE_TOKEN, CMS_EDGE_ORIGIN_SECRET, productionAlerts.TELEGRAM_BOT_TOKEN],
  },
  async () => {
    if (process.env.FUNCTIONS_EMULATOR === "true") return;
    // Alert even when confirmation fails, with no dependency on the build host.
    try {
      await recoverNoBuildPublications();
    } finally {
      if (!DEVELOPMENT)
        await require("./lib/post-background-alerts").checkPostBackgroundAlerts({
          firestore: db,
          send: (message) => {
            const client = productionAlerts.createTelegramClient({
              fetchFn: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(5_000) }),
            });
            // The client sends HTML, and an alert is plain text that can hold a title.
            return client.sendMessage(productionAlerts.TELEGRAM_CHAT_ID.value(), productionAlerts.escapeHtml(message));
          },
        });
    }
  },
);

module.exports = {
  createNoBuildPostConfirmationHandler,
  recoverNoBuildPublications,
  onNoBuildPostConfirmation,
  onNoBuildPostConfirmationRecovery,
};

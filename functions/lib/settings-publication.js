"use strict";
const { operatorRefusal } = require("./operator-refusal");

const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { FieldValue } = require("firebase-admin/firestore");
const { startedActivity, continuedActivity } = require("./publish-activity-record");
const logger = require("firebase-functions/logger");
const { confirmationErrorCauses } = require("./confirmation-error-causes");
const { assertPublicDeploymentPointer, PUBLIC_DEPLOYMENT_SCHEMA_VERSION } = require("./public-deployment");
const {
  CmsPublicationRuntimeControlError,
  readCmsPublicationRuntimeControlInTransaction,
  assertCmsPublicationCloudAdmission,
} = require("./cms-publication-runtime-control");
const { deploymentPublicationTarget } = require("./publication-target");
const { bannerOnEveryPage, changedOutputs } = require("./settings-proof-scope");
const {
  PUBLIC_CONTEXT_PATH,
  readPublicContextRevisionInTransaction,
  publicContextDigest,
} = require("./public-context-revision");
const {
  CURRENT_PATH,
  OUTPUTS: AGGREGATE_CONSUMERS,
  TRANSPORT,
  missingPublicContextConsumers,
} = require("./public-context-publication");
const {
  projectPublishedCmsSettings,
  PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID,
  PUBLIC_SITE_CHROME_SETTINGS_ID,
  SITE_NAVIGATION_SETTINGS_ID,
  NJ_DECIDES_SETTINGS_ID,
} = require("./cms-settings-contract");

const PUBLIC_SETTINGS_IDS = new Set([
  require("./cms-settings-contract").STORY_CTAS_SETTINGS_ID,
  require("./cms-settings-contract").COVERAGE_LABELS_SETTINGS_ID,
  require("./cms-settings-contract").PUBLIC_UNDERWRITING_SETTINGS_ID,
  PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID,
  PUBLIC_SITE_CHROME_SETTINGS_ID,
  SITE_NAVIGATION_SETTINGS_ID,
  NJ_DECIDES_SETTINGS_ID,
]);
const ROUTE_CONSUMERS = ["pages", "posts", "home"];
const REQUIRED_CONSUMERS = [...ROUTE_CONSUMERS, ...AGGREGATE_CONSUMERS];
const PUBLICATION_BUDGET_MS = 5 * 60_000;
const ADMISSION_PAUSED = "settings_publication_admission_paused";
const TRANSIENT_FIRESTORE_CODES = new Set([4, 8, 10, 13, 14]);
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const settingsOperationId = (id, sourceVersion) => hash(["settings-publication-v1", id, sourceVersion]).slice(0, 20);
const successorOperationId = (identity) =>
  hash([identity.originalOperationId, identity.contextRevision, identity.rendererSha]).slice(0, 20);
const queueRef = (firestore, id, version) => firestore.doc(`cmsPublishQueue/${settingsOperationId(id, version)}`);
const contextSuperseded = (queue) => queue.status === "cancelled" && queue.error === "public_context_superseded";
function refuse(message, diagnosticCode) {
  throw operatorRefusal(
    Object.assign(new Error(message), {
      status: 409,
      code: "settings_publication_unavailable",
      ...(diagnosticCode ? { diagnosticCode } : {}),
    }),
  );
}

/** The consumers that this publication waits for. One without `waitsFor` waits for all of them. */
function waitedConsumers({ waitsFor = REQUIRED_CONSUMERS }) {
  if (!Array.isArray(waitsFor) || !ROUTE_CONSUMERS.every((name) => waitsFor.includes(name)))
    refuse("This settings publication receipt is invalid.");
  return REQUIRED_CONSUMERS.filter((name) => waitsFor.includes(name));
}

function settingsPublicationReceipt(queue, now = Date.now()) {
  if (queue?.status === "public_unconfirmed") queue = { ...queue, status: "failed" };
  const identity = queue?.settingsPublication;
  if (
    queue?.transport !== "public-context-no-build-v1" ||
    !identity ||
    !PUBLIC_SETTINGS_IDS.has(identity.id) ||
    !Number.isSafeInteger(identity.sourceVersion) ||
    identity.sourceVersion < 1 ||
    !Number.isSafeInteger(identity.contextRevision) ||
    identity.contextRevision < 1 ||
    identity.contextDigest !== publicContextDigest(identity.contextRevision) ||
    !/^[a-f0-9]{40}$/.test(identity.rendererSha ?? "") ||
    !/^[a-f0-9]{64}$/.test(identity.snapshotDigest ?? "") ||
    !isDeepStrictEqual(identity.requiredConsumers, REQUIRED_CONSUMERS) ||
    queue.runtime?.owner !== "cloudflare" ||
    queue.runtime.release !== identity.rendererSha ||
    queue.publicContext?.contextRevision !== identity.contextRevision ||
    queue.publicContext?.contextDigest !== identity.contextDigest ||
    queue.publicContext?.operationId !== identity.operationId ||
    !/^[A-Za-z0-9]{20}$/.test(identity.operationId ?? "") ||
    identity.originalOperationId !== settingsOperationId(identity.id, identity.sourceVersion) ||
    (identity.operationId !== identity.originalOperationId &&
      identity.operationId !== successorOperationId(identity)) ||
    !["pending", "publishing", "success", "failed", "cancelled"].includes(queue.status)
  ) {
    refuse("This settings publication receipt is invalid.");
  }
  const missingConsumers = missingPublicContextConsumers(queue, identity, waitedConsumers(identity), ROUTE_CONSUMERS);
  // The lists still render for a publication that does not need them. Their end does not change its result.
  const open = missingConsumers.length > 0;
  const superseded = open && contextSuperseded(queue);
  const failed = open && (queue.status === "failed" || (queue.status === "cancelled" && !superseded));
  const startedAt =
    (superseded ? queue.completedAt?.toMillis?.() : undefined) ??
    queue.settingsRetryAt?.toMillis?.() ??
    queue.triggeredAt?.toMillis?.() ??
    queue.createdAt?.toMillis?.() ??
    now;
  const overdue = open && now - startedAt >= PUBLICATION_BUDGET_MS;
  return {
    queueId: identity.operationId,
    originalOperationId: identity.originalOperationId,
    transport: queue.transport,
    sourceVersion: identity.sourceVersion,
    rendererSha: identity.rendererSha,
    contextRevision: identity.contextRevision,
    contextDigest: identity.contextDigest,
    status: failed ? "failed" : open ? "pending" : "success",
    missingConsumers,
    ...(superseded ? { waitingForNewerContext: true } : {}),
    ...(failed
      ? { warning: "The site update did not complete. Retry publication." }
      : superseded && overdue
        ? { warning: "A newer site update interrupted this attempt. Retry publication." }
        : overdue
          ? { warning: "The site update is taking longer than expected. Retry publication." }
          : {}),
  };
}

async function readSettingsPublication({ firestore, transaction, id, sourceVersion, settings }) {
  if (!PUBLIC_SETTINGS_IDS.has(id)) return null;
  let ref = queueRef(firestore, id, sourceVersion);
  const snapshot = await (transaction ? transaction.get(ref) : ref.get());
  if (!snapshot.exists) return null;
  let queue = snapshot.data();
  settingsPublicationReceipt(queue);
  if (queue.settingsPublication.originalOperationId !== ref.id) refuse("This settings publication receipt is invalid.");
  if (queue.successorOperationId) {
    if (!/^[A-Za-z0-9]{20}$/.test(queue.successorOperationId)) refuse("This settings publication receipt is invalid.");
    ref = firestore.doc(`cmsPublishQueue/${queue.successorOperationId}`);
    const successor = await (transaction ? transaction.get(ref) : ref.get());
    if (!successor.exists) refuse("This settings publication receipt is unavailable.");
    queue = successor.data();
  }
  if (
    queue.settingsPublication?.id !== id ||
    queue.settingsPublication?.sourceVersion !== sourceVersion ||
    queue.settingsPublication.snapshotDigest !== hash(settings.published) ||
    queue.settingsPublication.operationId !== ref.id ||
    queue.settingsPublication.originalOperationId !== settingsOperationId(id, sourceVersion)
  ) {
    refuse("This settings publication was replaced. Reload before publishing.");
  }
  return { ref, queue, publication: settingsPublicationReceipt(queue) };
}

const POST_PROOF_CONSUMERS = ["pages", "home", "posts"];

/** The Posts that are the only open point of a site update. They get checked again without staff, so a retry of the
 * whole update does not help (#2164). */
async function readSettingsOpenPosts({ firestore, accepted: { ref, queue, publication } }) {
  const { status, missingConsumers, waitingForNewerContext } = publication;
  if (
    status !== "pending" ||
    waitingForNewerContext ||
    !missingConsumers.length ||
    missingConsumers.some((name) => !POST_PROOF_CONSUMERS.includes(name))
  )
    return null;
  const proof = (await ref.collection("confirmation").doc("page-consumers").get()).data();
  return require("./page-consumer-proof").readOpenPosts({ firestore, queue, proof });
}

async function readPublicationPrerequisites(firestore, transaction, rootSnapshot) {
  const pointer = assertPublicDeploymentPointer(
    (rootSnapshot ?? (await transaction.get(firestore.doc("system/publicDeployment")))).data(),
  );
  const control = await readCmsPublicationRuntimeControlInTransaction({ firestore, transaction });
  assertCmsPublicationCloudAdmission(control, {
    commitSha: pointer.activeCommitSha,
    serializerId: deploymentPublicationTarget(firestore).serializerId,
  });
  const billing = (await transaction.get(firestore.doc("system/billing"))).data();
  if (billing?.disabled === true) refuse("Public publication is paused by the billing control.", ADMISSION_PAUSED);
  const revision = await readPublicContextRevisionInTransaction(transaction, firestore);
  return { revision, runtime: { owner: "cloudflare", release: pointer.activeCommitSha } };
}

/** What a publication waits for: the outputs that it can change, and those that the one before it still waits for. */
function consumersToWaitFor({ id, published, previous, previousQueue, everyPage }) {
  const before = previousQueue?.settingsPublication;
  if (everyPage || !before) return REQUIRED_CONSUMERS;
  const outputs = [
    ...changedOutputs({ id, published, previous, all: AGGREGATE_CONSUMERS }),
    ...missingPublicContextConsumers(previousQueue, before, waitedConsumers(before), ROUTE_CONSUMERS),
  ];
  return REQUIRED_CONSUMERS.filter((name) => ROUTE_CONSUMERS.includes(name) || outputs.includes(name));
}

async function prepareSettingsPublication({ firestore, transaction, id, published, previous, actor }) {
  const root = await transaction.get(firestore.doc("system/publicDeployment"));
  const { revision, runtime } = await readPublicationPrerequisites(firestore, transaction, root);
  if (!Number.isSafeInteger(revision + 1)) refuse("The public context revision cannot advance.");
  const operationId = settingsOperationId(id, published.sourceVersion);
  const isBanner = id === PUBLIC_HOMEPAGE_BANNER_SETTINGS_ID;
  let previousQueue =
    isBanner && previous ? (await transaction.get(queueRef(firestore, id, previous.sourceVersion))).data() : undefined;
  // A retry after a newer site update has its proof on the successor row.
  if (previousQueue?.successorOperationId)
    previousQueue = (
      await transaction.get(firestore.doc(`cmsPublishQueue/${previousQueue.successorOperationId}`))
    ).data();
  const everyPage = isBanner && bannerOnEveryPage({ published, previous, previousQueue });
  const { enqueuePublicContextInTransaction } = require("./public-context-publication");
  const prepared = await enqueuePublicContextInTransaction({
    firestore,
    transaction,
    operationId,
    runtime,
    reason: "settings",
    contextRevision: revision + 1,
  });
  const identity = {
    id,
    sourceVersion: published.sourceVersion,
    snapshotDigest: hash(published),
    operationId,
    originalOperationId: operationId,
    rendererSha: runtime.release,
    contextRevision: prepared.contextRevision,
    contextDigest: prepared.contextDigest,
    requiredConsumers: REQUIRED_CONSUMERS,
    ...(isBanner
      ? {
          bannerOnEveryPage: everyPage,
          waitsFor: consumersToWaitFor({ id, published, previous, previousQueue, everyPage }),
        }
      : {}),
  };
  return {
    publication: settingsPublicationReceipt({
      transport: "public-context-no-build-v1",
      runtime,
      status: "pending",
      publicContext: identity,
      settingsPublication: identity,
    }),
    write() {
      prepared.write();
      transaction.set(
        firestore.doc(`cmsPublishQueue/${operationId}`),
        {
          settingsPublication: identity,
          consumerConfirmationPendingAt: FieldValue.serverTimestamp(),
          ...startedActivity(actor),
        },
        { merge: true },
      );
    },
  };
}

async function prepareSettingsSuccessor({ firestore, transaction, accepted, revision, runtime }) {
  const original = accepted.queue.settingsPublication;
  const { enqueuePublicContextInTransaction } = require("./public-context-publication");
  const identity = {
    ...original,
    contextRevision: revision,
    contextDigest: publicContextDigest(revision),
    rendererSha: runtime.release,
  };
  identity.operationId = successorOperationId(identity);
  const prepared = await enqueuePublicContextInTransaction({
    firestore,
    transaction,
    operationId: identity.operationId,
    runtime,
    reason: "settings",
    contextRevision: revision,
  });
  return {
    publication: settingsPublicationReceipt({
      transport: "public-context-no-build-v1",
      runtime,
      status: "pending",
      publicContext: identity,
      settingsPublication: identity,
    }),
    write() {
      prepared.write();
      transaction.set(
        firestore.doc(`cmsPublishQueue/${identity.operationId}`),
        {
          settingsPublication: identity,
          ...continuedActivity(accepted.queue),
          settingsRetryAt: FieldValue.serverTimestamp(),
          consumerConfirmationPendingAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      transaction.update(firestore.doc(`cmsPublishQueue/${original.originalOperationId}`), {
        successorOperationId: identity.operationId,
      });
    },
  };
}

function retryableSettingsRecovery(error) {
  return (
    error?.diagnosticCode === ADMISSION_PAUSED ||
    error?.scheduleDeferred === true ||
    error instanceof CmsPublicationRuntimeControlError ||
    TRANSIENT_FIRESTORE_CODES.has(error?.code)
  );
}

// A settled context wakes recovery for the current published settings only. It starts an update again that a
// newer context or a release interrupted.
// Each retry uses the existing deterministic successor and its own consumer proof.
async function resumeSupersededSettingsAfterContext({ firestore, operationId, log = logger }) {
  const sourceRefs = [...PUBLIC_SETTINGS_IDS].map((id) => firestore.doc(`cmsSettings/${id}`));
  const sources = await firestore.getAll(...sourceRefs).catch((error) => {
    log.warn("Automatic settings publication scan deferred", { operationId, causes: confirmationErrorCauses(error) });
    if (retryableSettingsRecovery(error)) throw error;
    return [];
  });
  const deferred = [];
  for (const source of sources) {
    if (!source.data()?.published) continue;
    await firestore
      .runTransaction(async (transaction) => {
        const [stored, result, selected, root] = await transaction.getAll(
          source.ref,
          firestore.doc(`cmsPublishQueue/${operationId}`),
          firestore.doc(CURRENT_PATH),
          firestore.doc("system/publicDeployment"),
        );
        const newer = result.data();
        if (
          root.data()?.schemaVersion !== PUBLIC_DEPLOYMENT_SCHEMA_VERSION ||
          newer?.transport !== TRANSPORT ||
          newer.status !== "success" ||
          !newer.publicContext ||
          selected.data()?.contextDigest !== newer.publicContext.contextDigest ||
          !stored.data()?.published
        )
          return;
        const published = projectPublishedCmsSettings({ documentId: source.id, document: stored.data() });
        if (!published) return;
        const accepted = await readSettingsPublication({
          firestore,
          transaction,
          id: source.id,
          sourceVersion: published.sourceVersion,
          settings: { published },
        });
        if (accepted?.publication.status !== "pending") return;
        const original = accepted.queue.settingsPublication;
        // The proof of a publication ends with its renderer, so a release leaves an open one without a next check.
        const interrupted = contextSuperseded(accepted.queue)
          ? newer.publicContext.contextRevision > original.contextRevision
          : original.rendererSha !== root.data().activeCommitSha;
        if (!interrupted) return;
        const { revision, runtime } = await readPublicationPrerequisites(firestore, transaction, root);
        const current = {
          rendererSha: runtime.release,
          contextRevision: revision,
          contextDigest: publicContextDigest(revision),
        };
        if (
          newer.publicContext.contextRevision !== revision ||
          newer.publicContext.contextDigest !== current.contextDigest ||
          missingPublicContextConsumers(newer, current, AGGREGATE_CONSUMERS, []).length
        )
          return;
        const retry = await prepareSettingsSuccessor({ firestore, transaction, accepted, revision, runtime });
        retry.write();
      })
      .catch((error) => {
        log.warn("Automatic settings publication retry deferred", {
          settingsId: source.id,
          causes: confirmationErrorCauses(error),
        });
        if (retryableSettingsRecovery(error)) deferred.push(error);
      });
  }
  if (deferred.length) throw new AggregateError(deferred, "Automatic settings publication retry deferred");
}

async function prepareSettingsRetry({ firestore, transaction, accepted }) {
  if (!accepted.publication.warning && !accepted.publication.waitingForNewerContext)
    return { write() {}, publication: accepted.publication };
  const { retryPublicContextInTransaction } = require("./public-context-publication");
  const { revision, runtime } = await readPublicationPrerequisites(firestore, transaction);
  const original = accepted.queue.settingsPublication;
  if (revision !== original.contextRevision || runtime.release !== original.rendererSha) {
    return prepareSettingsSuccessor({ firestore, transaction, accepted, revision, runtime });
  }
  const writeRetry = await retryPublicContextInTransaction({
    firestore,
    transaction,
    operationId: accepted.ref.id,
    runtime: accepted.queue.runtime,
  }).catch((error) => {
    if (
      error instanceof Error &&
      error.status === undefined &&
      error.code === undefined &&
      error.message === "Public context publication refused"
    ) {
      refuse(
        "Another publication is updating the public outputs. Try this site update again shortly.",
        "settings_retry_guard_refused",
      );
    }
    throw error;
  });
  const publication = { ...accepted.publication, status: "pending" };
  delete publication.warning;
  return {
    publication,
    write() {
      writeRetry();
      transaction.update(accepted.ref, {
        settingsRetryAt: FieldValue.serverTimestamp(),
        consumerConfirmationPendingAt: FieldValue.serverTimestamp(),
      });
    },
  };
}

module.exports = {
  PUBLIC_SETTINGS_IDS,
  PUBLICATION_BUDGET_MS,
  contextSuperseded,
  REQUIRED_CONSUMERS,
  settingsOperationId,
  settingsPublicationReceipt,
  readSettingsPublication,
  readSettingsOpenPosts,
  prepareSettingsPublication,
  prepareSettingsRetry,
  PUBLIC_CONTEXT_PATH,
  readPublicationPrerequisites,
  resumeSupersededSettingsAfterContext,
};

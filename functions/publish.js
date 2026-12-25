"use strict";

const { runReadOnlyTransaction } = require("./lib/read-only-transaction");
const { existingNoBuildPostPublication } = require("./lib/no-build-post-recovery");
const { assertRequestedLibraryPublicationAvailable } = require("./lib/frozen-library-publication");
const { fullBuildRetiredRefusal } = require("./lib/build-free-refusal");
const { existingNoBuildPagePublication } = require("./lib/no-build-page-recovery");

const { cmsOnRequest } = require("./lib/cms-edge");
const logger = require("firebase-functions/logger");
const { db } = require("./lib/firebase");
const { requireCurrentPrincipalInTransaction, requirePrincipal } = require("./lib/auth");
const { can } = require("./lib/rbac");
const { contentResourceSection } = require("./lib/content-authorization");
const { assertBillingEnabled } = require("./lib/billing-state");
const {
  addressedPublishChanges,
  isConfirmedPublishChange,
  isPendingPublishChange,
} = require("./lib/publish-build-state");
const { reconcileStalePublishRows } = require("./lib/publish-reconcile");
const { assertPublishedMediaSafe } = require("./lib/published-media-safety");
const { runtimeCandidate, tryRuntimePublication } = require("./lib/public-runtime-publication");
const { refusePublicationRetry } = require("./lib/publication-recovery");

function getClientIp(req) {
  return req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.ip || null;
}

async function assertPublishReady(fields = {}, deps = {}) {
  const {
    firestore = fields.firestore ?? db,
    assertBillingEnabledFn = assertBillingEnabled,
    log = logger,
    now = () => Date.now(),
  } = deps;

  // Both gates run before a caller mutates lifecycle state or creates a row.
  await assertBillingEnabledFn(firestore);
  const reconciledCount = await reconcileStalePublishRows({ firestore, now });
  if (reconciledCount > 0) {
    log.info("cmsPublish: reconciled stale queue rows", {
      count: reconciledCount,
    });
  }
  return { reconciledCount };
}

// No owner accepted this publication, so no job can carry it. The caller's
// authorization and the media fence still answer before the refusal does.
async function enqueuePublishBuild({ actor, authorizeInTransactionFn = null }, deps = {}) {
  const { firestore = db, assertPublishedMediaSafeFn = assertPublishedMediaSafe } = deps;
  if (!actor?.uid) throw new Error("enqueuePublishBuild requires an actor");
  await assertPublishReady({ firestore }, deps);
  await assertPublishedMediaSafeFn({ firestore });
  if (authorizeInTransactionFn) {
    await firestore.runTransaction((transaction) => authorizeInTransactionFn({ firestore, transaction }));
  }
  throw fullBuildRetiredRefusal();
}

/**
 * The publish transport's authorization decision (#845).
 *
 * The save path already authorizes a publish against the record's own desk, so a
 * section-scoped editor can commit the published snapshot of a document in their own area.
 * This gate then decides whether the build that makes that snapshot public may be
 * dispatched, and it has to ask the same question against the same document. Asking the
 * unsectioned question instead refused every scoped publisher here -- after their save had
 * already committed -- so the content went live in Firestore and no build ever ran.
 *
 * Settings changes are admitted only for the public homepage banner, the site
 * navigation and the public-site chrome, and require the global settings.manage
 * capability. They need no content-document read.
 * Content then has two authorization tiers, in this order, so the common case
 * costs no reads:
 *
 *   1. Site-wide publish authority covers the whole build, including one that names no
 *      documents at all. That is the scheduler's and the administrator's path.
 *   2. A desk-scoped grant must say which documents it is publishing, and every one of them
 *      must resolve to a desk the grant names. A build that names nothing is a site-wide
 *      act by definition, so a scoped caller cannot ask for one; a change the queue's own
 *      addressing rules would drop is refused rather than waved through unchecked.
 *
 * Read-only and complete before any queue row, audit append or dispatch, so a refusal here
 * changes no state.
 *
 * @returns {Promise<{allowed: boolean, reason: string|null, requireExactPendingChanges?: boolean}>}
 */
async function authorizePublishRequest(
  principal,
  changes,
  firestore,
  { requirePendingState = true, transaction = null } = {},
) {
  const requested = Array.isArray(changes) ? changes : [];
  const addressed = addressedPublishChanges(requested);
  const requestedSettings = requested.filter((change) => change?.collection === "cmsSettings");
  const addressedSettings = addressed.filter((change) => change.collection === "cmsSettings");
  if (requestedSettings.length !== addressedSettings.length) {
    return {
      allowed: false,
      reason: "a settings publish must address a public site setting",
    };
  }
  if (requestedSettings.length > 0 && !can(principal, "settings.manage", {})) {
    return {
      allowed: false,
      reason: "settings.manage is required to publish settings",
    };
  }

  const requestedContent = requested.filter((change) => change?.collection !== "cmsSettings");
  if (requestedContent.length === 0 && requestedSettings.length > 0) {
    return { allowed: true, reason: null };
  }
  if (can(principal, "content.publish", {})) {
    return { allowed: true, reason: null };
  }
  const addressedContent = addressed.filter((change) => change.collection !== "cmsSettings");
  if (requestedContent.length === 0) {
    return can(principal, "content.publish", {})
      ? { allowed: true, reason: null }
      : {
          allowed: false,
          reason: "content.publish is required for a site-wide build",
        };
  }
  if (addressedContent.length === 0 || addressedContent.length !== requestedContent.length) {
    return {
      allowed: false,
      reason: "a publish must address each document it publishes",
    };
  }

  for (const change of addressedContent) {
    const reference = firestore.collection(change.collection).doc(change.id);
    const snapshot = transaction ? await transaction.get(reference) : await reference.get();
    if (!snapshot.exists) {
      return {
        allowed: false,
        reason: `${change.collection}/${change.id} does not exist`,
      };
    }
    const stored = snapshot.data();
    const resource = {
      ownerId: stored?.createdBy,
      section: contentResourceSection({
        collection: change.collection,
        documentId: change.id,
        stored,
      }),
    };
    if (!can(principal, "content.publish", resource)) {
      return {
        allowed: false,
        reason: `${change.collection}/${change.id} is outside this grant's publish scope`,
      };
    }
    if (requirePendingState && !isPendingPublishChange(stored, change) && !isConfirmedPublishChange(stored, change)) {
      return {
        allowed: false,
        reason: `${change.collection}/${change.id} is not an exact pending publication`,
      };
    }
  }

  return { allowed: true, reason: null, requireExactPendingChanges: true };
}

function createCmsPublishHandler(deps = {}) {
  // `requireAdminFn` remains as a test seam for older unit callers. Production
  // resolves the full principal and authorizes the publish capability instead
  // of requiring an administrative role name.
  const requirePrincipalFn = deps.requirePrincipalFn ?? deps.requireAdminFn ?? requirePrincipal;
  const trustsLegacyAdminSeam = deps.requireAdminFn !== undefined && deps.requirePrincipalFn === undefined;
  const { log = logger } = deps;
  const tryRuntimePublicationFn = deps.tryRuntimePublicationFn ?? tryRuntimePublication;
  const enqueuePublishBuildFn = deps.enqueuePublishBuildFn ?? enqueuePublishBuild;
  const runtimeCandidateFn = deps.runtimeCandidateFn ?? runtimeCandidate;
  const assertBillingEnabledFn = deps.assertBillingEnabledFn ?? assertBillingEnabled;
  const currentPrincipalFn =
    deps.currentPrincipalFn ??
    (requirePrincipalFn === requirePrincipal ? requireCurrentPrincipalInTransaction : (_req, actor) => actor.principal);

  return async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    try {
      const user = await requirePrincipalFn(req);
      const firestore = deps.firestore ?? db;
      const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
      const currentPrincipalInTransaction = ({ transaction }) =>
        currentPrincipalFn(req, user, { firestore, transaction });
      const authorizePublishInTransaction = trustsLegacyAdminSeam
        ? null
        : async ({ transaction }) => {
            const principal = await currentPrincipalInTransaction({ transaction });
            const currentDecision = await authorizePublishRequest(principal, changes, firestore, {
              requirePendingState: req.body?.retry !== true,
              transaction,
            });
            if (!currentDecision.allowed) {
              throw Object.assign(new Error("Publish access required"), { status: 403 });
            }
            return principal;
          };
      if (Object.hasOwn(req.body ?? {}, "aggregateRetryQueueId")) {
        if (req.body.retry !== true || changes.length || req.body.runtimeFirst) {
          res.status(400).json({ error: "Retry one accepted site update without content changes." });
          return;
        }
        const result = await require("./lib/generic-context-retry").retryGenericPublicContext({
          firestore,
          actor: user,
          operationId: req.body.aggregateRetryQueueId,
          source: getClientIp(req),
          authorizeInTransactionFn: trustsLegacyAdminSeam ? null : currentPrincipalInTransaction,
        });
        res.status(200).json(result);
        return;
      }
      let decision = null;
      if (!trustsLegacyAdminSeam) {
        decision = await authorizePublishRequest(user.principal, changes, firestore, {
          requirePendingState: req.body?.retry !== true,
        });
        if (!decision.allowed) {
          log.warn("cmsPublish refused a publish", {
            uid: user.uid,
            reason: decision.reason,
          });
          res.status(403).json({ error: "Publish access required" });
          return;
        }
      }
      if (addressedPublishChanges(changes).some((change) => change.collection === "cmsSettings")) {
        res.status(409).json({
          code: "settings_publication_client_outdated",
          error: "Boardwalk was updated. Reload this page, then publish again.",
        });
        return;
      }
      const recordPublication = await require("./lib/no-build-record-retry").existingNoBuildRecordPublication({
        firestore,
        changes,
        retry: req.body?.retry === true,
        actor: user,
        baseVersion: req.body?.baseVersion,
        authorizeInTransactionFn: authorizePublishInTransaction,
      });
      if (recordPublication) {
        res.status(200).json(recordPublication);
        return;
      }
      const pagePublication = await existingNoBuildPagePublication({
        firestore,
        changes,
        retry: req.body?.retry === true,
        actor: user,
        baseVersion: req.body?.baseVersion,
        authorizeInTransactionFn: authorizePublishInTransaction,
      });
      if (pagePublication) {
        res.status(200).json(pagePublication);
        return;
      }
      const noBuild = await existingNoBuildPostPublication({
        firestore,
        changes,
        retry: req.body?.retry === true,
        actor: user,
        baseVersion: req.body?.baseVersion,
        buildDeps: deps,
        authorizeInTransactionFn: authorizePublishInTransaction,
      });
      if (noBuild) {
        res.status(200).json(noBuild);
        return;
      }
      if (addressedPublishChanges(changes).some((change) => change.collection === "cmsPosts")) {
        await runReadOnlyTransaction(firestore, (transaction) =>
          assertRequestedLibraryPublicationAvailable({ firestore, transaction, changes }),
        );
      }
      if (req.body?.retry === true) {
        await (deps.assertPublishReadyFn ?? assertPublishReady)({ firestore }, deps);
        await (deps.assertPublishedMediaSafeFn ?? assertPublishedMediaSafe)({ firestore });
        await refusePublicationRetry({
          firestore,
          actor: user,
          changes,
          baseVersion: req.body.baseVersion,
          authorizeInTransactionFn: authorizePublishInTransaction,
        });
      }
      let runtimeResult = null;
      if (req.body?.runtimeFirst === true) {
        if (runtimeCandidateFn(changes)) {
          await assertBillingEnabledFn(firestore);
        }
        runtimeResult = await tryRuntimePublicationFn(
          {
            firestore,
            actor: user,
            changes,
            source: getClientIp(req),
            authorizeInTransactionFn: authorizePublishInTransaction,
          },
          deps,
        );
        if (runtimeResult?.confirmed) {
          if (runtimeResult.existingQueueId) {
            res.status(200).json({
              success: true,
              queueId: runtimeResult.existingQueueId,
              dispatched: false,
              status: "pending",
              message: "Publish is public; an existing site build remains queued.",
              publicReceipt: runtimeResult.publicReceipt,
              existingBuild: true,
            });
            return;
          }
          res.status(200).json({
            success: true,
            queueId: null,
            dispatched: false,
            status: "runtime_confirmed",
            transport: "runtime",
            message: "Publish confirmed on the public site.",
            publicReceipt: runtimeResult.publicReceipt,
          });
          return;
        }
      }
      const result = await enqueuePublishBuildFn(
        {
          actor: user,
          changes,
          source: getClientIp(req),
          authorizeInTransactionFn: authorizePublishInTransaction,
        },
        deps,
      );
      res.status(200).json({
        ...result,
        ...(runtimeResult?.publicReceipt ? { publicReceipt: runtimeResult.publicReceipt } : {}),
      });
    } catch (err) {
      if (res.headersSent) return;
      const status = err?.status || (err?.code === "failed-precondition" ? 503 : 500);
      log.error("cmsPublish failed", err);
      const body = {
        error: err?.publicMessage || err?.message || "Failed to trigger publish",
        ...(err?.queueId ? { queueId: err.queueId } : {}),
        ...(err?.details?.code === "media_publication_unavailable" ? { code: err.details.code } : {}),
      };
      res.status(status).json(body);
    }
  };
}

const cmsPublish = cmsOnRequest({ cors: true }, createCmsPublishHandler());

module.exports = {
  cmsPublish,
  createCmsPublishHandler,
  assertPublishReady,
  authorizePublishRequest,
  reconcileStalePublishRows,
  enqueuePublishBuild,
  tryRuntimePublication,
};

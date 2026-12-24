"use strict";

const { refusePublicationRetry } = require("./publication-recovery");
const { samePublicationOwner } = require("./publication-runtime-owner");
const { fullBuildRetiredRefusal } = require("./build-free-refusal");

const WITHDRAWAL_REPAIR_MESSAGE =
  "Boardwalk could not finish removing this Post from the public site. Ask an administrator to finish the removal.";
const HOME_FALLBACK_WARNING =
  "Removal is taking the slower path; the story stays on Home until the full build finishes";
const HOME_WITHDRAWAL_WARNING =
  "Home may briefly show the previous card if the fast path is unavailable, until the full build finishes.";

// No runner can start a build that an older removal reserved. Record that on the
// operation, so the unfinished removal stays visible.
async function recordReservedWithdrawalRefusal({ firestore, operationId }) {
  await firestore
    .doc(`cmsPublishQueue/${operationId}`)
    .update({ homeFullBuildError: "home_withdrawal_full_build_enqueue_failed" });
  throw fullBuildRetiredRefusal(WITHDRAWAL_REPAIR_MESSAGE);
}

// The retry of a removal that still waits for its reserved build. It keeps the
// publication fences and names a changed removal before it refuses.
async function retryPostWithdrawalBuild(
  { firestore, operationId, actor, changes, baseVersion, authorizeInTransactionFn = null },
  deps = {},
) {
  await (deps.assertPublishReadyFn ?? require("../publish").assertPublishReady)({ firestore }, deps);
  await (deps.assertPublishedMediaSafeFn ?? require("./published-media-safety").assertPublishedMediaSafe)({
    firestore,
  });
  await refusePublicationRetry({
    firestore,
    actor,
    changes,
    baseVersion,
    message: WITHDRAWAL_REPAIR_MESSAGE,
    authorizeInTransactionFn,
    assertInTransactionFn: async ({ transaction, stored }) => {
      const original = (await transaction.get(firestore.doc(`cmsPublishQueue/${operationId}`))).data();
      const { state } = await require("./no-build-post-ownership").readNoBuildPostOwner({
        firestore,
        transaction,
        postId: changes[0].id,
      });
      const receipt = original?.homeFullBuild;
      if (
        receipt?.sourceOperationId !== operationId ||
        state?.operationId !== operationId ||
        state.visible !== false ||
        state.sourceVersion !== changes[0].sourceVersion ||
        !samePublicationOwner(state, receipt.runtime) ||
        (stored.publishBuildQueueId && stored.publishBuildQueueId !== receipt.queueId)
      ) {
        throw Object.assign(new Error("The Post removal changed. Reload its status before retrying."), { status: 409 });
      }
    },
  });
}

async function readPostWithdrawalPublication({ firestore, postId, sourceVersion }) {
  const { state } = await require("./no-build-post-ownership").readNoBuildPostOwner({ firestore, postId });
  if (
    state?.mode === "static" ||
    state?.visible !== false ||
    state?.postId !== postId ||
    state?.sourceVersion !== sourceVersion ||
    !/^[A-Za-z0-9]{20}$/.test(state?.operationId ?? "")
  )
    return null;
  const original = (await firestore.collection("cmsPublishQueue").doc(state.operationId).get()).data();
  const receipt = original?.homeFullBuild;
  if (receipt?.sourceOperationId !== state.operationId || !/^[A-Za-z0-9]{20}$/.test(receipt?.queueId ?? ""))
    return null;
  const queue = (await firestore.collection("cmsPublishQueue").doc(receipt.queueId).get()).data();
  if (
    !["serializer", "github"].includes(queue?.transport) ||
    queue.homeFullBuild?.sourceOperationId !== state.operationId ||
    !["reserved", "pending", "publishing", "failed", "cancelled", "superseded", "public_unconfirmed"].includes(
      queue.status,
    )
  )
    return null;
  return {
    queueId: receipt.queueId,
    queueStatus: queue.status,
    warning:
      receipt.reason === "post_withdrawal_safety"
        ? null
        : queue.homeFallback
          ? HOME_FALLBACK_WARNING
          : HOME_WITHDRAWAL_WARNING,
  };
}

async function warnFirstHomeFailure({ firestore, operationId, preparationFailed = false }) {
  const originalRef = firestore.doc(`cmsPublishQueue/${operationId}`);
  await firestore.runTransaction(async (transaction) => {
    const original = (await transaction.get(originalRef)).data();
    if (!original?.homeFullBuild || original.homeAffected !== true || original.noBuildPost?.visible !== false) return;
    const home = (await transaction.get(firestore.doc("cmsBackgroundOutputs/home"))).data();
    if (require("./post-background-outputs").lastGood(home) || (!preparationFailed && home?.status !== "failed"))
      return;
    const queueRef = firestore.doc(`cmsPublishQueue/${original.homeFullBuild.queueId}`);
    const queue = (await transaction.get(queueRef)).data();
    if (!queue || !["reserved", "pending", "publishing", "failed"].includes(queue.status)) return;
    const receipt = { schemaVersion: 1, warning: HOME_FALLBACK_WARNING, reason: "first_home_generation_failed" };
    transaction.update(originalRef, { homeFallback: receipt });
    transaction.update(queueRef, { homeFallback: receipt });
  });
}

module.exports = {
  recordReservedWithdrawalRefusal,
  retryPostWithdrawalBuild,
  readPostWithdrawalPublication,
  warnFirstHomeFailure,
  HOME_FALLBACK_WARNING,
  HOME_WITHDRAWAL_WARNING,
  WITHDRAWAL_REPAIR_MESSAGE,
};

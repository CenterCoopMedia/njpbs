"use strict";

const { can, canEditContent } = require("./rbac");
const { contentResourceSection } = require("./content-authorization");
const { addressedPublishChanges } = require("./publish-build-state");
const { DISABLED_MESSAGE, fullBuildRetiredRefusal } = require("./build-free-refusal");

function reject(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

// A retry names one exact public snapshot or its withdrawal. An owner that can
// carry it answers before this. The rest is refused with the first cause staff
// can act on: a stale version, missing authority, or no publication path.
async function refusePublicationRetry({
  firestore,
  actor,
  changes,
  baseVersion,
  message = DISABLED_MESSAGE,
  assertInTransactionFn = null,
  authorizeInTransactionFn = null,
}) {
  const addressed = addressedPublishChanges(changes);
  if (
    addressed.length !== 1 ||
    changes.length !== 1 ||
    !["cmsPages", "cmsPosts"].includes(addressed[0].collection) ||
    !Number.isSafeInteger(baseVersion) ||
    baseVersion < 1
  ) {
    reject(400, "Retry requires one exact content version.");
  }
  const change = addressed[0];
  const contentRef = firestore.collection(change.collection).doc(change.id);
  return firestore.runTransaction(async (transaction) => {
    const currentPrincipal = authorizeInTransactionFn
      ? await authorizeInTransactionFn({ firestore, transaction })
      : actor.principal;
    const snapshot = await transaction.get(contentRef);
    const stored = snapshot.exists ? snapshot.data() : null;
    const resource = {
      ownerId: stored?.createdBy,
      section: contentResourceSection({ collection: change.collection, documentId: change.id, stored }),
    };
    const withdrawal = change.operation === "withdraw";
    const allowed = withdrawal
      ? can(currentPrincipal, "content.unpublish", resource) || can(currentPrincipal, "content.delete", resource)
      : canEditContent(currentPrincipal, resource) || can(currentPrincipal, "content.publish", resource);
    if (!allowed) reject(403, "Publication access required.");
    const visible =
      stored?.publiclyVisible === true || (stored?.publiclyVisible === undefined && stored?.status === "published");
    if (
      !stored ||
      stored.deleted === true ||
      stored.version !== baseVersion ||
      stored.published?.sourceVersion !== change.sourceVersion ||
      visible === withdrawal
    ) {
      reject(409, "Publication changed. Reload its status before retrying.");
    }
    if (assertInTransactionFn) await assertInTransactionFn({ transaction, stored });
    throw fullBuildRetiredRefusal(message);
  });
}

module.exports = { refusePublicationRetry };

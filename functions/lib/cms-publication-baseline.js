"use strict";

const { timestampMillis } = require("./public-deployment");

const BASELINE_ACTOR = Object.freeze({
  uid: "system:publication-baseline",
  email: null,
});
const QUEUE_STATUSES = new Set([
  "reserved",
  "pending",
  "publishing",
  "success",
  "failed",
  "cancelled",
]);

class CmsPublicationBaselineError extends Error {
  constructor(message) {
    super(message);
    this.name = "CmsPublicationBaselineError";
  }
}

function baselineError(message) {
  throw new CmsPublicationBaselineError(message);
}

function projectExactQueue(snapshot, identity) {
  const { queueId, commitSha, returnPostId } = identity;
  if (!snapshot?.exists) return null;
  const queue = snapshot.data();
  if (
    !queue ||
    queue.transport !== "serializer" ||
    queue.triggeredBy !== BASELINE_ACTOR.uid ||
    queue.triggeredByEmail !== null ||
    queue.commitSha !== commitSha ||
    (Object.hasOwn(identity, "returnPostId") && (queue.noBuildStaticReturn?.postId ?? undefined) !== returnPostId) ||
    !Array.isArray(queue.changes) ||
    queue.changes.length !== 0 ||
    !QUEUE_STATUSES.has(queue.status) ||
    timestampMillis(queue.triggeredAt) === null
  ) {
    baselineError(`Publish queue ${queueId} belongs to another request`);
  }
  if (queue.noBuildStaticReturn) require("./no-build-post-static-return").projectStaticInput(queue.noBuildStaticReturn);
  return queue;
}

module.exports = {
  CmsPublicationBaselineError,
  projectExactQueue,
};

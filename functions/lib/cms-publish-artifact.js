"use strict";

const { addressedPublishChanges } = require("./publish-build-state");

function timestampParts(value) {
  if (
    !value ||
    !Number.isSafeInteger(value.seconds) ||
    value.seconds < 0 ||
    !Number.isSafeInteger(value.nanoseconds) ||
    value.nanoseconds < 0 ||
    value.nanoseconds > 999_999_999
  ) {
    return null;
  }
  return {
    seconds: value.seconds,
    nanoseconds: value.nanoseconds,
  };
}

function receiptTimestamp(value) {
  if (
    !value ||
    !Number.isSafeInteger(value.seconds) ||
    value.seconds < 0 ||
    !Number.isSafeInteger(value.nanoseconds) ||
    value.nanoseconds < 0 ||
    value.nanoseconds > 999_999_999
  ) {
    return null;
  }
  return { seconds: value.seconds, nanoseconds: value.nanoseconds };
}

function queueIncludesArtifact(queue, receipt) {
  const build = queue?.artifactBuild;
  const cutoff = receiptTimestamp(receipt?.cutoffAt);
  const expectedCutoff = timestampParts(build?.cutoffAt);
  if (
    !build ||
    !cutoff ||
    !expectedCutoff ||
    receipt?.buildBatchId !== build.buildBatchId ||
    receipt?.generation !== build.generation ||
    receipt?.commitSha !== build.commitSha ||
    cutoff.seconds !== expectedCutoff.seconds ||
    cutoff.nanoseconds !== expectedCutoff.nanoseconds ||
    !Array.isArray(receipt?.families)
  ) {
    return false;
  }

  const versionsByCollection = new Map();
  for (const collection of ["cmsPages", "cmsPosts", "cmsSettings"]) {
    const family = receipt.families.find(
      (candidate) => candidate?.collection === collection && candidate.complete === true,
    );
    if (!family || !Array.isArray(family.artifacts)) return false;
    const versions = new Map();
    for (const artifact of family.artifacts) {
      if (
        !artifact ||
        typeof artifact.documentId !== "string" ||
        !Number.isSafeInteger(artifact.sourceVersion) ||
        versions.has(artifact.documentId)
      ) {
        return false;
      }
      versions.set(artifact.documentId, artifact.sourceVersion);
    }
    versionsByCollection.set(collection, versions);
  }

  const requested = Array.isArray(queue.changes) ? queue.changes : [];
  const addressed = addressedPublishChanges(requested);
  if (addressed.length !== requested.length) return false;
  return addressed.every((change) =>
    change.operation === "withdraw"
      ? !versionsByCollection.get(change.collection).has(change.id)
      : versionsByCollection.get(change.collection)?.get(change.id) === change.sourceVersion,
  );
}

module.exports = {
  queueIncludesArtifact,
  timestampParts,
};

"use strict";
// The approval write for one reporting release: the immutable revision, the release head and the
// refresh job capture. Staff approval (functions/datasets.js) and plugin publication
// (functions/lib/plugin-connections.js) both write through it, so the Data Hub checks in
// captureDatasetRefresh run for both.
const { createHash } = require("node:crypto");
const { captureDatasetRefresh } = require("./dataset-refresh");
const { DatasetError, validateDatasetRelease } = require("./datasets");

const hash = (value) => createHash("sha256").update(value).digest("hex");
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
const fingerprint = (value) => hash(JSON.stringify(canonical(value)));
const fail = (message, status = 400) => {
  throw new DatasetError(message, status);
};

/** Returns the refresh capture; the caller sets its dataset fields and calls refresh.write(). */
async function writeApprovedRelease({
  firestore,
  transaction,
  datasetRef,
  release,
  releaseId,
  expectedUseCount,
  requestId,
  approval,
}) {
  validateDatasetRelease(release, { complete: true });
  // /api/v1/datasets/<id>/latest.* names the latest release, so no release takes that ID.
  if (releaseId === "latest") fail("A dataset release cannot use the ID latest.", 400);
  const releaseRef = datasetRef.collection("releases").doc(releaseId);
  const prior = (await transaction.get(releaseRef)).data();
  if (release.changeKind === "new_release" && prior) fail("This reporting release already exists.", 409);
  if (release.changeKind === "correction" && !prior) fail("The reporting release is unavailable.", 409);
  const revision = (prior?.approvedRevision ?? 0) + 1;
  const digest = fingerprint(release);
  const refresh = await captureDatasetRefresh({
    firestore,
    transaction,
    datasetId: datasetRef.id,
    action: release.changeKind,
    releaseId: releaseRef.id,
    revision,
    approvedDigest: digest,
    expectedUseCount,
    requestId,
    release,
  });
  transaction.create(releaseRef.collection("revisions").doc(String(revision)), {
    release,
    datasetId: datasetRef.id,
    releaseId: releaseRef.id,
    revision,
    digest,
    ...approval,
  });
  transaction.set(releaseRef, {
    approvedRevision: revision,
    approvedDigest: digest,
    period: release.period,
    releasedOn: release.releasedOn,
    label: release.label,
  });
  return { refresh, releaseRef, revision, digest };
}

module.exports = { fingerprint, writeApprovedRelease };

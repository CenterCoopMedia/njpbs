"use strict";
const { isDatasetDownloadRequest, datasetReleaseDownloadable } = require("./dataset-downloads");
const { readApprovedDatasetProjection } = require("./dataset-dependencies");

/**
 * The approved projection a public download serves (#1179), or why it serves none.
 * - "missing" (404): no such dataset, release or approved revision, or a revision that is not the current one.
 * - "gone" (410): the dataset is archived, or the release lacks export rights or a license.
 * Reads at most three documents: the dataset, the release head and its approved revision.
 */
async function readDatasetDownload({ firestore, request }) {
  if (!isDatasetDownloadRequest(request)) throw Object.assign(new Error("Invalid dataset download request"), { invalidRequest: true });
  const read = new Map();
  // readApprovedDatasetProjection reads the same documents again; each is fetched once.
  const transaction = { get: ref => {
    if (!read.has(ref.path)) read.set(ref.path, ref.get());
    return read.get(ref.path);
  } };
  const datasetRef = firestore.doc(`cmsDatasets/${request.datasetId}`);
  const record = (await transaction.get(datasetRef)).data();
  if (!record) return { kind: "missing" };
  if (record.archived) return { kind: "gone" };
  const releaseId = request.releaseId ?? record.approvedReleaseId;
  if (typeof releaseId !== "string") return { kind: "missing" };
  const head = (await transaction.get(datasetRef.collection("releases").doc(releaseId))).data();
  if (!Number.isSafeInteger(head?.approvedRevision) || head.approvedRevision < 1) return { kind: "missing" };
  if (request.revision !== null && request.revision !== head.approvedRevision) return { kind: "missing" };
  // A revision that fails its digest is a fault (503 from the caller), not a missing file.
  const projection = await readApprovedDatasetProjection({ firestore, transaction, datasetId: request.datasetId,
    version: { mode: "pinned", releaseId } });
  if (!datasetReleaseDownloadable(projection.release.reuse)) return { kind: "gone" };
  return { kind: "download", projection };
}

module.exports = { readDatasetDownload };

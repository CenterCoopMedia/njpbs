"use strict";
const { isDatasetDownloadRequest, datasetDownloadBeforeUse, datasetReleaseDownloadable } = require("./datasets");
const { readApprovedDatasetProjection, approvedRevisionProjection } = require("./dataset-dependencies");

/**
 * The approved projection a public download serves (#1179), or why it serves none.
 * - "missing" (404): no such dataset, release or approved revision.
 * - "gone" (410): the dataset is archived, or the release's current revision or the named one has denied export
 *   rights. A revision with unknown export rights or no license is also "gone" until a published figure shows it:
 *   someone without the publisher right may have approved it, and another revision on a page does not change that.
 * An earlier approved revision stays available, because published figures link it until their refresh republishes them.
 * Reads three documents (the dataset, the release head and its approved revision), and a fourth for an earlier revision.
 * A revision that opens only through a figure can add one read for each: its uses.
 */
async function readDatasetDownload({ firestore, request }) {
  if (!isDatasetDownloadRequest(request))
    throw Object.assign(new Error("Invalid dataset download request"), { invalidRequest: true });
  const read = new Map();
  // readApprovedDatasetProjection reads the same documents again; each is fetched once.
  const transaction = {
    get: (ref) => {
      if (!read.has(ref.path)) read.set(ref.path, ref.get());
      return read.get(ref.path);
    },
  };
  const datasetRef = firestore.doc(`cmsDatasets/${request.datasetId}`);
  const record = (await transaction.get(datasetRef)).data();
  if (!record) return { kind: "missing" };
  if (record.archived) return { kind: "gone" };
  const releaseId = request.releaseId ?? record.approvedReleaseId;
  if (typeof releaseId !== "string") return { kind: "missing" };
  const releaseRef = datasetRef.collection("releases").doc(releaseId);
  const head = (await transaction.get(releaseRef)).data();
  if (!Number.isSafeInteger(head?.approvedRevision) || head.approvedRevision < 1) return { kind: "missing" };
  if (request.revision !== null && request.revision > head.approvedRevision) return { kind: "missing" };
  // A revision that fails its digest is a fault (503 from the caller), not a missing file.
  const current = await readApprovedDatasetProjection({
    firestore,
    transaction,
    datasetId: request.datasetId,
    version: { mode: "pinned", releaseId },
  });
  // The current revision decides withdrawal, so a correction that denies export rights withdraws every revision.
  const open = async ({ release, revision }) => {
    if (!datasetReleaseDownloadable(release.reuse)) return false;
    if (datasetDownloadBeforeUse(release.reuse)) return true;
    if (!(record.publishedUseCount > 0)) return false;
    // An approval that updates published figures marks the revision, before the pages have it.
    const stored = (await transaction.get(releaseRef.collection("revisions").doc(String(revision)))).data();
    if (stored?.shownPublicly === true) return true;
    const uses = await firestore
      .collection("cmsDatasetUses")
      .where("datasetId", "==", request.datasetId)
      .where("releaseId", "==", releaseId)
      .where("revision", "==", revision)
      .limit(1)
      .get();
    return !uses.empty;
  };
  if (!(await open(current))) return { kind: "gone" };
  if (request.revision === null || request.revision === current.revision)
    return { kind: "download", projection: current };
  const stored = (await transaction.get(releaseRef.collection("revisions").doc(String(request.revision)))).data();
  if (!stored) return { kind: "missing" };
  const earlier = approvedRevisionProjection(stored, {
    datasetId: request.datasetId,
    releaseId,
    revision: request.revision,
  });
  return (await open(earlier)) ? { kind: "download", projection: earlier } : { kind: "gone" };
}

module.exports = { readDatasetDownload };

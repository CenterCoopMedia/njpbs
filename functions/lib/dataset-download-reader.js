"use strict";
const {
  DatasetError,
  MAX_LISTED_DATASETS,
  datasetDownloadBeforeUse,
  datasetListEntry,
  datasetReleaseDownloadable,
  isDatasetDownloadRequest,
} = require("./datasets");
const { readApprovedDatasetProjection, approvedRevisionProjection } = require("./dataset-dependencies");

/** A measure keeps its public fields in `release`, a table beside its ids. */
const publicRelease = (projection) => (projection.kind === "table" ? projection : projection.release);

/**
 * True when readers may see this approved revision: its license opens it at approval, or a published figure shows it.
 * `record` is the dataset's document.
 */
async function revisionIsPublic({ firestore, transaction, record, projection }) {
  const { datasetId, releaseId, revision } = projection;
  if (datasetDownloadBeforeUse(publicRelease(projection).reuse)) return true;
  if (!(record.publishedUseCount > 0)) return false;
  // An approval that updates published figures marks the revision, before the pages have it.
  const stored = (
    await transaction.get(
      firestore
        .doc(`cmsDatasets/${datasetId}`)
        .collection("releases")
        .doc(releaseId)
        .collection("revisions")
        .doc(String(revision)),
    )
  ).data();
  if (stored?.shownPublicly === true) return true;
  const uses = await firestore
    .collection("cmsDatasetUses")
    .where("datasetId", "==", datasetId)
    .where("releaseId", "==", releaseId)
    .where("revision", "==", revision)
    .limit(1)
    .get();
  return !uses.empty;
}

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
    tables: true,
  });
  const open = async (projection) =>
    datasetReleaseDownloadable(publicRelease(projection).reuse) &&
    revisionIsPublic({ firestore, transaction, record, projection });
  if (request.revision === null || request.revision === current.revision)
    return (await open(current)) ? { kind: "download", projection: current } : { kind: "gone" };
  // A correction that denies export rights withdraws every revision. Otherwise each revision has its own rights.
  if (!datasetReleaseDownloadable(publicRelease(current).reuse)) return { kind: "gone" };
  const stored = (await transaction.get(releaseRef.collection("revisions").doc(String(request.revision)))).data();
  if (!stored) return { kind: "missing" };
  const earlier = approvedRevisionProjection(stored, {
    datasetId: request.datasetId,
    releaseId,
    revision: request.revision,
  });
  return (await open(earlier)) ? { kind: "download", projection: earlier } : { kind: "gone" };
}

/**
 * The datasets that a published page uses and whose latest release has a public file, by title. A dataset that is
 * approved but on no page is not named here, so the list does not announce work before its publication. One dataset that
 * cannot be read is left out and logged. Reads three documents for each dataset, one more
 * for a dataset that opens only through a figure, and one for each query.
 */
async function readDatasetList({ firestore, log = console }) {
  const rows = await firestore
    .collection("cmsDatasets")
    .where("publishedUseCount", ">", 0)
    .limit(MAX_LISTED_DATASETS + 1)
    .get();
  if (rows.size > MAX_LISTED_DATASETS) log.error("The public dataset list is full", { limit: MAX_LISTED_DATASETS });
  const entries = await Promise.all(
    rows.docs.slice(0, MAX_LISTED_DATASETS).map(async ({ id }) => {
      try {
        const request = { datasetId: id, releaseId: null, revision: null, format: "json" };
        const reply = await readDatasetDownload({ firestore, request });
        return reply.kind === "download" ? datasetListEntry(id, publicRelease(reply.projection)) : null;
      } catch (error) {
        // A DatasetError means one damaged record. Any other error means that the store did not answer.
        if (!(error instanceof DatasetError)) throw error;
        log.error("A dataset is missing from the public list", { datasetId: id, errorMessage: error.message });
        return null;
      }
    }),
  );
  const datasets = entries.filter(Boolean);
  return { datasets: datasets.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id)) };
}

module.exports = { revisionIsPublic, readDatasetDownload, readDatasetList };

"use strict";
const { createHash } = require("node:crypto");
const {
  validDatasetId,
  validateAnyDatasetRelease,
  isTableRelease,
  publicTableRelease,
  DatasetError,
} = require("./datasets");
const { isDataFigureData } = require("./data-figure");
const { isDatasetFigures, createDatasetFigureResolver, renderDatasetFigure } = require("./dataset-figures");
const { visibleLayoutBlocks } = require("./content-layout");
const { figureSelections } = require("./scroll-story");
const { hubReleaseFigure, hubReleaseProblem, hubReleaseRepeated } = require("./data-hub-releases");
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
const digest = (value) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
const fail = (message) => {
  throw new DatasetError(message, 409);
};
function figureBlocks(snapshot) {
  const blocks = snapshot?.blocks ?? [];
  if (!Array.isArray(blocks)) fail("Data figure blocks must use an array.");
  return visibleLayoutBlocks(blocks).flatMap(figureSelections);
}
/** `measure: false` leaves out the size of the written figures, which takes most of the time (#2220). */
function validateFrozenDatasetFigures(snapshot, { complete = true, measure = true } = {}) {
  const blocks = figureBlocks(snapshot).filter((block) => complete || isDataFigureData(block.data, true));
  const figures = snapshot?.datasetFigures;
  if (figures === undefined && !blocks.length) return;
  if (!isDatasetFigures(figures) || figures.figures.length !== blocks.length)
    fail("The frozen data figures are invalid.");
  const resolve = createDatasetFigureResolver(figures);
  // The public Hub shows each figure once, and each release must hold what its figure needs.
  if (snapshot.blocks?.some((block) => block.type === "data_hub_section")) {
    const shown = new Set();
    for (const block of blocks) {
      const release = resolve(block.id, block.data)?.release;
      const figure = release && hubReleaseFigure(release);
      if (!figure) continue;
      if (shown.has(figure)) fail(hubReleaseRepeated(figure));
      shown.add(figure);
      const problem = hubReleaseProblem(release);
      if (problem) fail(problem);
    }
  }
  let htmlBytes = 0;
  for (const block of blocks) {
    if (!isDataFigureData(block.data, true)) fail("Select an approved dataset for each data figure.");
    const binding = figures.figures.find(
      (item) => item.blockId === block.id && item.datasetId === block.data.datasetId,
    );
    if (!binding || (!binding.withdrawn && !resolve(block.id, block.data)))
      fail("The frozen data figure does not match its block.");
    if (!measure) continue;
    htmlBytes += Buffer.byteLength(renderDatasetFigure(block.id, block.data, resolve(block.id, block.data)));
    if (htmlBytes > 256 * 1024)
      fail(
        "The rendered data figures exceed 256 KiB. Use fewer figures, shorter source notes or a table with fewer columns.",
      );
  }
}
/** Most readers show one measure, so only a reader that asks for `tables` gets a table. */
async function readApprovedDatasetRelease({
  firestore,
  transaction,
  datasetId,
  version,
  record: existing,
  tables = false,
}) {
  if (!validDatasetId(datasetId) || !isDataFigureData({ datasetId, version, display: "expanded" }, true))
    fail("Select an approved dataset release.");
  const ref = firestore.doc(`cmsDatasets/${datasetId}`);
  const record = existing ?? (await transaction.get(ref)).data();
  if (!record || record.archived) fail("This dataset is unavailable or archived.");
  const releaseId = version.mode === "pinned" ? version.releaseId : record.approvedReleaseId;
  if (!validDatasetId(releaseId)) fail("This dataset has no approved release.");
  const releaseRef = ref.collection("releases").doc(releaseId);
  const head = (await transaction.get(releaseRef)).data();
  if (!Number.isSafeInteger(head?.approvedRevision) || head.approvedRevision < 1)
    fail("This dataset release is not approved.");
  const approved = (
    await transaction.get(releaseRef.collection("revisions").doc(String(head.approvedRevision)))
  ).data();
  if (approved?.digest !== head.approvedDigest) fail("This approved dataset release needs repair.");
  const checked = approvedRevision(approved, { datasetId, releaseId, revision: head.approvedRevision });
  if (!tables && isTableRelease(checked.release)) fail("This dataset is a table. Choose a dataset with one measure.");
  return checked;
}
/** One stored approved revision, checked against its ids and digest. */
function approvedRevision(approved, { datasetId, releaseId, revision }) {
  if (
    !approved ||
    approved.datasetId !== datasetId ||
    approved.releaseId !== releaseId ||
    approved.revision !== revision ||
    digest(approved.release) !== approved.digest
  )
    fail("This approved dataset release needs repair.");
  validateAnyDatasetRelease(approved.release, { complete: true });
  return {
    datasetId,
    releaseId,
    revision: approved.revision,
    digest: approved.digest,
    approvedAt: approved.approvedAt,
    release: approved.release,
  };
}
/** The public projection of an approved revision: no permission evidence and no review date. The next release date is public. */
function publicProjection(approved) {
  if (isTableRelease(approved.release)) return publicTableRelease(approved);
  const release = { ...approved.release };
  delete release.nextReviewOn;
  if (!release.nextReleaseOn) delete release.nextReleaseOn;
  const reuse = approved.release.reuse;
  return {
    ...approved,
    release: {
      ...release,
      reuse: {
        display: reuse.display,
        exports: reuse.exports,
        note: reuse.note,
        ...(reuse.license === undefined ? {} : { license: reuse.license }),
      },
    },
  };
}
function approvedRevisionProjection(approved, ids) {
  return publicProjection(approvedRevision(approved, ids));
}
async function readApprovedDatasetProjection(input) {
  return publicProjection(await readApprovedDatasetRelease(input));
}
async function resolveDatasetFiguresInTransaction({ firestore, transaction, snapshot, complete = true }) {
  const blocks = figureBlocks(snapshot).filter((block) => complete || isDataFigureData(block.data, true));
  if (!blocks.length) return snapshot;
  if (blocks.length > 200) fail("Use at most 200 data figures.");
  const resolved = new Map();
  const figures = [];
  for (const block of blocks) {
    if (!isDataFigureData(block.data, true)) fail("Select an approved dataset for each data figure.");
    const step = !snapshot.blocks.some(({ id }) => id === block.id);
    const lookup = `${step}:${block.data.datasetId}:${JSON.stringify(block.data.version)}`;
    if (!resolved.has(lookup))
      resolved.set(
        lookup,
        await readApprovedDatasetProjection({
          firestore,
          transaction,
          datasetId: block.data.datasetId,
          version: block.data.version,
          // A data figure can be a table with a search. A step of a story has no room for one.
          tables: !step,
        }),
      );
    const projection = resolved.get(lookup);
    figures.push({
      blockId: block.id,
      datasetId: projection.datasetId,
      releaseId: projection.releaseId,
      revision: projection.revision,
      digest: projection.digest,
    });
  }
  const releases = [
    ...new Map(
      [...resolved.values()].map((release) => [
        `${release.datasetId}/${release.releaseId}/${release.revision}/${release.digest}`,
        release,
      ]),
    ).values(),
  ].sort((a, b) => `${a.datasetId}/${a.releaseId}`.localeCompare(`${b.datasetId}/${b.releaseId}`));
  const next = {
    ...snapshot,
    datasetFigures: { figures: figures.sort((a, b) => a.blockId.localeCompare(b.blockId)), releases },
  };
  validateFrozenDatasetFigures(next, { complete });
  return next;
}
module.exports = {
  digest,
  figureBlocks,
  validateFrozenDatasetFigures,
  publicProjection,
  readApprovedDatasetProjection,
  approvedRevisionProjection,
  readApprovedDatasetRelease,
  resolveDatasetFiguresInTransaction,
};

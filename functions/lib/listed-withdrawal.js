"use strict";

// Ordinary Page links in these families still go to the withdrawn route,
// which returns 410. Home, search and sitemap can carry Page material.
const pageIndependentOutputs = new Set(["listings", "authors", "feed", "contentApi", "programs", "events", "videoCatalog"]);

// A withdrawal of a record that no output ever listed records which earlier revision still fences
// them. It counts only while it is the newest withdrawal, so any later one fences every output.
function listedWithdrawalRevision(state) {
  const revision = state?.withdrawalRevision ?? 0, unlisted = state?.unlistedWithdrawal;
  return unlisted?.revision === revision && Number.isSafeInteger(unlisted.listedRevision) &&
    unlisted.listedRevision >= 0 && unlisted.listedRevision < revision ? unlisted.listedRevision : revision;
}

function validWithdrawalRevisions(state) {
  const { withdrawalRevision = 0, postWithdrawalRevision = 0, recordWithdrawalRevision = 0 } = state;
  const pageWithdrawalRevision = state.pageWithdrawalRevision ?? 0;
  return [withdrawalRevision, postWithdrawalRevision, recordWithdrawalRevision, pageWithdrawalRevision]
    .every(value => Number.isSafeInteger(value) && value >= 0) &&
    postWithdrawalRevision + recordWithdrawalRevision + pageWithdrawalRevision <= withdrawalRevision;
}

function outputWithdrawalDelta(context, receipt, output) {
  if (!validWithdrawalRevisions(context) || !validWithdrawalRevisions(receipt)) return null;
  const before = receipt.withdrawalRevision ?? 0;
  const delta = (context.withdrawalRevision ?? 0) - before;
  if (delta < 0) return null;
  if (!pageIndependentOutputs.has(output) || !context.pageWithdrawalRevision) return delta;
  // Older renderer receipts can omit the counter, even if their input was
  // read after the first scoped withdrawal. Only pre-scope receipts imply zero.
  const first = context.firstPageWithdrawalRevision;
  const predatesScope = Number.isSafeInteger(first) && first > before && first <= context.withdrawalRevision;
  const priorPages = receipt.pageWithdrawalRevision ?? (predatesScope ? 0 : null);
  if (priorPages === null) return delta;
  const pages = context.pageWithdrawalRevision - priorPages;
  return pages >= 0 && pages <= delta ? delta - pages : null;
}

function withdrawalsCover(context, receipt, output, counter) {
  const delta = outputWithdrawalDelta(context, receipt, output);
  return delta !== null && delta > 0 && delta === (context[counter] ?? 0) - (receipt[counter] ?? 0);
}

const postWithdrawalsCover = (context, receipt, output) => withdrawalsCover(context, receipt, output, "postWithdrawalRevision");
const recordWithdrawalsCover = (context, receipt, output) => withdrawalsCover(context, receipt, output, "recordWithdrawalRevision");

function outputWithdrawalPending(context, receipt, output) {
  const before = receipt.withdrawalRevision ?? 0;
  return before > context.withdrawalRevision ||
    (before < (context.listedWithdrawalRevision ?? listedWithdrawalRevision(context)) && outputWithdrawalDelta(context, receipt, output) !== 0);
}

function requiredPostWithdrawalRevision(context, receipt, output) {
  if (!postWithdrawalsCover(context, receipt, output)) return null;
  const latest = context.latestPostWithdrawal;
  // A Page can advance the global revision while the verified Post catalog
  // already covers every withdrawn Post. An older writer leaves no matching proof.
  return Number.isSafeInteger(latest?.revision) && latest.count === context.postWithdrawalRevision &&
    latest.revision > (receipt.withdrawalRevision ?? 0) && latest.revision <= context.withdrawalRevision
    ? latest.revision : context.withdrawalRevision;
}

module.exports = { listedWithdrawalRevision, validWithdrawalRevisions, outputWithdrawalDelta, outputWithdrawalPending,
  postWithdrawalsCover, recordWithdrawalsCover, requiredPostWithdrawalRevision };

"use strict";

// A withdrawal of a record that no output ever listed records which earlier revision still fences
// them. It counts only while it is the newest withdrawal, so any later one fences every output.
function listedWithdrawalRevision(state) {
  const revision = state?.withdrawalRevision ?? 0, unlisted = state?.unlistedWithdrawal;
  return unlisted?.revision === revision && Number.isSafeInteger(unlisted.listedRevision) &&
    unlisted.listedRevision >= 0 && unlisted.listedRevision < revision ? unlisted.listedRevision : revision;
}

function withdrawalsCover(context, receipt, counter) {
  const current = context.withdrawalRevision ?? 0, before = receipt.withdrawalRevision ?? 0;
  const currentCount = context[counter] ?? 0, beforeCount = receipt[counter] ?? 0;
  return [current, before, currentCount, beforeCount].every(value => Number.isSafeInteger(value) && value >= 0) &&
    currentCount <= current && beforeCount <= before && current > before && current - before === currentCount - beforeCount;
}

const postWithdrawalsCover = (context, receipt) => withdrawalsCover(context, receipt, "postWithdrawalRevision");
const recordWithdrawalsCover = (context, receipt) => withdrawalsCover(context, receipt, "recordWithdrawalRevision");

module.exports = { listedWithdrawalRevision, postWithdrawalsCover, recordWithdrawalsCover };

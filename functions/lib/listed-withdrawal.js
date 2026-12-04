"use strict";

// A withdrawal of a record that no output ever listed records which earlier revision still fences
// them. It counts only while it is the newest withdrawal, so any later one fences every output.
function listedWithdrawalRevision(state) {
  const revision = state?.withdrawalRevision ?? 0, unlisted = state?.unlistedWithdrawal;
  return unlisted?.revision === revision && Number.isSafeInteger(unlisted.listedRevision) &&
    unlisted.listedRevision >= 0 && unlisted.listedRevision < revision ? unlisted.listedRevision : revision;
}

function postWithdrawalsCover(context, receipt) {
  const current = context.withdrawalRevision ?? 0, before = receipt.withdrawalRevision ?? 0;
  const currentPosts = context.postWithdrawalRevision ?? 0, beforePosts = receipt.postWithdrawalRevision ?? 0;
  return [current, before, currentPosts, beforePosts].every(value => Number.isSafeInteger(value) && value >= 0) &&
    currentPosts <= current && beforePosts <= before && current > before && current - before === currentPosts - beforePosts;
}

module.exports = { listedWithdrawalRevision, postWithdrawalsCover };

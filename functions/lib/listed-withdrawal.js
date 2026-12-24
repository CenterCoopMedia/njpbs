"use strict";

// Ordinary Page links in these families still go to the withdrawn route,
// which returns 410. Home, search and sitemap can carry Page material.
const pageIndependentOutputs = new Set([
  "listings",
  "authors",
  "feed",
  "contentApi",
  "programs",
  "events",
  "videoCatalog",
]);

// A withdrawal of a record that no output ever listed records which earlier revision still fences
// them. It counts only while it is the newest withdrawal, so any later one fences every output.
function listedWithdrawalRevision(state) {
  const revision = state?.withdrawalRevision ?? 0,
    unlisted = state?.unlistedWithdrawal;
  return unlisted?.revision === revision &&
    Number.isSafeInteger(unlisted.listedRevision) &&
    unlisted.listedRevision >= 0 &&
    unlisted.listedRevision < revision
    ? unlisted.listedRevision
    : revision;
}

function validWithdrawalRevisions(state) {
  const { withdrawalRevision = 0, postWithdrawalRevision = 0, recordWithdrawalRevision = 0 } = state;
  const pageWithdrawalRevision = state.pageWithdrawalRevision ?? 0;
  return (
    [withdrawalRevision, postWithdrawalRevision, recordWithdrawalRevision, pageWithdrawalRevision].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ) && postWithdrawalRevision + recordWithdrawalRevision + pageWithdrawalRevision <= withdrawalRevision
  );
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

const postWithdrawalsCover = (context, receipt, output) =>
  withdrawalsCover(context, receipt, output, "postWithdrawalRevision");
const recordWithdrawalsCover = (context, receipt, output) =>
  withdrawalsCover(context, receipt, output, "recordWithdrawalRevision");

function outputWithdrawalPending(context, receipt, output) {
  const before = receipt.withdrawalRevision ?? 0;
  return (
    before > context.withdrawalRevision ||
    (before < (context.listedWithdrawalRevision ?? listedWithdrawalRevision(context)) &&
      outputWithdrawalDelta(context, receipt, output) !== 0)
  );
}

function requiredPostWithdrawalRevision(context, receipt, output) {
  if (!postWithdrawalsCover(context, receipt, output)) return null;
  const latest = context.latestPostWithdrawal;
  // A Page can advance the global revision while the verified Post catalog
  // already covers every withdrawn Post. An older writer leaves no matching proof.
  return Number.isSafeInteger(latest?.revision) &&
    latest.count === context.postWithdrawalRevision &&
    latest.revision > (receipt.withdrawalRevision ?? 0) &&
    latest.revision <= context.withdrawalRevision
    ? latest.revision
    : context.withdrawalRevision;
}

// The Worker can match these outputs against the withdrawn addresses. Both
// search indexes ("meaningSearch") carry source paths for that match, because
// they can copy text under other addresses. Home has its own serving rule.
const addressedOutputs = new Set([
  "listings",
  "authors",
  "feed",
  "contentApi",
  "sitemap",
  "programs",
  "events",
  "videoCatalog",
  "meaningSearch",
]);

// These outputs show a Program or an Event as an entry with its own address.
const recordOutputs = new Set(["feed", "contentApi", "sitemap", "programs", "events", "meaningSearch"]);

// The lists of Posts can link to a Program or an Event, and never show one as an entry. As with a Page, the
// link stays until the next build, and its address answers 410. So nothing must be removed from these lists.
const postListOutputs = new Set(["listings", "authors"]);

/** The addresses of every withdrawal since the receipt, or null when one of
 * them has none recorded. Page-independent outputs leave Page links in place.
 * `reader.recordReaderSha` is the release of a Worker that can remove a Program or an Event.
 * `reader.removesLinks` tells that the Worker can remove the links to the outside address of a Page. */
function declaredWithdrawals(context, receipt, output, { recordReaderSha = undefined, removesLinks = false } = {}) {
  if (!addressedOutputs.has(output)) return null;
  const before = receipt.withdrawalRevision ?? 0,
    current = context.withdrawalRevision ?? 0;
  if (
    !Number.isSafeInteger(before) ||
    !Number.isSafeInteger(current) ||
    current <= before ||
    !Array.isArray(context.recentWithdrawals)
  )
    return null;
  const entries = new Map(context.recentWithdrawals.map((entry) => [entry?.revision, entry]));
  const posts = [],
    pages = [],
    links = [];
  for (let revision = before + 1; revision <= current; revision++) {
    const entry = entries.get(revision);
    if (typeof entry?.postId === "string" && Array.isArray(entry.slugs) && entry.slugs.length) {
      posts.push({ postId: entry.postId, slugs: entry.slugs });
    } else if (Array.isArray(entry?.paths) && entry.paths.length) {
      if (!pageIndependentOutputs.has(output)) pages.push(...entry.paths);
    } else if (Array.isArray(entry?.recordPaths) && entry.recordPaths.length) {
      if (!recordReaderSha) return null;
      if (postListOutputs.has(output)) continue;
      if (!recordOutputs.has(output)) return null;
      // The index of an earlier release can hold the text of a record card under a Post address.
      if (output === "meaningSearch" && receipt.rendererSha !== recordReaderSha) return null;
      pages.push(...entry.recordPaths);
    } else if (Array.isArray(entry?.linkPaths) && Array.isArray(entry.links) && entry.links.length) {
      // Any output can link to the outside address, also one without Pages.
      if (!removesLinks) return null;
      if (!pageIndependentOutputs.has(output)) pages.push(...entry.linkPaths);
      links.push(...entry.links);
    } else return null;
  }
  return { revision: current, posts, pages, ...(links.length ? { links } : {}) };
}

module.exports = {
  listedWithdrawalRevision,
  validWithdrawalRevisions,
  outputWithdrawalDelta,
  outputWithdrawalPending,
  postWithdrawalsCover,
  recordWithdrawalsCover,
  requiredPostWithdrawalRevision,
  declaredWithdrawals,
};

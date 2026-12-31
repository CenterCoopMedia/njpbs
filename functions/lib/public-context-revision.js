"use strict";

const { createHash } = require("node:crypto");
const { FieldValue, Transaction } = require("firebase-admin/firestore");
const { listedWithdrawalRevision } = require("./listed-withdrawal");

// One identity for every admitted public dependency, updated with its owning
// transaction. Draft-only writes never advance it. Recovery reads one document.
const PUBLIC_CONTEXT_PATH = "system/publicDeployment/contexts/public";
// The public addresses of the latest withdrawals. An aggregate that predates
// them can be served without them until it is regenerated (#1097). A
// withdrawal without addresses, or an older one, keeps the regeneration fence.
const RECENT_WITHDRAWALS = 20;
function recentWithdrawals(state) {
  return Array.isArray(state?.recentWithdrawals) ? state.recentWithdrawals : [];
}
function bumpPublicContextRevision(
  transaction,
  firestore,
  {
    withdrawal = false,
    postWithdrawal = undefined,
    recordWithdrawal = undefined,
    recordPublication = undefined,
    pageWithdrawal = undefined,
    linkWithdrawal = undefined,
    unlistedWithdrawal = undefined,
    homePublication = false,
    settingsPublication = false,
    withdrawnAddresses = undefined,
  } = {},
) {
  const removal = postWithdrawal ?? pageWithdrawal ?? recordWithdrawal ?? linkWithdrawal;
  transaction.set(
    firestore.doc(PUBLIC_CONTEXT_PATH),
    {
      schemaVersion: 1,
      revision: FieldValue.increment(1),
      changedAt: FieldValue.serverTimestamp(),
      // The context that holds the newest change of each record family, and of the Posts.
      ...(recordPublication
        ? { recordRevisions: { [recordPublication.family]: recordPublication.contextRevision } }
        : {}),
      ...(homePublication ? { homeRevision: FieldValue.increment(1) } : {}),
      // The alert banner is a setting: a stored Page never outlives this count (public-decision-cache.js).
      ...(settingsPublication ? { settingsRevision: FieldValue.increment(1) } : {}),
      ...(withdrawal ? { withdrawalRevision: FieldValue.increment(1) } : {}),
      ...(withdrawal && postWithdrawal
        ? {
            postWithdrawalRevision: FieldValue.increment(1),
            latestPostWithdrawal: {
              count: postWithdrawal.postWithdrawalRevision + 1,
              revision: postWithdrawal.withdrawalRevision + 1,
            },
          }
        : {}),
      ...(withdrawal && recordWithdrawal ? { recordWithdrawalRevision: FieldValue.increment(1) } : {}),
      ...(withdrawal && pageWithdrawal
        ? {
            pageWithdrawalRevision: FieldValue.increment(1),
            firstPageWithdrawalRevision:
              pageWithdrawal.firstPageWithdrawalRevision ?? pageWithdrawal.withdrawalRevision + 1,
          }
        : {}),
      ...(unlistedWithdrawal ? { unlistedWithdrawal } : {}),
      ...(withdrawal && removal && withdrawnAddresses
        ? {
            recentWithdrawals: [
              ...recentWithdrawals(removal),
              { revision: removal.withdrawalRevision + 1, ...withdrawnAddresses },
            ].slice(-RECENT_WITHDRAWALS),
          }
        : {}),
    },
    { merge: true },
  );
}
// A legacy published record has no visibility field and is public by its status. The first
// write that gives it one changes public queries (content links, Home Post candidates), so that
// write advances the public context like a publication (public-revision-cache.js keys on it).
function gainsLegacyVisibility(before, after) {
  return (
    before?.publiclyVisible === undefined && before?.status === "published" && after?.publiclyVisible !== undefined
  );
}
function publicContextRevision(state) {
  if (state?.schemaVersion !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 1) {
    throw new Error("Public context identity is unavailable");
  }
  return state.revision;
}
// The context document version each transaction read, so per-instance caches of public reads
// (public-revision-cache.js) key on it without another read. Every write to the document,
// including each revision bump, gives it a new update time, and a recreated document never
// repeats one.
// Only a Firestore transaction records a version: a wrapper that observes every read must see each
// document, so it reads directly.
const versionsRead = new WeakMap();
function recordContextVersion(transaction, snapshot) {
  if (transaction instanceof Transaction && snapshot.updateTime) {
    versionsRead.set(transaction, `${snapshot.updateTime.seconds}.${snapshot.updateTime.nanoseconds}`);
  }
}
function contextVersionReadInTransaction(transaction) {
  return versionsRead.get(transaction);
}
/** The revision in a context snapshot this transaction read; records the snapshot's version. */
function publicContextRevisionRead(transaction, snapshot) {
  const revision = publicContextRevision(snapshot.data());
  recordContextVersion(transaction, snapshot);
  return revision;
}
async function readPublicContextRevisionInTransaction(transaction, firestore) {
  return publicContextRevisionRead(transaction, await transaction.get(firestore.doc(PUBLIC_CONTEXT_PATH)));
}
function publicContextDigest(revision) {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("Public context identity is unavailable");
  return createHash("sha256").update(`njpbs-public-context-v1:${revision}`).digest("hex");
}
// Unrelated context jobs advance the shared revision every few minutes, so a
// public proof accepts the context its response carries when that revision is
// between the publication's floor and the current one (#778). The floor is a
// revision or the digest of one; with neither, any current-or-older revision.
function publicContextDigestInRange(digest, currentRevision, { floorRevision = 1, floorDigest = null } = {}) {
  if (!/^[a-f0-9]{64}$/.test(digest ?? "")) return false;
  for (let revision = currentRevision; revision >= Math.max(floorRevision, 1); revision -= 1) {
    const candidate = publicContextDigest(revision);
    if (candidate === digest) return true;
    if (candidate === floorDigest) return false;
  }
  return false;
}
async function readPublicContextInTransaction(transaction, firestore) {
  return publicContextDigest(await readPublicContextRevisionInTransaction(transaction, firestore));
}
async function readPublicBackgroundContextInTransaction(transaction, firestore, snapshots) {
  const [snapshot, deployment] =
    snapshots ??
    (await transaction.getAll(firestore.doc(PUBLIC_CONTEXT_PATH), firestore.doc("system/publicDeployment")));
  const state = snapshot.data();
  if (state?.schemaVersion !== 1 || !/^[a-f0-9]{40}$/.test(deployment.data()?.activeCommitSha ?? ""))
    throw new Error("Public context is unavailable");
  const digest = publicContextDigest(state.revision);
  recordContextVersion(transaction, snapshot);
  return {
    digest,
    rendererSha: deployment.data().activeCommitSha,
    withdrawalRevision: state.withdrawalRevision ?? 0,
    postWithdrawalRevision: state.postWithdrawalRevision ?? 0,
    recordWithdrawalRevision: state.recordWithdrawalRevision ?? 0,
    pageWithdrawalRevision: state.pageWithdrawalRevision ?? 0,
    firstPageWithdrawalRevision: state.firstPageWithdrawalRevision ?? null,
    latestPostWithdrawal: state.latestPostWithdrawal ?? null,
    recentWithdrawals: recentWithdrawals(state),
    listedWithdrawalRevision: listedWithdrawalRevision(state),
    homeRevision: state.homeRevision ?? 0,
    changedAt: state.changedAt?.toMillis() ?? null,
  };
}
module.exports = {
  readPublicBackgroundContextInTransaction,
  PUBLIC_CONTEXT_PATH,
  bumpPublicContextRevision,
  gainsLegacyVisibility,
  readPublicContextInTransaction,
  readPublicContextRevisionInTransaction,
  publicContextRevision,
  publicContextDigest,
  publicContextDigestInRange,
  publicContextRevisionRead,
  contextVersionReadInTransaction,
};

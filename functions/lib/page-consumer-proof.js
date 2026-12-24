"use strict";
const { operatorRefusal } = require("./operator-refusal");

const { randomUUID } = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const { digest } = require("./no-build-page-ownership");
const { PUBLIC_CONTEXT_PATH, publicContextDigest } = require("./public-context-revision");

const MAX_ATTEMPTS = 4;
const LEASE_MS = 60_000;
const MIN_PROOF_BUDGET_MS = 30_000;
// A run that used its whole budget, or that left a Post open (#2164), continues in the next minute. Each further
// one without progress waits longer, because one proof can read every Page and Post (#2116). The fourth one alerts
// the operator.
const BUDGET_END_ALERT = 4;
const MAX_OPEN_POSTS = 10;
const MAX_BUDGET_END_GAP_MS = 30 * 60_000;
const budgetEndGap = (budgetEnds) =>
  budgetEnds < 2 ? 0 : Math.min(60_000 * 2 ** (budgetEnds - 1), MAX_BUDGET_END_GAP_MS);
const publicationIdentity = (queue) =>
  queue?.settingsPublication ?? queue?.libraryCardPublication ?? queue?.recordPublication;
const proofKey = (queue) =>
  digest([
    publicationIdentity(queue),
    ...["settingsRetryAt", "cardRetryAt", "recordRetryAt"].map((field) => queue[field]?.toMillis?.() ?? null),
  ]);
// Firestore refuses a record above 1 MiB. Saved Pages that come near it are left out, and the next run reads them again.
const MAX_SAVED_PAGES_LENGTH = 400_000;
const savedPages = (checkpoint) => Object.keys(checkpoint?.receipts ?? {}).length;
const staleProof = (key, attempts) => ({
  key,
  status: "stale",
  attempts,
  claim: null,
  leaseUntil: null,
  nextAttemptAt: null,
});

/** The queue subdocument does not wake the queue's onDocumentWritten trigger.
 * Every event and scheduled caller shares this lease and attempt budget. */
async function claimPageConsumerProof({ firestore, operationId, identity, now, deadline, log }) {
  if (deadline - now() < MIN_PROOF_BUDGET_MS) return null;
  const queueRef = firestore.doc(`cmsPublishQueue/${operationId}`);
  const ref = queueRef.collection("confirmation").doc("page-consumers");
  const claim = randomUUID();
  const sourceRefs = [firestore.doc("system/publicDeployment"), firestore.doc(PUBLIC_CONTEXT_PATH)];
  const acquired = await firestore.runTransaction(async (transaction) => {
    const [queueRow, proofRow, deployment, context] = await transaction.getAll(queueRef, ref, ...sourceRefs);
    const queue = queueRow.data(),
      pointer = deployment.data(),
      current = context.data();
    if (!queue || queue.status === "cancelled" || digest(publicationIdentity(queue) ?? null) !== digest(identity))
      return null;
    const key = proofKey(queue),
      stored = proofRow.data();
    const prior = stored?.key === key ? stored : null;
    // Unrelated context jobs advance the shared revision every few minutes. A later context still serves this
    // publication: only a new renderer or a context before it makes the proof stale (#778, #790).
    if (
      pointer.activeCommitSha !== identity.rendererSha ||
      current?.schemaVersion !== 1 ||
      !(current.revision >= identity.contextRevision) ||
      publicContextDigest(identity.contextRevision) !== identity.contextDigest
    ) {
      if (prior?.status === "stale") return null;
      transaction.set(ref, staleProof(key, prior?.attempts ?? 0));
      return { stale: true };
    }
    const time = now();
    if (deadline - time < MIN_PROOF_BUDGET_MS || prior?.leaseUntil > time) return null;
    if (prior?.attempts >= MAX_ATTEMPTS) {
      if (prior.status !== "running") return null;
      transaction.update(ref, {
        status: "failed",
        claim: null,
        leaseUntil: null,
        nextAttemptAt: null,
        failureReason: { code: "lease_expired" },
        openPosts: FieldValue.delete(),
      });
      return { exhausted: true };
    }
    if (prior?.nextAttemptAt > time) return null;
    const attempts = (prior?.attempts ?? 0) + 1;
    const leaseUntil = Math.max(time + LEASE_MS, deadline + 5_000);
    const postCheckpoint = prior?.postCheckpoint;
    const pageCheckpoint = prior?.pageCheckpoint;
    const budgetEnds = prior?.budgetEnds ?? 0;
    const openPosts = prior?.openPosts;
    transaction.set(ref, {
      key,
      claim,
      attempts,
      status: "running",
      leaseUntil,
      nextAttemptAt: leaseUntil + 60_000 * 2 ** (attempts - 1),
      ...(postCheckpoint ? { postCheckpoint } : {}),
      ...(pageCheckpoint ? { pageCheckpoint } : {}),
      ...(budgetEnds ? { budgetEnds } : {}),
      ...(openPosts ? { openPosts } : {}),
    });
    return { key, attempts, postCheckpoint, pageCheckpoint, source: [deployment, context] };
  });
  if (!acquired) return null;
  if (acquired.exhausted) {
    log.error("Page consumer confirmation retry budget exhausted", { operationId, attempts: MAX_ATTEMPTS });
    return null;
  }
  if (acquired.stale) {
    log.warn("Page consumer confirmation skipped for stale context", {
      operationId,
      contextRevision: identity.contextRevision,
    });
    return null;
  }
  const recorded = {};
  return {
    postCheckpoint: acquired.postCheckpoint,
    pageCheckpoint: acquired.pageCheckpoint,
    recordPostCheckpoint(checkpoint) {
      recorded.postCheckpoint = checkpoint;
    },
    recordPageCheckpoint(checkpoint) {
      recorded.pageCheckpoint = JSON.stringify(checkpoint).length > MAX_SAVED_PAGES_LENGTH ? null : checkpoint;
    },
    /** Another publication or a release wrote the shared state during this run. Its pages and captures can then
     * disagree with each other although each of them is right. When this read fails, the run's own result stands. */
    async sourceMoved() {
      try {
        const rows = await firestore.getAll(...sourceRefs);
        return rows.some((row, index) => !row.isEqual(acquired.source[index]));
      } catch {
        return false;
      }
    },
    async assertCurrent(transaction, queue) {
      const prior = (await transaction.get(ref)).data();
      if (
        prior?.claim !== claim ||
        prior.key !== acquired.key ||
        proofKey(queue) !== acquired.key ||
        now() >= prior.leaseUntil
      ) {
        throw operatorRefusal(Object.assign(new Error("Page consumer confirmation lease expired"), { status: 409 }));
      }
    },
    async finish(
      confirmed,
      {
        waitingForInputs = false,
        continuingPosts = false,
        wakeEnded = false,
        failureReason = { code: "confirmation_incomplete" },
        missingPosts = [],
      } = {},
    ) {
      const exhausted = await firestore.runTransaction(async (transaction) => {
        const prior = (await transaction.get(ref)).data();
        if (prior?.claim !== claim || prior.key !== acquired.key) return false;
        let checkpointUpdate = {};
        if (confirmed) {
          for (const name of ["postCheckpoint", "pageCheckpoint"]) if (prior[name]) checkpointUpdate[name] = null;
        } else if (Object.keys(recorded).length) {
          const queue = (await transaction.get(queueRef)).data();
          if (queue && queue.status !== "cancelled" && proofKey(queue) === acquired.key && now() < prior.leaseUntil) {
            checkpointUpdate = recorded;
          }
        }
        // The wake's deadline ending a read leaves the proof pending without spending an attempt (#1208).
        const advanced =
          (continuingPosts && checkpointUpdate.postCheckpoint) ||
          (wakeEnded && savedPages(checkpointUpdate.pageCheckpoint) > savedPages(prior.pageCheckpoint));
        // Another run of the same reads does not mend a Post, so it spends no attempt either.
        const postsOpen = !confirmed && !wakeEnded && missingPosts.length > 0;
        if (waitingForInputs || wakeEnded || advanced || postsOpen) {
          const budgetEnds = waitingForInputs || advanced ? 0 : (prior.budgetEnds ?? 0) + 1;
          const gap = Math.max(budgetEndGap(budgetEnds), postsOpen ? 60_000 : 0);
          transaction.update(ref, {
            status: "waiting",
            attempts: acquired.attempts - 1,
            claim: null,
            leaseUntil: null,
            nextAttemptAt: gap ? now() + gap : null,
            budgetEnds,
            ...(postsOpen
              ? { failureReason, openPosts: { ids: missingPosts.slice(0, MAX_OPEN_POSTS), count: missingPosts.length } }
              : // Another input holds the update now, so the stories of an earlier run are not the reason.
                waitingForInputs
                ? { openPosts: FieldValue.delete() }
                : {}),
            ...checkpointUpdate,
          });
          return false;
        }
        const exhausted = !confirmed && acquired.attempts >= MAX_ATTEMPTS;
        transaction.update(ref, {
          status: confirmed ? "verified" : "failed",
          claim: null,
          leaseUntil: null,
          ...(confirmed ? {} : { failureReason }),
          nextAttemptAt: confirmed || exhausted ? null : now() + 60_000 * 2 ** (acquired.attempts - 1),
          openPosts: FieldValue.delete(),
          ...checkpointUpdate,
        });
        return exhausted;
      });
      if (exhausted)
        log.error("Page consumer confirmation retry budget exhausted", { operationId, attempts: MAX_ATTEMPTS });
    },
  };
}

/** The Posts that keep a site update open, for Boardwalk and for the alert. */
async function readOpenPosts({ firestore, queue, proof }) {
  if (!proof?.openPosts || proof.key !== proofKey(queue)) return null;
  const { ids, count } = proof.openPosts;
  const rows = await firestore.getAll(...ids.map((id) => firestore.doc(`cmsPosts/${id}`)));
  return { count, posts: rows.map((row) => ({ id: row.id, title: row.data()?.published?.metadata?.title ?? row.id })) };
}

module.exports = { BUDGET_END_ALERT, readOpenPosts, claimPageConsumerProof, publicationIdentity, proofKey, staleProof };

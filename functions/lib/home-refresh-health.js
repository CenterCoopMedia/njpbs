"use strict";

// Health of the homepage while a Page owns it. The minute alarm in post-background-alerts.js reads it.
//
// The homepage is then no background output. Each published story leaves one refresh task that must
// prove that the public homepage shows the change. This module says when that work needs a person:
//
// - every automatic try failed (home_refresh_failed), or
// - nothing touched the task for 15 minutes after it was due, or a change waits for 15 minutes and at
//   least one try failed (home_refresh_delayed).
//
// A new story replaces the task and gets new tries. The new task keeps what the alarm needs from the
// earlier ones, so frequent publishing can neither defer the alarm nor hide a recovery:
// `waitingSince` (the first change that still waits), `triedBefore` (a try for it failed) and
// `provenAt` (the last time that the homepage was proven).

const REFRESH_ALERT_AFTER_MS = 15 * 60_000;
const HOME_REFRESH_REASONS = ["home_refresh_failed", "home_refresh_delayed"];

const waiting = (pendingSince, reason = null, provenAt = null) => ({
  current: false,
  good: provenAt ? { receipt: { verifiedAt: provenAt } } : null,
  reason,
  terminalFailure: reason === "home_refresh_failed",
  pendingSince,
});

/** When the oldest change that this task must show was published. */
const waitingSinceOf = (snapshot) => snapshot.data().waitingSince ?? snapshot.createTime?.toMillis();

/** A failure during a release gives its try back, so it does not count here. */
const tryFailed = (row) => row.triedBefore === true || row.attempts >= 2 || (row.attempts >= 1 && !row.claim);

const proven = (row) => ["verified", "success"].includes(row?.status);

/**
 * The refresh task, and the work that must prove it. That is the task itself, or the publication of a
 * newer homepage that replaced it. Throws when the state cannot be trusted.
 */
async function readRefresh({ firestore, transaction, owner }) {
  const signal = owner.homeRefresh;
  if (
    !["pending", "superseded"].includes(signal.status) ||
    !/^[A-Za-z0-9]{20}$/.test(signal.sourceOperationId ?? "") ||
    signal.taskPath !== `cmsPublishQueue/${signal.sourceOperationId}/homePageRefresh/home`
  )
    throw new Error("Home refresh signal is unreadable");
  const task = await transaction.get(firestore.doc(signal.taskPath));
  const value = task.data();
  if (value?.schemaVersion !== 1 || value.owner !== "page-no-build-v1" || value.revision !== signal.revision)
    throw new Error("Home refresh task is unreadable");
  if (signal.status === "pending") return { task, work: task };
  if (!/^[A-Za-z0-9]{20}$/.test(owner.operationId ?? "")) throw new Error("Home operation is unreadable");
  return { task, work: await transaction.get(firestore.doc(`cmsPublishQueue/${owner.operationId}`)) };
}

/** Reads only. What a new refresh task keeps from the state that it replaces. */
async function carriedRefreshStateInTransaction({ firestore, transaction, owner }) {
  if (!owner.homeRefresh) return {};
  let kept;
  if (owner.homeRefresh.status === "verified") {
    const row = (await transaction.get(firestore.doc(owner.homeRefresh.taskPath))).data();
    kept = { provenAt: row?.completedAt?.toMillis?.() };
  } else {
    try {
      const { task, work } = await readRefresh({ firestore, transaction, owner });
      kept = proven(work.data())
        ? { provenAt: work.data().completedAt?.toMillis?.() }
        : {
            waitingSince: waitingSinceOf(task),
            triedBefore: tryFailed(task.data()) || tryFailed(work.data() ?? {}),
            provenAt: task.data().provenAt,
          };
    } catch {
      // The alarm reports an unreadable refresh. It must not stop a story.
      return {};
    }
  }
  return Object.fromEntries(Object.entries(kept).filter(([, value]) => value === true || Number.isFinite(value)));
}

/** Reads only. Throws when the refresh state cannot be trusted. */
async function readHomeRefreshHealthInTransaction({ firestore, transaction, owner, time }) {
  if (!owner.homeRefresh || owner.homeRefresh.status === "verified") return { current: true };
  const { task, work } = await readRefresh({ firestore, transaction, owner });
  const row = work.data();
  // A finished publication of the homepage may already be deleted from the queue.
  if (owner.homeRefresh.status === "superseded" && (!row || proven(row))) return { current: true };
  if (!["pending", "failed"].includes(row.status)) throw new Error("Home refresh work is unreadable");
  const since = waitingSinceOf(task);
  const { provenAt } = task.data();
  if (row.status === "failed" && row.nextAttemptAt === null && row.claim == null)
    return waiting(since, "home_refresh_failed", provenAt);
  // A retry by hand sets the due time to 0, so the last write bounds it.
  const due = Math.max(row.nextAttemptAt ?? 0, work.updateTime.toMillis());
  const failing = (tryFailed(task.data()) || tryFailed(row)) && time - since >= REFRESH_ALERT_AFTER_MS;
  return waiting(since, failing || time - due >= REFRESH_ALERT_AFTER_MS ? "home_refresh_delayed" : null, provenAt);
}

module.exports = { HOME_REFRESH_REASONS, carriedRefreshStateInTransaction, readHomeRefreshHealthInTransaction };

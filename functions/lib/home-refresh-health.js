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
// A new story replaces the task and gets new tries. The new task keeps the time of the first change
// that still waits (`waitingSince`), so frequent publishing cannot defer the alarm.

const REFRESH_ALERT_AFTER_MS = 15 * 60_000;
const HOME_REFRESH_REASONS = ["home_refresh_failed", "home_refresh_delayed"];

const waiting = (pendingSince, reason = null) => ({
  current: false,
  good: null,
  reason,
  terminalFailure: reason === "home_refresh_failed",
  pendingSince,
});

/** When the oldest change that this task must show was published. */
function homeRefreshWaitingSince(snapshot) {
  return snapshot.data()?.waitingSince ?? snapshot.createTime?.toMillis();
}

async function readPendingTask({ firestore, transaction, signal }) {
  if (
    signal.status !== "pending" ||
    !/^[A-Za-z0-9]{20}$/.test(signal.sourceOperationId ?? "") ||
    signal.taskPath !== `cmsPublishQueue/${signal.sourceOperationId}/homePageRefresh/home`
  )
    throw new Error("Home refresh signal is unreadable");
  const snapshot = await transaction.get(firestore.doc(signal.taskPath));
  const task = snapshot.data();
  if (
    task?.schemaVersion !== 1 ||
    task.owner !== "page-no-build-v1" ||
    task.revision !== signal.revision ||
    !["pending", "failed"].includes(task.status)
  )
    throw new Error("Home refresh task is unreadable");
  return { snapshot, task };
}

/** Reads only. Throws when the refresh state cannot be trusted. */
async function readHomeRefreshHealthInTransaction({ firestore, transaction, owner, time }) {
  const signal = owner.homeRefresh;
  if (!signal || signal.status === "verified") return { current: true };
  if (signal.status === "superseded") {
    // A new version of the homepage replaced the refresh. It must first prove itself.
    if (!/^[A-Za-z0-9]{20}$/.test(owner.operationId ?? "")) throw new Error("Home operation is unreadable");
    const queue = (await transaction.get(firestore.doc(`cmsPublishQueue/${owner.operationId}`))).data();
    return ["pending", "failed"].includes(queue?.status) ? waiting(null) : { current: true };
  }
  const { snapshot, task } = await readPendingTask({ firestore, transaction, signal });
  const since = homeRefreshWaitingSince(snapshot);
  if (task.status === "failed" && task.nextAttemptAt === null && task.claim == null)
    return waiting(since, "home_refresh_failed");
  // A retry by hand sets the due time to 0, so the last write bounds it.
  const due = Math.max(task.nextAttemptAt ?? 0, snapshot.updateTime.toMillis());
  // The second try starts only after a real failure; a failure during a release gives its try back.
  const failing = task.attempts >= 2 && time - since >= REFRESH_ALERT_AFTER_MS;
  return waiting(since, failing || time - due >= REFRESH_ALERT_AFTER_MS ? "home_refresh_delayed" : null);
}

module.exports = { HOME_REFRESH_REASONS, homeRefreshWaitingSince, readHomeRefreshHealthInTransaction };

"use strict";

// The one line that tells all staff that new stories do not reach the homepage or the lists (#2011). The minute alarm in
// post-background-alerts.js computes the health of the public site. This module turns that health
// into a small record that every admitted staff account can read.
//
// - "Down" needs the alarm's own failure on Home or the story lists: the pages that every published
//   change must reach. A failed sitemap or search file, or one slow render, is not "publishing is down".
// - The record stays down until each failed page carries output verified after the failure. A new
//   attempt that only started proves nothing.
// - Healthy minutes write nothing. While publishing is down the record is written again every five
//   minutes, so a reader can see that the check still runs and can drop a record that went stale.
// - A state that cannot be read changes nothing here. The record then goes stale and the line goes away.

const PUBLISHING_STATUS_PATH = "system/publishingStatus";
const HEARTBEAT_MS = 5 * 60_000;
const WATCHED_OUTPUTS = new Set(["home", "listings"]);
const DOWN_REASONS = new Set(["withdrawal_unverified", "stale_expired", "output_blocked", "recovery_exhausted"]);

function recovered(health, failedAt) {
  return Boolean(health.current) || health.good?.receipt?.verifiedAt > failedAt;
}

// The outputs that failed before and have not recovered, with the time of each failure.
function stillFailing(prior, families) {
  const failedAt = {};
  let unread = false;
  for (const [output, at] of Object.entries(prior?.failedAt ?? {})) {
    const health = families.find((family) => family.output === output)?.health;
    if (!health || health.reason === "state_unreadable") unread = true;
    if (!health || !recovered(health, at)) failedAt[output] = at;
  }
  return { failedAt, unread };
}

function sameFailures(left, right) {
  const outputs = Object.keys(left);
  return outputs.length === Object.keys(right).length && outputs.every((output) => left[output] === right[output]);
}

/** Returns the record to write, or null when the stored one still holds. */
function nextPublishingStatus({ stored, families, time }) {
  const prior = stored?.down === true && Number.isFinite(stored.since) ? stored : null;
  const { failedAt, unread } = stillFailing(prior, families);
  const failing = families.filter(({ output, alarm }) => WATCHED_OUTPUTS.has(output) && DOWN_REASONS.has(alarm));
  for (const { output } of failing) failedAt[output] ??= time;
  if (!Object.keys(failedAt).length) return prior ? { down: false, checkedAt: time } : null;
  if (unread) return null;
  if (prior) {
    const holds = sameFailures(failedAt, prior.failedAt ?? {}) && time - prior.checkedAt < HEARTBEAT_MS;
    return holds ? null : { down: true, since: prior.since, checkedAt: time, failedAt };
  }
  const starts = failing.map(({ health }) => health.pendingSince).filter(Number.isFinite);
  return { down: true, since: Math.min(time, ...starts), checkedAt: time, failedAt };
}

module.exports = { nextPublishingStatus, PUBLISHING_STATUS_PATH };

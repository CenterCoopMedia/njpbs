"use strict";

// The one line that tells all staff that publishing is down (#2011). The minute alarm in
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

/** Returns the record to write, or null when the stored one still holds. */
function nextPublishingStatus({ stored, families, time }) {
  const prior = stored?.down === true && Number.isFinite(stored.since) ? stored : null;
  const failedAt = {};
  let since = prior?.since ?? time;
  let unread = false;
  for (const [output, at] of Object.entries(prior?.failedAt ?? {})) {
    const health = families.find((family) => family.output === output)?.health;
    if (!health || health.reason === "state_unreadable") unread = true;
    if (!health || !recovered(health, at)) failedAt[output] = at;
  }
  for (const { output, health, alarm } of families) {
    if (!WATCHED_OUTPUTS.has(output) || !DOWN_REASONS.has(alarm)) continue;
    failedAt[output] ??= time;
    if (!prior && Number.isFinite(health.pendingSince)) since = Math.min(since, health.pendingSince);
  }
  const outputs = Object.keys(failedAt);
  if (!outputs.length) return prior ? { down: false, checkedAt: time } : null;
  if (unread) return null;
  const same = prior && outputs.length === Object.keys(prior.failedAt ?? {}).length;
  if (same && outputs.every((output) => prior.failedAt[output] === failedAt[output])) {
    if (time - prior.checkedAt < HEARTBEAT_MS) return null;
  }
  return { down: true, since, checkedAt: time, failedAt };
}

module.exports = { nextPublishingStatus, PUBLISHING_STATUS_PATH };

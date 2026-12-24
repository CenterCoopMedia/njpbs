"use strict";

// The one line that tells all staff that new stories do not reach the homepage or the story lists
// (#2011). The minute alarm in post-background-alerts.js computes the health of the public site.
// This module turns that health into a small record that every admitted staff account can read.
//
// - A page counts as failed only when the alarm itself says that it needs a person. A failed sitemap
//   or search file, or one slow render, does not count.
// - A page stays failed until it carries output verified after the failure. A new attempt that only
//   started proves nothing.
// - Each page has its own start time and its own check time, so one page never speaks for the other.
// - Healthy minutes write nothing. A failed page is written again every five minutes, so a reader can
//   see that the check still runs and can drop a page whose state went stale.
// - A page whose state cannot be read keeps its last check time. It then goes stale, and the line
//   stops naming it.

const { HOME_REFRESH_REASONS } = require("./home-refresh-health");

const PUBLISHING_STATUS_PATH = "system/publishingStatus";
const HEARTBEAT_MS = 5 * 60_000;
const WATCHED_OUTPUTS = ["home", "listings"];
const DOWN_REASONS = new Set([
  "withdrawal_unverified",
  "stale_expired",
  "output_blocked",
  "recovery_exhausted",
  ...HOME_REFRESH_REASONS,
]);

function recovered(health, failedAt) {
  return Boolean(health.current) || health.good?.receipt?.verifiedAt > failedAt;
}

function nextFailure(prior, family, time) {
  if (!family || family.health.reason === "state_unreadable") return prior;
  const { health, alarm } = family;
  if (prior && !recovered(health, prior.failedAt)) {
    return time - prior.checkedAt < HEARTBEAT_MS ? prior : { ...prior, checkedAt: time };
  }
  // A release makes its own new output, so blocked older output counts only when that gave up.
  if (!DOWN_REASONS.has(alarm) && !(alarm === "release_mismatch" && health.terminalFailure)) return null;
  // After a release the first waiting change can be older than the last good output, which holds it.
  const start = Math.max(health.pendingSince || 0, health.good?.receipt?.verifiedAt || 0);
  return { since: start ? Math.min(time, start) : time, failedAt: time, checkedAt: time };
}

/** Returns the record to write, or null when the stored one still holds. */
function nextPublishingStatus({ stored, families, time }) {
  const failed = {};
  let changed = false;
  for (const output of WATCHED_OUTPUTS) {
    const prior = stored?.failed?.[output] ?? null;
    const next = nextFailure(
      prior,
      families.find((family) => family.output === output),
      time,
    );
    if (next !== prior) changed = true;
    if (next) failed[output] = next;
  }
  return changed ? { failed } : null;
}

module.exports = { nextPublishingStatus, PUBLISHING_STATUS_PATH };

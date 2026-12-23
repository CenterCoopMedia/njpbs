import type { BugReportProgress, BugReportStatus, BugReportSummary } from "./functions-report-types";

// One status for a staff report, shown the same way in the Reports list and on the report page.
// The words come from functions/lib/bug-report-progress.js. This module adds the color and the
// place on the four-part bar.

/** The four parts of the bar in the Reports list. */
export const REPORT_BAR_PARTS = ["Received", "Fixing", "Review", "Live"] as const;

/** The words for a report without a progress record. They match STATUS_LABELS on the server. */
export const REPORT_STATUS_LABELS: Record<BugReportStatus, string> = {
  open: "New",
  acknowledged: "Being looked at",
  in_progress: "Being looked at",
  blocked: "Stuck",
  resolved: "Fixed",
  dismissed: "Declined",
};

/** "action" is the solid chip: an administrator must check the result and close the report. */
export type ReportTone = "new" | "working" | "action" | "stuck" | "fixed" | "declined";

const PHASE_TONES: Record<BugReportProgress["phase"], ReportTone> = {
  received: "new",
  acknowledged: "working",
  queued: "working",
  in_progress: "working",
  ready_for_review: "working",
  merged: "working",
  reopened: "working",
  live: "action",
  closed: "action",
  changes_requested: "stuck",
  checks_failed: "stuck",
  blocked: "stuck",
  needs_attention: "stuck",
  resolved: "fixed",
  dismissed: "declined",
};
const STATUS_TONES: Record<BugReportStatus, ReportTone> = {
  open: "new",
  acknowledged: "working",
  in_progress: "working",
  blocked: "stuck",
  resolved: "fixed",
  dismissed: "declined",
};

/**
 * How many parts of the bar the record confirms, from 1 to 4. A report can close without a fix,
 * so a closed or stuck report counts only the pull requests linked to it.
 */
export function reportProgressStep({ phase, stage, pullRequests }: BugReportProgress): 1 | 2 | 3 | 4 {
  if (["received", "acknowledged", "queued", "reopened"].includes(phase)) return 1;
  if (phase === "in_progress") return stage === "fixing" || pullRequests.length > 0 ? 2 : 1;
  if (["ready_for_review", "changes_requested", "merged"].includes(phase)) return 3;
  if (phase === "live") return 4;
  const merged = pullRequests.filter((pull) => pull.merged);
  // A pull request that could not be read can still be open.
  const unfinished = pullRequests.some((pull) => pull.state !== "closed" && !pull.merged);
  if (merged.length > 0) return !unfinished && merged.every((pull) => pull.live) ? 4 : 3;
  if (pullRequests.some((pull) => pull.state === "open" && !pull.draft)) return 3;
  return pullRequests.length > 0 ? 2 : 1;
}

/**
 * The filled parts of the bar in the Reports list, or null for no bar. The label and the bar show the
 * same state: "Check and close" after work has ended, and "Fixed", have a bar only when the record
 * confirms every part. Work can end without a linked fix, and then the parts say nothing about it.
 */
export function reportBarStep(progress: BugReportProgress): 1 | 2 | 3 | 4 | null {
  if (progress.phase === "dismissed") return null;
  const step = reportProgressStep(progress);
  return ["closed", "resolved"].includes(progress.phase) && step < 4 ? null : step;
}

export function reportStatusView(report: Pick<BugReportSummary, "status" | "progress">): {
  label: string;
  tone: ReportTone;
} {
  const { progress, status } = report;
  return progress
    ? { label: progress.label, tone: PHASE_TONES[progress.phase] ?? "working" }
    : { label: REPORT_STATUS_LABELS[status], tone: STATUS_TONES[status] };
}

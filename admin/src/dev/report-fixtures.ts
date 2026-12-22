// Sample staff reports for the design gallery: one for each state a report can have. Every title,
// identity and number is invented. The words repeat functions/lib/bug-report-progress.js, and
// admin/tests/ReportStatus.test.tsx fails when they differ.
import type { BugReportProgress, BugReportRecord, BugReportStatus, BugReportSummary } from "../lib/functions";

type Phase = BugReportProgress["phase"];
type PullRequest = BugReportProgress["pullRequests"][number];

const AT = "2026-12-21T15:30:00.000Z";

function pull(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    number: 9002,
    state: "open",
    draft: false,
    merged: false,
    live: false,
    reviewState: "pending",
    checksState: "success",
    ...overrides,
  };
}
const MERGED = pull({ state: "closed", merged: true, reviewState: "approved" });

function sample(
  index: number,
  phase: Phase,
  tryingToDo: string,
  [label, detail]: [string, string],
  {
    status = "acknowledged",
    severity = "minor",
    pullRequests = [],
    issue = "open",
    stage,
  }: {
    status?: BugReportStatus;
    severity?: BugReportSummary["severity"];
    pullRequests?: PullRequest[];
    issue?: "open" | "closed" | null;
    stage?: BugReportProgress["stage"];
  } = {},
): BugReportSummary {
  return {
    id: `br_${index.toString(16).padStart(32, "0")}`,
    category: "bug",
    severity,
    status,
    createdAt: AT,
    tryingToDo,
    happened: "The page did not do what the sample reporter expected.",
    progress: {
      phase,
      stage,
      label,
      detail,
      active: !["resolved", "dismissed"].includes(phase),
      updatedAt: AT,
      lastSyncedAt: issue ? AT : null,
      syncState: issue ? "current" : "not_linked",
      issues: issue ? [{ number: 9001, state: issue }] : [],
      pullRequests,
      deployment: phase === "live" ? "verified" : "unverified",
    },
  };
}

export const GALLERY_REPORTS: BugReportSummary[] = [
  sample(1, "received", "Add a caption to a photo", ["New", "Waiting for a first look."], {
    status: "open",
    severity: "blocker",
    issue: null,
  }),
  sample(2, "acknowledged", "Sort the events list by date", ["Being looked at", "A person is looking into it."], {
    issue: null,
  }),
  sample(3, "queued", "Copy a link to a program", ["Being looked at", "A fix is requested and waits to start."]),
  sample(4, "reopened", "Print the run of show", ["Being looked at", "The linked work opened again."]),
  sample(5, "in_progress", "Crop a wide photo", ["Being fixed", "A fix is being written."], {
    status: "in_progress",
    severity: "work_impaired",
    stage: "fixing",
    pullRequests: [pull({ draft: true })],
  }),
  sample(6, "ready_for_review", "Search for a sponsor", ["Fix in review", "A second check is running."], {
    pullRequests: [pull()],
  }),
  sample(7, "changes_requested", "Move a block to the top", ["Stuck", "The review asked for changes to the fix."], {
    pullRequests: [pull({ reviewState: "changes_requested" })],
  }),
  sample(8, "checks_failed", "Paste text from a document", ["Stuck", "An automatic check on the fix failed."], {
    pullRequests: [pull({ checksState: "failure" })],
  }),
  sample(
    9,
    "blocked",
    "Upload a long video",
    ["Stuck", "Work is paused until more information or another change is ready."],
    { status: "blocked", severity: "work_impaired" },
  ),
  sample(10, "needs_attention", "Rename a collection", ["Stuck", "The investigation ended without a fix."]),
  sample(
    11,
    "merged",
    "Preview a newsletter",
    ["Waiting to go live", "The fix is finished. It is not confirmed live yet."],
    { issue: "closed", pullRequests: [MERGED] },
  ),
  sample(
    12,
    "live",
    "Restore an earlier version",
    ["Check and close", "The fix is live in Boardwalk. Confirm that it works, then resolve."],
    { issue: "closed", pullRequests: [{ ...MERGED, live: true }] },
  ),
  sample(
    13,
    "closed",
    "Open a shared collection",
    ["Check and close", "Work has ended. Confirm that it works, then resolve."],
    { issue: "closed" },
  ),
  sample(14, "resolved", "Schedule a post for the morning", ["Fixed", "Resolved Dec 21, 2026."], {
    status: "resolved",
    issue: "closed",
    pullRequests: [{ ...MERGED, live: true }],
  }),
  sample(15, "resolved", "Change my display name", ["Fixed", "Resolved Dec 21, 2026."], {
    status: "resolved",
    issue: null,
  }),
  sample(16, "dismissed", "Use a different font in the editor", ["Declined", "Closed without a change."], {
    status: "dismissed",
    issue: null,
  }),
];

export function galleryReport(id: unknown): BugReportRecord | null {
  const summary = GALLERY_REPORTS.find((report) => report.id === id);
  if (!summary) return null;
  return {
    ...summary,
    apiVersion: 1,
    area: "content_editing",
    tryingToDo: summary.tryingToDo ?? "",
    happened: summary.happened ?? "",
    expected: "The page saves the change.",
    steps: null,
    workaround: null,
    route: { path: "/content/library", url: null },
    affectedRecord: null,
    reporter: { uid: "gallery", email: "editor@example.org", role: "editor" },
    evidence: { screenshot: null },
    environment: {
      buildRevision: "0".repeat(40),
      deploymentEnvironment: "development",
      browser: "Sample browser",
      operatingSystem: "Sample system",
      viewport: { width: 1280, height: 900 },
    },
    correlationIds: [],
    actionableResolution: {
      immediateSafeAction: "Keep a copy of the text.",
      likelyCause: { certainty: "unknown", summary: "No cause is confirmed." },
      recommendedResolution: [],
      verification: "The page works as expected.",
      fallback: "Use the earlier version.",
      needsAdminInput: "None",
      missingEvidence: [],
    },
    acknowledgedAt: summary.status === "open" ? null : AT,
    assignedAt: null,
    resolvedAt: summary.status === "resolved" ? AT : null,
    dismissedAt: summary.status === "dismissed" ? AT : null,
    version: 1,
    updatedAt: AT,
  };
}

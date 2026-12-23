import { createRequire } from "node:module";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReportStatusSummary } from "../src/components/ReportStatus";
import { GALLERY_REPORTS } from "../src/dev/report-fixtures";
import { REPORT_STATUS_LABELS } from "../src/lib/report-progress";
import type { BugReportProgress } from "../src/lib/functions";

const { LABELS, STATUS_LABELS } = createRequire(import.meta.url)("../../functions/lib/bug-report-progress.js") as {
  LABELS: Record<BugReportProgress["phase"], [string, string]>;
  STATUS_LABELS: Record<string, string>;
};
const PARTS = ["Received", "Fixing", "Review", "Live"];
const sample = (phase: string, index = 0) => GALLERY_REPORTS.filter((report) => report.progress!.phase === phase)[index];

describe("report status in the list", () => {
  it("uses the server's words, with a sample for every state", () => {
    expect(REPORT_STATUS_LABELS).toEqual(STATUS_LABELS);
    expect(new Set(GALLERY_REPORTS.map((report) => report.progress!.phase))).toEqual(new Set(Object.keys(LABELS)));
    for (const { progress } of GALLERY_REPORTS) {
      expect(progress!.label).toBe(LABELS[progress!.phase][0]);
      if (!["resolved", "needs_attention"].includes(progress!.phase)) expect(progress!.detail).toBe(LABELS[progress!.phase][1]);
    }
  });
  it.each([
    ["received", 1, "new"], ["acknowledged", 1, "working"], ["queued", 1, "working"], ["reopened", 1, "working"],
    ["in_progress", 2, "working"], ["ready_for_review", 3, "working"], ["merged", 3, "working"],
    ["changes_requested", 3, "stuck"], ["checks_failed", 3, "stuck"], ["blocked", 1, "stuck"], ["needs_attention", 1, "stuck"],
    ["live", 4, "action"], ["resolved", 4, "fixed"],
  ])("shows %s with %i confirmed parts", (phase, step, tone) => {
    const { container } = render(<ReportStatusSummary report={sample(phase)} />);
    const bar = screen.getByRole("img", { name: `Step ${step} of 4: ${PARTS[step - 1]}` });
    expect(bar.querySelectorAll("[data-filled]")).toHaveLength(step);
    expect(container.firstElementChild).toHaveAttribute("data-report-tone", tone);
    expect(screen.getByText(LABELS[phase as BugReportProgress["phase"]][0])).toBeVisible();
    expect(screen.getByText(sample(phase).progress!.detail)).toBeVisible();
  });
  it("has no bar for a fixed report without recorded steps", () => {
    render(<ReportStatusSummary report={sample("resolved", 1)} />);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("Fixed")).toBeVisible();
  });
  it.each(["closed", "resolved"])("has no bar beside a %s report whose linked fixes were not all confirmed live", (phase) => {
    const report = sample(phase);
    const [pull] = sample("live").progress!.pullRequests;
    for (const pullRequests of [[], [{ ...pull, merged: false, live: false }], [{ ...pull, live: false }]]) {
      const { unmount } = render(<ReportStatusSummary report={{ ...report, progress: { ...report.progress!, pullRequests } }} />);
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
      expect(screen.getByText(LABELS[phase as BugReportProgress["phase"]][0])).toBeVisible();
      expect(screen.getByText(report.progress!.detail)).toBeVisible();
      unmount();
    }
  });
  it.each(["open", "unavailable"] as const)("does not show live while another fix is %s", (state) => {
    const report = sample("live");
    const [live] = report.progress!.pullRequests;
    const pullRequests = [live, { ...live, number: 3, state, merged: false, live: false }];
    render(<ReportStatusSummary report={{ ...report, progress: { ...report.progress!, phase: "blocked", pullRequests } }} />);
    expect(screen.getByRole("img", { name: "Step 3 of 4: Review" })).toBeInTheDocument();
  });
  it("does not show the fixing step when work started without a fix", () => {
    const report = sample("in_progress");
    render(<ReportStatusSummary report={{ ...report, progress: { ...report.progress!, stage: "investigating", pullRequests: [] } }} />);
    expect(screen.getByRole("img", { name: "Step 1 of 4: Received" })).toBeInTheDocument();
  });
  it("does not count a draft with a failed check as a review", () => {
    const report = sample("checks_failed");
    const progress = report.progress!;
    render(<ReportStatusSummary report={{ ...report, progress: { ...progress, pullRequests: progress.pullRequests.map((pull) => ({ ...pull, draft: true })) } }} />);
    expect(screen.getByRole("img", { name: "Step 2 of 4: Fixing" })).toBeInTheDocument();
  });
  it("has no bar for a declined report or a report without a progress record", () => {
    render(<><ReportStatusSummary report={sample("dismissed")} /><ReportStatusSummary report={{ status: "open" }} /></>);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("Declined")).toBeVisible();
    expect(screen.getByText("New")).toBeVisible();
  });
});

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReportProgressSteps } from "../src/components/ReportProgressSteps";
import type { BugReportProgress } from "../src/lib/functions";

const base: BugReportProgress = { phase: "received", label: "New", detail: "Waiting for a first look.", active: true, updatedAt: null, lastSyncedAt: null, syncState: "not_linked", issues: [], pullRequests: [], deployment: "unverified" };
const merged = { number: 2, state: "closed", draft: false, merged: true, live: false, reviewState: "approved", checksState: "success" } as const;
const step = (name: string) => screen.getByText(name).closest("li")!;

describe("evidence-based progress sequence", () => {
  it.each([["queued", "Being looked at"], ["acknowledged", "Being looked at"], ["reopened", "Being looked at"], ["blocked", "Stuck"]] as const)(
    "does not show a fix for %s", (phase, label) => {
      const view = render(<ReportProgressSteps progress={{ ...base, phase, label }} />);
      expect(view.container.querySelector('[aria-current="step"]')).toHaveTextContent(label);
      expect(within(step("Being fixed")).getByText(/Not confirmed/)).toBeInTheDocument();
    });
  it("shows a merged fix that waits to go live without claiming that it is fixed", () => {
    const view = render(<ReportProgressSteps progress={{ ...base, phase: "merged", label: "Waiting to go live", pullRequests: [merged] }} />);
    expect(view.container.querySelector('[aria-current="step"]')).toHaveTextContent("Waiting to go live");
    expect(step("Fix in review")).toHaveAttribute("data-state", "done");
    expect(step("Fixed")).toHaveAttribute("data-state", "ahead");
  });
  it("does not claim a review for a fix merged without one", () => {
    render(<ReportProgressSteps progress={{ ...base, phase: "merged", label: "Waiting to go live", pullRequests: [{ ...merged, reviewState: "none" }] }} />);
    expect(step("Being fixed")).toHaveAttribute("data-state", "done");
    expect(step("Fix in review")).toHaveAttribute("data-state", "ahead");
  });
  it("asks for a check when the fix is live and leaves the last step to an administrator", () => {
    render(<ReportProgressSteps progress={{ ...base, phase: "live", label: "Check and close", pullRequests: [{ ...merged, live: true }] }} />);
    expect(step("Check and close")).toHaveAttribute("data-state", "current");
    expect(step("Fixed")).toHaveAttribute("data-state", "ahead");
  });
  it("does not show closed work as a failure or claim a review that did not happen", () => {
    render(<ReportProgressSteps progress={{ ...base, phase: "closed", label: "Check and close" }} />);
    expect(step("Check and close")).toHaveAttribute("data-state", "current");
    for (const name of ["Being looked at", "Being fixed", "Fix in review"]) expect(step(name)).toHaveAttribute("data-state", "ahead");
  });
  it("keeps a declined report separate from evidence that a fix was released", () => {
    render(<ReportProgressSteps progress={{ ...base, phase: "dismissed", label: "Declined", active: false }} />);
    expect(screen.queryByText("Fixed")).not.toBeInTheDocument();
    expect(step("Declined")).toHaveAttribute("data-state", "done");
    expect(step("Fix in review")).toHaveAttribute("data-state", "ahead");
  });
});

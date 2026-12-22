import type { BugReportProgress } from "../lib/functions";
import { reportProgressStep, reportStatusView } from "../lib/report-progress";

const STEP_LABELS = ["New", "Being looked at", "Being fixed", "Fix in review", "Check and close", "Fixed"];
// The step where each phase stands. A stuck report stands at the last step its record confirms.
const PHASE_STEPS: Partial<Record<BugReportProgress["phase"], number>> = {
  received: 0,
  acknowledged: 1,
  queued: 1,
  reopened: 1,
  merged: 4,
  live: 4,
  closed: 4,
  resolved: 5,
  dismissed: 5,
};

/** The full steps on the report page. The Reports list shows the short bar in ReportStatus. */
export function ReportProgressSteps({ progress }: { progress: BugReportProgress }) {
  const confirmed = reportProgressStep(progress);
  const current = PHASE_STEPS[progress.phase] ?? confirmed;
  const reviewed = progress.pullRequests.some((pull) => pull.reviewState === "approved");
  const { tone } = reportStatusView({ status: "open", progress });
  const labels = STEP_LABELS.map((label, index) => (index === current ? progress.label : label));
  return (
    <ol className="report-progress-steps" aria-label="Report progress" data-report-tone={tone}>
      {labels.map((label, index) => {
        // A closed report is not evidence that earlier work happened, so an earlier step is
        // complete only when the record confirms it. A merge does not prove a review.
        const state =
          index === current
            ? tone === "stuck"
              ? "blocked"
              : tone === "fixed" || tone === "declined"
                ? "done"
                : "current"
            : index === 0 || (index < current && confirmed > 1 && index <= confirmed && (index !== 3 || reviewed))
              ? "done"
              : "ahead";
        const description =
          state === "done"
            ? "Complete"
            : state === "current"
              ? "Underway"
              : state === "blocked"
                ? "Stuck"
                : "Not confirmed";
        return (
          <li key={index} data-state={state} aria-current={index === current ? "step" : undefined}>
            <span className="report-progress-dot" aria-hidden="true" />
            <span>
              {label}
              <span className="sr-only">: {description}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

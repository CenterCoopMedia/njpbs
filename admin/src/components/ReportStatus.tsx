import type { BugReportSummary } from "../lib/functions";
import { REPORT_BAR_PARTS, reportProgressStep, reportStatusView, type ReportTone } from "../lib/report-progress";
import { StatusBadge, type StatusTone } from "./ui/Primitives";

const BADGE_TONES: Record<ReportTone, StatusTone> = {
  new: "pending",
  working: "brand",
  action: "brand",
  stuck: "failed",
  fixed: "success",
  declined: "cancelled",
};

type ReportState = Pick<BugReportSummary, "status" | "progress">;

/** The report's one status label. The same chip heads the report page. */
export function ReportStatusChip({ report }: { report: ReportState }) {
  const { label, tone } = reportStatusView(report);
  return (
    <StatusBadge className="report-status-chip" data-report-tone={tone} icon={null} tone={BADGE_TONES[tone]}>
      {label}
    </StatusBadge>
  );
}

/** The status cell of a Reports list row: the label, the four-part bar and one sentence. */
export function ReportStatusSummary({ report }: { report: ReportState }) {
  const { progress } = report;
  const { tone } = reportStatusView(report);
  const confirmed = progress && progress.phase !== "dismissed" ? reportProgressStep(progress) : null;
  // A fixed report without a linked pull request has no recorded steps, so it has no bar.
  const step = progress?.phase === "resolved" && confirmed === 1 ? null : confirmed;
  return (
    <div className="report-status" data-report-tone={tone}>
      <ReportStatusChip report={report} />
      {step ? (
        <span
          className="report-status-bar"
          role="img"
          aria-label={`Step ${step} of ${REPORT_BAR_PARTS.length}: ${REPORT_BAR_PARTS[step - 1]}`}
        >
          {REPORT_BAR_PARTS.map((part, index) => (
            <span key={part} data-filled={index < step ? "true" : undefined} />
          ))}
        </span>
      ) : null}
      {progress ? <p className="report-status-sentence">{progress.detail}</p> : null}
    </div>
  );
}

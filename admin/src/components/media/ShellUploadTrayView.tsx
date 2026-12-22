import { useState } from "react";
import { Inspector } from "../ui/Inspector";
import { UploadTray, UploadTrayRows, type UploadTrayRow } from "./UploadTray";

const COMPACT_QUERY = "(max-width: 61.99rem)";

/** The shell tray's presentation. Narrow screens open the rows in a drawer from the tray pill. */
export function ShellUploadTrayView({
  attention,
  note,
  onRetryAll,
  rows,
  summary,
}: {
  attention?: boolean;
  note?: string;
  onRetryAll?: () => void;
  rows: readonly UploadTrayRow[];
  summary: string;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const closingDetails = (action: (() => void) | undefined) =>
    action &&
    (() => {
      setDetailsOpen(false);
      action();
    });
  return (
    <>
      <UploadTray
        announcement={summary}
        attention={attention}
        collapsed={collapsed}
        label="Upload progress in the background"
        note={note}
        onCollapsedChange={setCollapsed}
        onOpen={() => setDetailsOpen(true)}
        onRetryAll={onRetryAll}
        rows={rows}
        summary={summary}
      />
      <Inspector
        compactQuery={COMPACT_QUERY}
        closeLabel="Close uploads"
        heading={summary}
        label="Uploads"
        onClose={() => setDetailsOpen(false)}
        open={detailsOpen}
        resizable={false}
      >
        <UploadTrayRows
          label="Uploads"
          note={note}
          onRetryAll={onRetryAll}
          rows={rows.map((row) => ({
            ...row,
            onViewAsset: closingDetails(row.onViewAsset),
            onOpenRecycleBin: closingDetails(row.onOpenRecycleBin),
          }))}
        />
      </Inspector>
    </>
  );
}

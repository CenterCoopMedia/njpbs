import { useState } from "react";
import { Inspector } from "../ui/Inspector";
import { UploadTray, UploadTrayRows, type UploadTrayRow } from "./UploadTray";

const COMPACT_QUERY = "(max-width: 61.99rem)";

/** The shell tray's presentation. Narrow screens open the rows in a drawer from the tray pill. */
export function ShellUploadTrayView({
  attention,
  onRetryAll,
  rows,
  summary,
}: {
  attention?: boolean;
  onRetryAll?: () => void;
  rows: readonly UploadTrayRow[];
  summary: string;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  return (
    <>
      <UploadTray
        announcement={summary}
        attention={attention}
        collapsed={collapsed}
        label="Upload progress in the background"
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
          onRetryAll={onRetryAll}
          rows={rows.map((row) =>
            row.onViewAsset
              ? {
                  ...row,
                  onViewAsset: () => {
                    setDetailsOpen(false);
                    row.onViewAsset!();
                  },
                }
              : row,
          )}
        />
      </Inspector>
    </>
  );
}

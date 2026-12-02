import { lazy, Suspense, useCallback, useMemo, useSyncExternalStore } from "react";
import { loadPageFile } from "../../lib/page-file-load";
import { PageFileBoundary } from "../PageFileRecovery";
import { useBeforeUnload, useNavigate } from "react-router";
import { mediaImagesPath, mediaVoiceoversPath } from "../../lib/routes";
import {
  clearUploadRow,
  hasUnsavedUploadWork,
  stopUploadOwner,
  subscribeUploadBatches,
  uploadBatchRows,
  uploadOwnerMounted,
} from "../../lib/upload-batch-store";
import type { UploadTrayRow } from "./UploadTray";

// The tray shares a chunk with editor code, so the shell loads it only when a row needs it. If
// that chunk cannot load, a notice replaces the tray: the shell, its editor and the uploads stay,
// and staff can still see the progress and stop a running upload without a reload. The notice
// uses plain markup with the shared classes, and the tray builds asset links itself: the UI
// primitives and the media link helpers share the editor's chunk.
const ShellUploadTrayView = lazy(() => loadPageFile(() => import("./ShellUploadTrayView"))
  .then((module) => ({ default: module.ShellUploadTrayView })));

/** Library uploads whose upload form has closed, shown in every workspace until cleared. */
export function ShellUploadTray() {
  const rows = useSyncExternalStore(subscribeUploadBatches, uploadBatchRows);
  const navigate = useNavigate();
  // Files live in memory, so a reload loses every held file, including those in an open form.
  useBeforeUnload(useCallback((event: BeforeUnloadEvent) => {
    if (!hasUnsavedUploadWork()) return;
    event.preventDefault();
    event.returnValue = "";
  }, []));
  const closed = useMemo(() => rows.filter((row) => !uploadOwnerMounted(row.owner)), [rows]);
  if (closed.length === 0) return null;

  const total = closed.length;
  const uploaded = closed.filter((row) => row.status === "succeeded").length;
  const notUploaded = closed.filter((row) => row.status === "failed" || row.status === "cancelled").length;
  const activeIndex = closed.findIndex((row) => row.status === "uploading");
  const failedRows = closed.filter((row) => row.status === "failed" || row.status === "cancelled");
  const summary = activeIndex >= 0
    ? `Uploading ${activeIndex + 1} of ${total}`
    : closed.some((row) => row.status === "pending")
      ? `Uploaded ${uploaded} of ${total}`
      : notUploaded > 0
        ? `${notUploaded} of ${total} not uploaded`
        : `Uploaded ${uploaded} of ${total}`;
  const trayRows: UploadTrayRow[] = closed.map((row) => ({
    id: `${row.owner}:${row.id}`,
    name: row.name,
    status: row.status === "pending" ? "waiting" : row.status,
    message: row.message,
    ...(row.status === "uploading" ? { onStop: () => stopUploadOwner(row.owner) } : {}),
    ...(row.status !== "uploading" && row.status !== "pending"
      ? { onClear: () => clearUploadRow(row.owner, row.id) }
      : {}),
    ...(row.asset ? {
      onViewAsset: () => navigate(`${row.asset!.kind === "audio" ? mediaVoiceoversPath() : mediaImagesPath()}?asset=${encodeURIComponent(row.asset!.id)}`),
    } : {}),
  }));

  return (
    <PageFileBoundary automaticReload={false} fallback={() => (
      <div className="inline-message inline-message-warning" role="status">
        <strong className="inline-message-title">Upload list unavailable</strong>
        <div className="inline-message-copy">
          <p>{summary}. Uploads continue in the background. Do not reload the page: a reload discards them.</p>
          {failedRows.length > 0 ? (
            <ul>
              {failedRows.map((row) => <li key={`${row.owner}:${row.id}`}>{row.name}: {row.message ?? "Not uploaded."}</li>)}
            </ul>
          ) : null}
          {activeIndex >= 0 ? (
            <button type="button" className="button button-secondary" onClick={() => stopUploadOwner(closed[activeIndex].owner)}>Stop upload</button>
          ) : null}
        </div>
      </div>
    )}>
      <Suspense fallback={null}>
        <ShellUploadTrayView rows={trayRows} summary={summary} />
      </Suspense>
    </PageFileBoundary>
  );
}

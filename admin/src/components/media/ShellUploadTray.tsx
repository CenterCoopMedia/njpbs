import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { loadPageFile } from "../../lib/page-file-load";
import { PageFileBoundary } from "../PageFileRecovery";
import { Button, InlineMessage } from "../ui/Primitives";
import { useBeforeUnload, useNavigate } from "react-router";
import { mediaImagesPath, mediaRecycleBinPath, mediaVideosPath, mediaVoiceoversPath } from "../../lib/routes";
import {
  cancelQueuedUpload,
  clearUploadRow,
  placementRowState,
  recycleSavedUpload,
  uploadPlacementMessage,
  retryKeptUpload,
  sendKeptUploadAgain,
  stopUploadOwner,
  subscribeUploadBatches,
  uploadBatchRows,
  hiddenVideoTransfers,
  loadVideoShellRows,
  uploadOwnerMounted,
  uploadsKeptOnComputer,
  uploadWorkLostByReload,
  videoTransfersConnected,
} from "../../lib/upload-batch-store";
import { routeChosenFiles } from "../../lib/upload-router";
import { waitsForConnection } from "../../lib/upload-wait";
import type { UploadTrayRow } from "./UploadTray";
import "./UploadTrayDock.css";

// The tray shares a chunk with editor code, so the shell loads it only when a row needs it. If
// that chunk cannot load, a notice replaces the tray: the shell, its editor and the uploads stay,
// and staff can still see the progress and stop a running upload without a reload. The tray builds
// asset links itself, because the media link helper shares the editor's chunk.
const ShellUploadTrayView = lazy(() =>
  loadPageFile(() => import("./ShellUploadTrayView")).then((module) => ({ default: module.ShellUploadTrayView })),
);
// Video transfer code shares chunks with Media and the editor. Only Media starts a video transfer,
// and the video store announces itself when Media loads it, together with the shell's video rows.
const ShellVideoTransfers = lazy(() =>
  loadPageFile(loadVideoShellRows).then((module) => ({ default: module.ShellVideoTransfers })),
);

const KEPT_NOTE =
  "Files that did not upload stay on this computer until they upload, you remove them or you sign out. On a shared computer, sign out when you finish.";

/** The video rows could not load twice. The transfers continue, and their Videos page shows them. */
function VideoRowsUnavailable({ open }: { open: (path: string) => void }) {
  const summary = useSyncExternalStore(subscribeUploadBatches, hiddenVideoTransfers);
  if (!summary) return null;
  const sources = JSON.parse(summary) as { sourceId: string; fileName: string; uploading: number; waiting: number }[];
  const uploading = sources.some((source) => source.uploading > 0);
  const waiting = sources.some((source) => source.waiting > 0);
  const state =
    uploading && waiting
      ? " Some are still uploading, and some need you to resume or check them."
      : uploading
        ? " They are still uploading."
        : waiting
          ? " They need you to resume or check them."
          : "";
  return (
    <div className="media-upload-tray-dock">
      <InlineMessage tone="warning" title="Video uploads not shown here">
        <div>
          <p>
            Part of Boardwalk did not load, so this page cannot show your video uploads.{state} Open Videos to see and
            control them.
          </p>
          {sources.map(({ sourceId, fileName }, index) => {
            const shared = sources.filter((source) => source.fileName === fileName).length > 1;
            return (
              <Button key={sourceId} onClick={() => open(mediaVideosPath(sourceId))}>
                {sources.length === 1
                  ? "Open Videos"
                  : shared
                    ? `Open Videos for ${fileName} (library ${index + 1} of ${sources.length})`
                    : `Open Videos for ${fileName}`}
              </Button>
            );
          })}
        </div>
      </InlineMessage>
    </div>
  );
}

/** Uploads whose upload form or video panel has closed, shown in every workspace until cleared. */
export function ShellUploadTray({ canOpenRecycleBin = false }: { canOpenRecycleBin?: boolean }) {
  const rows = useSyncExternalStore(subscribeUploadBatches, uploadBatchRows);
  const kept = useSyncExternalStore(subscribeUploadBatches, uploadsKeptOnComputer);
  const videoLoaded = useSyncExternalStore(subscribeUploadBatches, videoTransfersConnected);
  const [videoRows, setVideoRows] = useState<readonly UploadTrayRow[]>([]);
  const navigate = useNavigate();
  const openPath = useCallback((path: string) => navigate(path), [navigate]);
  // Short results stack above the dock, and a focused card scrolls clear of it.
  const dock = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = dock.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      const height = element.getBoundingClientRect().height;
      root.style.setProperty("--shell-upload-dock-height", height > 0 ? `${height + 8}px` : "0px");
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--shell-upload-dock-height");
    };
  }, []);
  // A reload stops a running upload and loses the files of an open form. A file whose upload started
  // is kept in the browser, so it alone needs no warning.
  useBeforeUnload(
    useCallback((event: BeforeUnloadEvent) => {
      if (!uploadWorkLostByReload()) return;
      event.preventDefault();
      event.returnValue = "";
    }, []),
  );
  const closed = useMemo(() => rows.filter((row) => !uploadOwnerMounted(row.owner)), [rows]);
  const videoSource = videoLoaded ? (
    <PageFileBoundary automaticReload={false} fallback={() => <VideoRowsUnavailable open={openPath} />}>
      <Suspense fallback={null}>
        <ShellVideoTransfers open={openPath} onRows={setVideoRows} />
      </Suspense>
    </PageFileBoundary>
  ) : null;
  // One dock holds the video notice and the tray, so neither covers the other. It keeps one tree
  // shape whether or not the tray shows, so the video rows and their poll stay mounted.
  if (closed.length === 0 && videoRows.length === 0)
    return (
      <div className="shell-upload-dock" ref={dock}>
        {videoSource}
        {null}
      </div>
    );

  const libraryRows: UploadTrayRow[] = closed.map((row) => ({
    id: `${row.owner}:${row.id}`,
    name: row.name,
    status: row.status === "pending" ? "waiting" : row.status,
    message: row.placement
      ? [row.message, uploadPlacementMessage(row.placement)].filter(Boolean).join(" ")
      : (row.message ??
        (row.status === "succeeded" && row.asset
          ? `Uploaded to ${row.asset.kind === "audio" ? "Audio" : "Images"}`
          : row.status === "failed" || row.status === "cancelled"
            ? "Not uploaded."
            : undefined)),
    announceMessage:
      row.placement?.state === "failed" ||
      row.status === "failed" ||
      row.status === "cancelled" ||
      row.savedBeforeStop !== undefined,
    ...(row.status === "uploading" ? { onStop: () => stopUploadOwner(row.owner) } : {}),
    ...(row.queued ? { onStop: () => cancelQueuedUpload(row.owner, row.id) } : {}),
    ...(row.status !== "uploading" && row.status !== "pending"
      ? { onClear: () => clearUploadRow(row.owner, row.id) }
      : {}),
    // A row that did not upload drops its kept file too, so it reads Remove, as in the design.
    ...(row.status === "failed" || row.status === "cancelled"
      ? { clearText: "Remove", clearLabel: `Remove ${row.name}` }
      : {}),
    // A file that failed on its way is sent again from here. A file the server refused opens the
    // upload dialog with the details staff entered for it.
    ...(row.retryIn && (row.status === "failed" || row.status === "cancelled")
      ? {
          retryDetails: !row.sendAgain,
          onRetry: () => {
            if (row.sendAgain) {
              sendKeptUploadAgain(row.owner, row.id);
              return;
            }
            const file = retryKeptUpload(row.owner, row.id);
            if (file) routeChosenFiles([file]);
          },
        }
      : {}),
    ...(row.asset
      ? {
          onViewAsset: () =>
            navigate(
              `${row.asset!.kind === "audio" ? mediaVoiceoversPath() : mediaImagesPath()}?asset=${encodeURIComponent(row.asset!.id)}`,
            ),
        }
      : {}),
    ...(canOpenRecycleBin && row.binned && row.status === "failed"
      ? { onOpenRecycleBin: () => navigate(mediaRecycleBinPath(row.binned)) }
      : {}),
    ...(row.savedBeforeStop?.recycle
      ? {
          onRecycle: () => void recycleSavedUpload(row.owner, row.id),
          recycleDisabled: row.savedBeforeStop.recycling,
        }
      : {}),
    ...placementRowState(row.placement),
  }));
  // Rows that need staff come first, so a failed file is not below the ones that uploaded.
  const rank = (row: UploadTrayRow) =>
    row.status === "failed" || row.status === "cancelled" ? 0 : row.status === "unplaced" ? 1 : 2;
  const trayRows = [...libraryRows, ...videoRows].sort((left, right) => rank(left) - rank(right));
  const total = trayRows.length;
  const unplaced = trayRows.filter((row) => row.status === "unplaced").length;
  const uploaded = trayRows.filter((row) => row.status === "succeeded").length + unplaced;
  const failedRows = trayRows.filter((row) => row.status === "failed" || row.status === "cancelled");
  const activeIndex = trayRows.findIndex((row) => row.status === "uploading");
  const activeRow = activeIndex >= 0 ? trayRows[activeIndex] : undefined;
  // A video stops by pausing, so staff can resume it.
  const stopActive = activeRow?.onStop ?? activeRow?.onPause;
  // One failed file is named here too, because a collapsed tray shows only this line. The name comes last:
  // the line ends in an ellipsis on a phone, and the count and the failure must stay readable.
  const missing =
    failedRows.length === 1 ? `, not uploaded: ${failedRows[0].name}` : `, ${failedRows.length} files not uploaded`;
  const resendable = closed.filter((row) => row.sendAgain && (row.status === "failed" || row.status === "cancelled"));
  const retryAll =
    resendable.length > 1 ? () => resendable.forEach((row) => sendKeptUploadAgain(row.owner, row.id)) : undefined;
  // The row that waits can be far down the list, and a collapsed tray shows no rows.
  const waiting = trayRows.some((row) => row.status === "uploading" && waitsForConnection(row.message))
    ? "Waiting for the connection, "
    : "";
  const placing = unplaced > 0 ? `, ${unplaced} not added to the collection` : "";
  const summary = `${waiting}${uploaded} of ${total} done${placing}${failedRows.length > 0 ? missing : ""}`;

  return (
    <div className="shell-upload-dock" ref={dock}>
      {videoSource}
      {
        <PageFileBoundary
          automaticReload={false}
          fallback={() => (
            <div className="media-upload-tray-dock">
              <InlineMessage tone="warning" title="Upload list unavailable">
                <div>
                  <p>{summary}. Uploads continue in the background. Do not reload the page: a reload stops them.</p>
                  {failedRows.length > 0 ? (
                    <ul>
                      {failedRows.map((row) => (
                        <li key={row.id}>
                          {row.name}: {row.message ?? "Not uploaded."}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {stopActive ? <Button onClick={stopActive}>Stop upload</Button> : null}
                </div>
              </InlineMessage>
            </div>
          )}
        >
          <Suspense fallback={null}>
            <ShellUploadTrayView
              attention={failedRows.length + unplaced > 0}
              note={kept ? KEPT_NOTE : undefined}
              onRetryAll={retryAll}
              rows={trayRows}
              summary={summary}
            />
          </Suspense>
        </PageFileBoundary>
      }
    </div>
  );
}

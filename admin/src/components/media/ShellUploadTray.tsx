import { lazy, Suspense, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { loadPageFile } from "../../lib/page-file-load";
import { PageFileBoundary } from "../PageFileRecovery";
import { Button, InlineMessage } from "../ui/Primitives";
import { useBeforeUnload, useLocation, useNavigate, useNavigationType } from "react-router";
import { mediaImagesPath, mediaVideosPath, mediaVoiceoversPath } from "../../lib/routes";
import {
  clearUploadRow,
  hasUnsavedUploadWork,
  retryKeptUpload,
  stopUploadOwner,
  subscribeUploadBatches,
  uploadBatchRows,
  hiddenVideoTransfers,
  loadVideoShellRows,
  uploadOwnerMounted,
  videoTransfersConnected,
} from "../../lib/upload-batch-store";
import { routeChosenFiles } from "../../lib/upload-router";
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
export function ShellUploadTray() {
  const rows = useSyncExternalStore(subscribeUploadBatches, uploadBatchRows);
  const videoLoaded = useSyncExternalStore(subscribeUploadBatches, videoTransfersConnected);
  const [videoRows, setVideoRows] = useState<readonly UploadTrayRow[]>([]);
  const navigate = useNavigate();
  const openPath = useCallback((path: string) => navigate(path), [navigate]);
  const location = useLocation();
  const navigationType = useNavigationType();
  // Retry names its row in the navigation, and the file goes out once Media shows that tab, so
  // the tab staff leave never takes it. A blocked navigation, Back or a reload hands over nothing.
  useEffect(() => {
    const retry = (location.state as { retryUpload?: { owner: string; id: string } } | null)?.retryUpload;
    if (!retry || navigationType === "POP") return;
    const file = retryKeptUpload(retry.owner, retry.id);
    if (file) routeChosenFiles([file]);
  }, [location, navigationType]);
  // Files live in memory, so a reload loses every held file, including those in an open form.
  useBeforeUnload(
    useCallback((event: BeforeUnloadEvent) => {
      if (!hasUnsavedUploadWork()) return;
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
      <div className="shell-upload-dock">
        {videoSource}
        {null}
      </div>
    );

  const libraryRows: UploadTrayRow[] = closed.map((row) => ({
    id: `${row.owner}:${row.id}`,
    name: row.name,
    status: row.status === "pending" ? "waiting" : row.status,
    message: row.message,
    ...(row.status === "uploading" ? { onStop: () => stopUploadOwner(row.owner) } : {}),
    ...(row.status !== "uploading" && row.status !== "pending"
      ? { onClear: () => clearUploadRow(row.owner, row.id) }
      : {}),
    // Retry opens Media's upload form with the file and the details staff entered for it. The
    // Images form refuses WAV files, so those open in Audio.
    ...(row.retryIn && (row.status === "failed" || row.status === "cancelled")
      ? {
          onRetry: () =>
            navigate(row.retryIn === "audio" ? mediaVoiceoversPath() : mediaImagesPath(), {
              state: { retryUpload: { owner: row.owner, id: row.id } },
            }),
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
  }));
  const trayRows = [...libraryRows, ...videoRows];
  const total = trayRows.length;
  const uploaded = trayRows.filter((row) => row.status === "succeeded").length;
  const failedRows = trayRows.filter((row) => row.status === "failed" || row.status === "cancelled");
  const activeIndex = trayRows.findIndex((row) => row.status === "uploading");
  const activeRow = activeIndex >= 0 ? trayRows[activeIndex] : undefined;
  // A video stops by pausing, so staff can resume it.
  const stopActive = activeRow?.onStop ?? activeRow?.onPause;
  const summary =
    activeIndex >= 0
      ? `Uploading ${activeIndex + 1} of ${total}`
      : trayRows.some((row) => row.status === "waiting" || row.status === "ready" || row.status === "paused")
        ? `Uploaded ${uploaded} of ${total}`
        : failedRows.length > 0
          ? `${failedRows.length} of ${total} not uploaded`
          : `Uploaded ${uploaded} of ${total}`;

  return (
    <div className="shell-upload-dock">
      {videoSource}
      {
        <PageFileBoundary
          automaticReload={false}
          fallback={() => (
            <div className="media-upload-tray-dock">
              <InlineMessage tone="warning" title="Upload list unavailable">
                <div>
                  <p>{summary}. Uploads continue in the background. Do not reload the page: a reload discards them.</p>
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
            <ShellUploadTrayView rows={trayRows} summary={summary} />
          </Suspense>
        </PageFileBoundary>
      }
    </div>
  );
}

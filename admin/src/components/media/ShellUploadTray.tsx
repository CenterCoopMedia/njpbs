import { lazy, Suspense, useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { loadPageFile } from "../../lib/page-file-load";
import { PageFileBoundary } from "../PageFileRecovery";
import { Button, InlineMessage } from "../ui/Primitives";
import { useBeforeUnload, useLocation, useNavigate, useNavigationType } from "react-router";
import { mediaImagesPath, mediaVoiceoversPath } from "../../lib/routes";
import {
  clearUploadRow,
  hasUnsavedUploadWork,
  retryKeptUpload,
  stopUploadOwner,
  subscribeUploadBatches,
  uploadBatchRows,
  uploadOwnerMounted,
} from "../../lib/upload-batch-store";
import { routeChosenFiles } from "../../lib/upload-router";
import { subscribeVideoTransfers, updateVideoTransferReceipt, videoTransferQueues, videoTransferReceipts, type VideoTransferReceipt } from "../../lib/video-transfer-store";
import { useMediaProcessingPoll } from "../../lib/use-media-processing-poll";
import { sourceMediaStatusMatches } from "../../lib/use-source-media-asset-refresh";
import { shellVideoRows } from "./shell-video-rows";
import type { UploadTrayRow } from "./UploadTray";
import "./UploadTrayDock.css";

// The tray shares a chunk with editor code, so the shell loads it only when a row needs it. If
// that chunk cannot load, a notice replaces the tray: the shell, its editor and the uploads stay,
// and staff can still see the progress and stop a running upload without a reload. The tray builds
// asset links itself, because the media link helper shares the editor's chunk.
const ShellUploadTrayView = lazy(() => loadPageFile(() => import("./ShellUploadTrayView"))
  .then((module) => ({ default: module.ShellUploadTrayView })));

const MAX_STATUS_IDS = 100;

function processingReceiptsBySource(receipts: readonly VideoTransferReceipt[]) {
  const bySource = new Map<string, VideoTransferReceipt[]>();
  for (const receipt of receipts) {
    if (receipt.asset?.viewingCopy?.state !== "processing") continue;
    bySource.set(receipt.sourceId, [...bySource.get(receipt.sourceId) ?? [], receipt]);
  }
  return bySource;
}

/** Polls one source's processing viewing copies, like Media's upload results, until each settles. */
function VideoReceiptPoll({ sourceId, receipts }: { sourceId: string; receipts: readonly VideoTransferReceipt[] }) {
  // The status endpoint reads up to 100 IDs. Settled receipts leave this window, so later ones get
  // polled. Media's upload results use the same window. A queue holds at most 20 transfers, so more
  // than 100 viewing copies processing at once from one tab is not expected (coordinator decision,
  // Dec. 2, 2026: review finding on #282 row 2 rejected).
  const ids = useMemo(() => receipts.slice(0, MAX_STATUS_IDS).map((receipt) => receipt.asset!.id), [receipts]);
  useMediaProcessingPoll(`shell-video-receipts:${sourceId}`, sourceId, ids, receipts[0].getIdToken, ({ records }, requestedIds) => {
    const statuses = new Map(records.map((status) => [status.id, status]));
    for (const receipt of videoTransferReceipts()) {
      const asset = receipt.asset;
      if (!asset || asset.viewingCopy?.state !== "processing" || !requestedIds.includes(asset.id)) continue;
      const status = statuses.get(asset.id);
      const viewingCopy = status && sourceMediaStatusMatches(asset, status) ? status.viewingCopy : undefined;
      if (viewingCopy?.state !== "processing") updateVideoTransferReceipt(receipt.id, { ...asset, viewingCopy });
    }
  });
  return null;
}

/** Uploads whose upload form or video panel has closed, shown in every workspace until cleared. */
export function ShellUploadTray() {
  const rows = useSyncExternalStore(subscribeUploadBatches, uploadBatchRows);
  const videoQueues = useSyncExternalStore(subscribeVideoTransfers, videoTransferQueues);
  const videoReceipts = useSyncExternalStore(subscribeVideoTransfers, videoTransferReceipts);
  const navigate = useNavigate();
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
  useBeforeUnload(useCallback((event: BeforeUnloadEvent) => {
    if (!hasUnsavedUploadWork()) return;
    event.preventDefault();
    event.returnValue = "";
  }, []));
  const closed = useMemo(() => rows.filter((row) => !uploadOwnerMounted(row.owner)), [rows]);
  const videoRows = useMemo(() => shellVideoRows(videoQueues, videoReceipts, (path) => navigate(path)), [videoQueues, videoReceipts, navigate]);
  const processing = useMemo(() => processingReceiptsBySource(videoReceipts), [videoReceipts]);
  const polls = [...processing].map(([sourceId, items]) => <VideoReceiptPoll key={sourceId} sourceId={sourceId} receipts={items} />);
  if (closed.length === 0 && videoRows.length === 0) return null;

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
    ...(row.retryIn && (row.status === "failed" || row.status === "cancelled") ? {
      onRetry: () => navigate(row.retryIn === "audio" ? mediaVoiceoversPath() : mediaImagesPath(), {
        state: { retryUpload: { owner: row.owner, id: row.id } },
      }),
    } : {}),
    ...(row.asset ? {
      onViewAsset: () => navigate(`${row.asset!.kind === "audio" ? mediaVoiceoversPath() : mediaImagesPath()}?asset=${encodeURIComponent(row.asset!.id)}`),
    } : {}),
  }));
  const trayRows = [...libraryRows, ...videoRows];
  const total = trayRows.length;
  const uploaded = trayRows.filter((row) => row.status === "succeeded").length;
  const failedRows = trayRows.filter((row) => row.status === "failed" || row.status === "cancelled");
  const activeIndex = trayRows.findIndex((row) => row.status === "uploading");
  const activeRow = activeIndex >= 0 ? trayRows[activeIndex] : undefined;
  // A video stops by pausing, so staff can resume it.
  const stopActive = activeRow?.onStop ?? activeRow?.onPause;
  const summary = activeIndex >= 0
    ? `Uploading ${activeIndex + 1} of ${total}`
    : trayRows.some((row) => row.status === "waiting" || row.status === "ready" || row.status === "paused")
      ? `Uploaded ${uploaded} of ${total}`
      : failedRows.length > 0
        ? `${failedRows.length} of ${total} not uploaded`
        : `Uploaded ${uploaded} of ${total}`;

  return (
    <PageFileBoundary automaticReload={false} fallback={() => (
      <div className="media-upload-tray-dock"><InlineMessage tone="warning" title="Upload list unavailable">
        <div>
          <p>{summary}. Uploads continue in the background. Do not reload the page: a reload discards them.</p>
          {failedRows.length > 0 ? (
            <ul>
              {failedRows.map((row) => <li key={row.id}>{row.name}: {row.message ?? "Not uploaded."}</li>)}
            </ul>
          ) : null}
          {stopActive ? <Button onClick={stopActive}>Stop upload</Button> : null}
        </div>
      </InlineMessage></div>
    )}>
      {polls}
      <Suspense fallback={null}>
        <ShellUploadTrayView rows={trayRows} summary={summary} />
      </Suspense>
    </PageFileBoundary>
  );
}

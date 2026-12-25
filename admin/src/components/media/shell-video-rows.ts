import { mediaVideosPath } from "../../lib/routes";
import { openUploadDialog } from "../../lib/upload-dialog-store";
import { VIDEO_UPLOAD_ACCEPT, videoUploadCompletionMessage } from "../../lib/upload-destination";
import {
  clearVideoTransferReceipt,
  MAX_ACTIVE_TRANSFERS,
  metadataFor,
  type VideoTransferQueue,
  type VideoTransferReceipt,
} from "../../lib/video-transfer-store";
import { placementRowState, uploadPlacementMessage } from "../../lib/upload-batch-store";
import type { UploadTrayRow } from "./UploadTray";

/**
 * Shell tray rows for video queues whose upload dialog has closed (#282, #1490). Staff can pause,
 * resume, retry and cancel here. Details to review open the upload dialog; a file the tab lost
 * (after a reload) is chosen again from the row.
 */
export function chooseFileAgain(queue: VideoTransferQueue, id: string) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = VIDEO_UPLOAD_ACCEPT;
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) queue.resumeWithFile(id, file);
  });
  input.click();
}

export function shellVideoRows(
  queues: readonly VideoTransferQueue[],
  receipts: readonly VideoTransferReceipt[],
  open: (path: string) => void,
): UploadTrayRow[] {
  const transferRows = queues
    .filter((queue) => !queue.panelOpen)
    .flatMap((queue) => {
      const { transfers, states, active, cancelingIds, isClearing, ownsQueue } = queue.getSnapshot();
      const slotsFull = active.length >= MAX_ACTIVE_TRANSFERS;
      const rows = transfers.map((row): UploadTrayRow => {
        const state = states[row.id];
        const running = active.includes(row.id);
        const canceling = cancelingIds.includes(row.id);
        const legacy = !row.session && row.startRequested === undefined;
        const phase = state?.phase ?? (row.session ? "paused" : "ready");
        const prepared = !row.session && row.startRequested === false && !row.queued;
        const queued = !row.session && row.startRequested === false && Boolean(row.queued);
        const disabled = !ownsQueue || isClearing || canceling;
        const cancel = { onCancel: () => queue.startCancel(row), cancelDisabled: disabled };
        const openVideos = queue.hasFile(row.id)
          ? {
              onResume: () => openUploadDialog({ videoSourceId: queue.sourceId }),
              resumeLabel: `Review details for ${row.name}`,
              resumeText: "Review details",
            }
          : {
              onResume: () => chooseFileAgain(queue, row.id),
              resumeDisabled: disabled,
              resumeLabel: `Choose ${row.name} again to resume`,
              resumeText: "Choose file",
            };
        let actions: Partial<UploadTrayRow>;
        if (legacy) {
          actions = {
            onClear: () => queue.startCancel(row),
            clearDisabled: disabled,
            clearLabel: `Remove saved transfer ${row.name}`,
            clearText: "Remove",
          };
        } else if (running) {
          actions = { onPause: () => queue.pause(row.id), pauseDisabled: disabled, ...cancel };
        } else if (queued) {
          actions = cancel;
        } else if (prepared || !queue.hasFile(row.id)) {
          actions = { ...openVideos, ...cancel };
        } else if (phase === "error") {
          actions = { onRetry: () => queue.resume(row), retryDisabled: disabled || slotsFull, ...cancel };
        } else {
          actions = {
            onResume: () => queue.resume(row),
            resumeDisabled: disabled || slotsFull || !metadataFor(row).name,
            ...cancel,
          };
        }
        const progress = Math.min(100, Math.floor(((state?.bytes ?? 0) / row.size) * 100));
        return {
          id: `video:${queue.key}:${row.id}`,
          name: row.name,
          status:
            canceling || running
              ? "uploading"
              : phase === "error"
                ? "failed"
                : phase === "paused"
                  ? "paused"
                  : prepared
                    ? "ready"
                    : "waiting",
          ...(["uploading", "reconnecting", "paused"].includes(phase) ? { progress } : {}),
          ...(state?.error
            ? { message: state.error }
            : canceling
              ? { message: "Canceling upload." }
              : phase === "reconnecting"
                ? { message: state?.message }
                : phase === "finishing"
                  ? { message: "Uploaded. Checking the file." }
                  : phase === "waiting"
                    ? { message: "Waiting for its turn. Keep this tab open." }
                    : queued
                      ? { message: "Waiting for another upload to finish." }
                      : {}),
          ...actions,
        };
      });
      return rows;
    });
  const receiptRows = receipts.map((receipt): UploadTrayRow => {
    const videosPage = mediaVideosPath(receipt.sourceId);
    const clear = {
      onClear: () => clearVideoTransferReceipt(receipt.id),
      clearLabel: `Dismiss ${receipt.fileName}`,
    };
    if (!receipt.asset) {
      return {
        id: `video-receipt:${receipt.id}`,
        name: receipt.fileName,
        ...(receipt.uploaded
          ? { status: "succeeded", message: receipt.uploaded, announceMessage: true }
          : { status: "failed", message: receipt.error }),
        onResume: () => open(videosPage),
        resumeLabel: `Open Videos to check ${receipt.fileName}`,
        resumeText: "Open Videos",
        ...clear,
      };
    }
    const asset = receipt.asset;
    return {
      id: `video-receipt:${receipt.id}`,
      name: receipt.fileName,
      status: "succeeded",
      // A status for another file version (Replace file during the wait) leaves the outcome unknown.
      message: [
        asset.viewingCopy
          ? videoUploadCompletionMessage(asset)
          : `${asset.name} uploaded. Viewing copy status unavailable.`,
        receipt.placement ? uploadPlacementMessage(receipt.placement) : "",
      ]
        .filter(Boolean)
        .join(" "),
      announceMessage: true,
      onViewAsset: () => open(`${videosPage}?asset=${encodeURIComponent(asset.id)}`),
      ...clear,
      ...placementRowState(receipt.placement),
    };
  });
  return [...transferRows, ...receiptRows];
}

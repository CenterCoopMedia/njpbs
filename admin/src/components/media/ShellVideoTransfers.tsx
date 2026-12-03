import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { useMediaProcessingPoll } from "../../lib/use-media-processing-poll";
import { sourceMediaStatusMatches } from "../../lib/use-source-media-asset-refresh";
import {
  newestVideoTransferReceipt,
  subscribeVideoTransfers,
  updateVideoTransferReceipt,
  videoTransferQueues,
  videoTransferReceipts,
  type VideoTransferReceipt,
} from "../../lib/video-transfer-store";
import { shellVideoRows } from "./shell-video-rows";
import type { UploadTrayRow } from "./UploadTray";

// The status endpoint reads up to 100 IDs. Settled receipts leave this window, so later ones get
// polled. Media's upload results use the same window. A queue holds at most 20 transfers, so more
// than 100 viewing copies processing at once from one tab is not expected (coordinator decision,
// Dec. 2, 2026: review finding on #282 row 2 rejected).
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

/** Hands the shell tray its video rows and follows processing viewing copies of video receipts. */
export function ShellVideoTransfers({ open, onRows }: {
  open: (path: string) => void;
  /** The rows, and the message of the receipt added or changed last, for the tray to announce. */
  onRows: (rows: readonly UploadTrayRow[], newestResult?: string) => void;
}) {
  const queues = useSyncExternalStore(subscribeVideoTransfers, videoTransferQueues);
  const receipts = useSyncExternalStore(subscribeVideoTransfers, videoTransferReceipts);
  const newestId = useSyncExternalStore(subscribeVideoTransfers, newestVideoTransferReceipt);
  const rows = useMemo(() => shellVideoRows(queues, receipts, open), [queues, receipts, open]);
  const newestResult = rows.find((row) => row.id === `video-receipt:${newestId}`)?.message;
  // Before paint, so the tray never shows a row that a panel or a finished transfer replaced.
  useLayoutEffect(() => { onRows(rows, newestResult); }, [rows, newestResult, onRows]);
  useLayoutEffect(() => () => onRows([]), [onRows]);
  const processing = useMemo(() => processingReceiptsBySource(receipts), [receipts]);
  return <>{[...processing].map(([sourceId, items]) => <VideoReceiptPoll key={sourceId} sourceId={sourceId} receipts={items} />)}</>;
}

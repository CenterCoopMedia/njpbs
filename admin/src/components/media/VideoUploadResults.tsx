import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { mediaPermalink } from "../../lib/media-permalink";
import { mediaVideosPath } from "../../lib/routes";
import type { VideoUploadResult } from "../../lib/source-media-upload";
import { useMediaProcessingPoll } from "../../lib/use-media-processing-poll";
import { sourceMediaStatusMatches } from "../../lib/use-source-media-asset-refresh";
import { UploadTrayRows } from "./UploadTray";

// Only ready receipts are trimmed to this count. The status endpoint reads up to 100 asset IDs at once.
const MAX_RECENT_UPLOADS = 100;
const VIEWING_COPY_MESSAGES = {
  processing: "Viewing copy processing.",
  ready: "Ready to view.",
  failed: "Viewing copy failed. Open the video to check options for the original.",
  not_prepared: "No viewing copy was prepared. Open the video to check the original.",
};

interface UploadReceipt {
  fileName: string;
  asset: VideoUploadResult;
}

// Receipt states: a processing viewing copy becomes ready or needs follow-up when the status poll
// answers. A receipt that needs follow-up (failed, not prepared or unknown viewing copy) stays
// listed until staff dismiss it or open its video; either action removes it.
function needsFollowUp(asset: VideoUploadResult): boolean {
  const state = asset.viewingCopy?.state;
  return asset.collectionPlacement === "unavailable" || (state !== "ready" && state !== "processing");
}

const RecordUpload = createContext<((fileName: string, asset: VideoUploadResult) => void) | null>(null);
export function useRecordVideoUpload() {
  return useContext(RecordUpload);
}

/** Polls one source's processing viewing copies; the status endpoint reads one source at a time. */
function ReceiptStatusPoll({
  scope,
  sourceId,
  ids,
  getIdToken,
  onResult,
}: {
  scope: string;
  sourceId: string;
  ids: string[];
  getIdToken: () => Promise<string>;
  onResult: Parameters<typeof useMediaProcessingPoll>[4];
}) {
  useMediaProcessingPoll(`${scope}:${sourceId}`, sourceId, ids, getIdToken, onResult);
  return null;
}

/** Own completed receipts while transfer panels open, close or move between media tabs. */
export function VideoUploadResults({
  userId,
  getIdToken,
  children,
}: {
  userId: string;
  getIdToken: () => Promise<string>;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const [receipts, setReceipts] = useState<UploadReceipt[]>([]);
  const [open, setOpen] = useState(true);
  const recordUpload = useCallback((fileName: string, asset: VideoUploadResult) => {
    setReceipts((previous) => {
      const next = [{ fileName, asset }, ...previous.filter((receipt) => receipt.asset.id !== asset.id)];
      // Only ready receipts are trimmed. Processing receipts wait for their outcome, and
      // results that need follow-up wait for staff.
      const canTrim = ({ asset }: UploadReceipt) => asset.viewingCopy?.state === "ready" && !needsFollowUp(asset);
      const ready = next.filter(canTrim).slice(0, MAX_RECENT_UPLOADS);
      return next.filter((receipt) => !canTrim(receipt) || ready.includes(receipt));
    });
  }, []);
  const remove = (assetId: string) =>
    setReceipts((previous) => previous.filter((receipt) => receipt.asset.id !== assetId));
  const followUps = receipts.filter(({ asset }) => needsFollowUp(asset));
  const ordered = [...followUps, ...receipts.filter(({ asset }) => !needsFollowUp(asset))];
  // A new result that needs follow-up reopens the list so it is not hidden under a closed summary.
  const followUpCount = useRef(0);
  useEffect(() => {
    if (followUps.length > followUpCount.current) setOpen(true);
    followUpCount.current = followUps.length;
  }, [followUps.length]);
  const pendingBySource = new Map<string, string[]>();
  for (const { asset } of receipts) {
    if (asset.viewingCopy?.state !== "processing") continue;
    pendingBySource.set(asset.sourceId, [...(pendingBySource.get(asset.sourceId) ?? []), asset.id]);
  }
  const applyStatuses: Parameters<typeof useMediaProcessingPoll>[4] = ({ records }, requestedIds) => {
    const currentStatuses = new Map(records.map((status) => [status.id, status]));
    const checked = new Set(requestedIds);
    setReceipts((previous) =>
      previous.map((receipt) => {
        const { asset } = receipt;
        if (!checked.has(asset.id) || asset.viewingCopy?.state !== "processing") return receipt;
        const status = currentStatuses.get(asset.id);
        const viewingCopy = status && sourceMediaStatusMatches(asset, status) ? status.viewingCopy : undefined;
        if (viewingCopy?.state === "processing") return receipt;
        return { ...receipt, asset: { ...asset, viewingCopy } };
      }),
    );
  };

  return (
    <RecordUpload.Provider value={recordUpload}>
      {[...pendingBySource].map(([sourceId, ids]) => (
        <ReceiptStatusPoll
          key={sourceId}
          scope={`upload-results:${userId}`}
          sourceId={sourceId}
          ids={ids.slice(0, MAX_RECENT_UPLOADS)}
          getIdToken={getIdToken}
          onResult={applyStatuses}
        />
      ))}
      {receipts.length > 0 ? (
        <details
          className="panel video-upload-results"
          open={open}
          onToggle={(event) => setOpen(event.currentTarget.open)}
        >
          <summary>Recent video uploads</summary>
          <div className="video-upload-results-list">
            <UploadTrayRows
              label="Completed video uploads"
              rows={ordered.map(({ asset, fileName }) => {
                const state = asset.viewingCopy?.state;
                const viewing = state ? VIEWING_COPY_MESSAGES[state] : "Viewing copy status unavailable.";
                const followUp = needsFollowUp(asset);
                const placement =
                  asset.collectionPlacement === "added"
                    ? " Added to the selected collection."
                    : asset.collectionPlacement === "unavailable"
                      ? " The selected collection became unavailable."
                      : "";
                return {
                  id: asset.id,
                  name: fileName,
                  status: "succeeded",
                  message: viewing + placement,
                  announceMessage: true,
                  onClear: followUp ? () => remove(asset.id) : undefined,
                  clearLabel: `Dismiss ${fileName}`,
                  clearText: "Dismiss",
                  onViewAsset:
                    state === "processing"
                      ? undefined
                      : () => {
                          if (followUp) remove(asset.id);
                          navigate(mediaPermalink(mediaVideosPath(asset.sourceId), asset.id));
                        },
                };
              })}
            />
          </div>
        </details>
      ) : null}
      {children}
    </RecordUpload.Provider>
  );
}

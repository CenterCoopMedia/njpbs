import { useMemo, useRef, useSyncExternalStore } from "react";
import { subscribeUploadBatches, uploadBatchRows } from "../../lib/upload-batch-store";
import { subscribeVideoTransfers, videoTransferQueues, videoTransferReceipts } from "../../lib/video-transfer-store";
import { Icon } from "../ui/Icon";
import "./UploadProgressCards.css";

export interface UploadProgressCard {
  id: string;
  name: string;
  kind: "image" | "document" | "video" | "audio";
  /** Whole percent sent; absent when the upload reports no byte progress. */
  percent?: number;
  waiting?: boolean;
  /** Uploaded: the card holds its place until the list that holds the real item lands. */
  done?: boolean;
  assetId?: string;
}

// Uploads into the library on screen show as the grid's first cards while they run (#1490). The
// row joins the media grid's layout (rows are display: contents). A finished card stays until
// the caller's list changes. Staff can open a finished video by id while the list catches up.
export function UploadProgressCards({
  cards,
  onOpen,
}: {
  cards: readonly UploadProgressCard[];
  onOpen?: (assetId: string) => void;
}) {
  if (cards.length === 0) return null;
  return (
    <div aria-label="Uploads in progress" className="media-grid-row media-upload-cards" role="row">
      <p className="media-upload-cards-hint" role="gridcell">
        New uploads appear first while they process.
      </p>
      {cards.map(({ assetId, ...card }) => (
        <div className="media-grid-cell" key={card.id} role="gridcell">
          <div
            className="media-tile media-upload-card"
            data-kind={card.kind}
            data-surface={card.kind === "video" ? "video" : undefined}
          >
            <div className="media-tile-caption">
              <h3 className="media-tile-name">{card.name}</h3>
              <span className="media-tile-status">
                {card.waiting ? (
                  "Waiting to upload"
                ) : card.done ? (
                  <>
                    <progress aria-label={`${card.name} upload progress`} max={100} value={100} />
                    {assetId && onOpen ? (
                      <button
                        type="button"
                        className="media-tile-open"
                        onClick={() => onOpen(assetId)}
                        aria-label={`Open ${card.name}`}
                      >
                        Open
                      </button>
                    ) : (
                      "Uploaded"
                    )}
                  </>
                ) : (
                  <>
                    <progress aria-label={`${card.name} upload progress`} max={100} value={card.percent} />
                    {card.percent === undefined ? "Uploading" : `Uploading ${card.percent}%`}
                  </>
                )}
              </span>
            </div>
            <div aria-hidden="true" className="media-tile-thumb">
              <span className="media-tile-placeholder">
                <Icon name={CARD_ICONS[card.kind]} />
              </span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

const CARD_ICONS = { image: "image", document: "file", video: "video", audio: "microphone" } as const;
const BEFORE_MOUNT = Symbol("before mount");

/**
 * Which finished uploads still hold a card: those that finished while `list` was on screen. An
 * upload that finished before this grid mounted is already in its list.
 */
function useHeldUntilListChanges(finished: readonly string[], list: unknown): (id: string) => boolean {
  const seen = useRef<Map<string, unknown> | null>(null);
  if (seen.current === null) seen.current = new Map(finished.map((id) => [id, BEFORE_MOUNT]));
  const map = seen.current;
  for (const id of finished) if (!map.has(id)) map.set(id, list);
  return (id) => map.get(id) === list;
}

/**
 * Videos sending to this source, those queued to start by themselves, and those that landed
 * until `list` (the loaded page) is replaced.
 */
export function useVideoUploadCards(sourceId: string, list: unknown): readonly UploadProgressCard[] {
  const queues = useSyncExternalStore(subscribeVideoTransfers, videoTransferQueues);
  const receipts = useSyncExternalStore(subscribeVideoTransfers, videoTransferReceipts);
  const landed = receipts.filter((receipt) => receipt.sourceId === sourceId && !receipt.error);
  const held = useHeldUntilListChanges(
    landed.map((receipt) => receipt.id),
    list,
  );
  const running = useMemo(
    () =>
      queues
        .filter((queue) => queue.sourceId === sourceId)
        .flatMap((queue) => {
          const { active, cancelingIds, states, transfers } = queue.getSnapshot();
          return transfers
            .filter((row) => (active.includes(row.id) && !cancelingIds.includes(row.id)) || row.queued)
            .map((row): UploadProgressCard => {
              const sending = active.includes(row.id);
              const bytes = states[row.id]?.bytes ?? 0;
              return {
                id: row.id,
                name: row.draft?.name || row.name,
                kind: "video",
                waiting: !sending,
                percent: sending && row.size > 0 ? Math.min(100, Math.floor((bytes / row.size) * 100)) : undefined,
              };
            });
        }),
    [queues, sourceId],
  );
  const finished = landed
    .filter((receipt) => held(receipt.id) && !running.some((card) => card.id === receipt.id))
    .map((receipt): UploadProgressCard => ({
      id: receipt.id,
      name: receipt.fileName,
      kind: "video",
      done: true,
      assetId: receipt.asset?.id,
    }));
  return [...finished, ...running];
}

/**
 * The library file sending to this Media tab, and those that finished until `list` is replaced.
 * Library uploads report no byte progress.
 */
export function useLibraryUploadCards(tab: "images" | "audio", list: unknown): readonly UploadProgressCard[] {
  const all = useSyncExternalStore(subscribeUploadBatches, uploadBatchRows);
  const rows = all.filter((row) => row.kind && (row.kind === "audio") === (tab === "audio"));
  const key = (row: { owner: string; id: string }) => `${row.owner}:${row.id}`;
  const held = useHeldUntilListChanges(rows.filter((row) => row.status === "succeeded").map(key), list);
  return rows
    .filter((row) => row.status === "uploading" || (row.status === "succeeded" && held(key(row))))
    .map((row) => ({ id: key(row), name: row.name, kind: row.kind!, done: row.status === "succeeded" }));
}

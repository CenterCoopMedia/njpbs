import { useMemo, useSyncExternalStore } from "react";
import { subscribeUploadBatches, uploadBatchRows } from "../../lib/upload-batch-store";
import { subscribeVideoTransfers, videoTransferQueues } from "../../lib/video-transfer-store";
import { Icon } from "../ui/Icon";
import "./UploadProgressCards.css";

export interface UploadProgressCard {
  id: string;
  name: string;
  kind: "image" | "video" | "audio";
  /** Whole percent sent; absent when the upload reports no byte progress. */
  percent?: number;
  waiting?: boolean;
}

// Uploads into the library on screen show as the grid's first cards while they run (#1490). The
// row joins the media grid's layout (rows are display: contents), but the cards are not media
// items: no tab stop, no selection and no viewer. The tray keeps the actions.
export function UploadProgressCards({ cards }: { cards: readonly UploadProgressCard[] }) {
  if (cards.length === 0) return null;
  return (
    <div aria-label="Uploads in progress" className="media-grid-row media-upload-cards" role="row">
      <p className="media-upload-cards-hint" role="gridcell">
        New uploads appear first while they process.
      </p>
      {cards.map((card) => (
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
                <Icon name={card.kind === "video" ? "video" : card.kind === "audio" ? "microphone" : "image"} />
              </span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Videos sending to this source, and those queued to start by themselves. */
export function useVideoUploadCards(sourceId: string): readonly UploadProgressCard[] {
  const queues = useSyncExternalStore(subscribeVideoTransfers, videoTransferQueues);
  return useMemo(
    () =>
      queues
        .filter((queue) => queue.sourceId === sourceId)
        .flatMap((queue) => {
          const { active, cancelingIds, states, transfers } = queue.getSnapshot();
          return transfers
            .filter((row) => (active.includes(row.id) && !cancelingIds.includes(row.id)) || row.queued)
            .map((row): UploadProgressCard => {
              const running = active.includes(row.id);
              const bytes = states[row.id]?.bytes ?? 0;
              return {
                id: `${queue.key}:${row.id}`,
                name: row.draft?.name || row.name,
                kind: "video",
                waiting: !running,
                percent: running && row.size > 0 ? Math.min(100, Math.floor((bytes / row.size) * 100)) : undefined,
              };
            });
        }),
    [queues, sourceId],
  );
}

/** The library file sending to this Media tab. Library uploads report no byte progress. */
export function useLibraryUploadCards(tab: "images" | "audio"): readonly UploadProgressCard[] {
  const rows = useSyncExternalStore(subscribeUploadBatches, uploadBatchRows);
  return useMemo(
    () =>
      rows
        .filter((row) => row.status === "uploading" && row.tab === tab)
        .map((row) => ({ id: `${row.owner}:${row.id}`, name: row.name, kind: tab === "audio" ? "audio" : "image" })),
    [rows, tab],
  );
}

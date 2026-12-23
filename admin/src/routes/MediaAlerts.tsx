import type { RefObject } from "react";
import { Link } from "react-router";
import { CommentRecord, ITEM_ICONS } from "../components/media/CommentRecord";
import { AsyncActionButton } from "../components/ui/Primitives";
import { itemCommentLink } from "../lib/comment-link";
import { mediaPermalink } from "../lib/media-permalink";
import { mediaCollectionsPath, mediaVideosPath } from "../lib/routes";
import { videoVersionFailure } from "../lib/video-version-text";
import { commentTime } from "../lib/media-comment-labels";
import type { MediaAlert } from "../lib/media-feedback";

const ALERT_TEXT: Record<Exclude<MediaAlert["kind"], "video_version">, string> = {
  assignment: "assigned you this",
  mention: "mentioned you",
  reply: "replied",
  resolved: "resolved your thread",
  reopened: "reopened your thread",
  collection_shared: "shared a collection",
};

type VideoVersionAlert = Extract<MediaAlert, { kind: "video_version" }>;

function videoVersionText({ outcome, scope, restores }: VideoVersionAlert): string {
  const version = scope === "viewing_copy" ? "viewing copy" : "file";
  if (restores) return `The previous ${version} ${outcome === "in_use" ? "is in use again" : "was not restored"}`;
  if (outcome === "review") return `The new ${version} is ready to watch`;
  return `The new ${version} ${outcome === "in_use" ? "is in use" : "did not go into use"}`;
}

export function mediaAlertText(alert: MediaAlert): string {
  if (alert.kind === "video_version") return videoVersionText(alert);
  return `${alert.by.name} ${ALERT_TEXT[alert.kind]}`;
}

export function mediaAlertLink(alert: MediaAlert): string {
  if (alert.kind === "video_version") return mediaPermalink(mediaVideosPath(alert.ref.sourceId), alert.ref.id);
  return alert.kind === "collection_shared"
    ? mediaCollectionsPath(alert.collectionId)
    : itemCommentLink(alert.ref, alert.itemKind, alert.commentId);
}

/** A video version that waits or failed says what to do next. A comment opens in full. */
function MediaAlertDetail({ alert }: { alert: MediaAlert }) {
  if (alert.kind === "collection_shared") return null;
  if (alert.kind !== "video_version") return <p className="media-comment-text">{alert.text}</p>;
  if (alert.outcome === "review")
    return (
      <p>
        Readers still get the current video. Open the video and choose Watch and choose, under File versions in its
        details.
      </p>
    );
  if (alert.outcome !== "failed") return null;
  return <p>{videoVersionFailure(alert.scope === "viewing_copy", alert.errorCode)}</p>;
}

/** Clears every alert read so far, with the New marks in the assigned list. */
export function ClearAllAlerts({ clearing, onClearAll }: { clearing: boolean; onClearAll: () => void }) {
  return (
    <AsyncActionButton
      label="Clear all"
      pending={clearing}
      pendingAnnouncement="Clearing media alerts."
      pendingLabel="Clearing…"
      onClick={onClearAll}
    />
  );
}

/**
 * The reader's media alerts. An alert leaves the list when they open it or clear it. `alerts` can be
 * empty while older ones wait: then every alert read so far is a New mark in the assigned list.
 */
export function MediaAlerts({
  alerts,
  more,
  heading,
  clearing,
  onClear,
  onClearAll,
  onOpen,
}: {
  alerts: MediaAlert[];
  more: boolean;
  heading: RefObject<HTMLHeadingElement>;
  clearing: boolean;
  onClear: (ids: string[]) => void;
  onClearAll: () => void;
  onOpen: (ids: string[]) => void;
}) {
  return (
    <section className="layout-section" aria-labelledby="media-alerts-heading">
      <div className="layout-heading media-comments-heading">
        <h2 id="media-alerts-heading" ref={heading} tabIndex={-1}>
          New for you
        </h2>
        <ClearAllAlerts clearing={clearing} onClearAll={onClearAll} />
      </div>
      {alerts.length > 0 ? (
        <ul className="layout-records">
          {alerts.map((alert) => (
            <CommentRecord
              key={alert.id}
              icon={alert.kind === "collection_shared" ? "folder" : ITEM_ICONS[alert.itemKind]}
              thumbnail={alert.kind === "collection_shared" ? null : alert.itemThumbnail}
              title={
                <Link to={mediaAlertLink(alert)} onClick={() => onOpen([alert.id])}>
                  {mediaAlertText(alert)}
                </Link>
              }
              clear={{
                label: `Clear: ${mediaAlertText(alert)}, ${alert.itemName}`,
                pending: clearing,
                onClear: () => onClear([alert.id]),
              }}
            >
              <MediaAlertDetail alert={alert} />
              <p>
                {alert.itemName} · <span className="media-comment-time">{commentTime(alert.createdAt)}</span>
              </p>
            </CommentRecord>
          ))}
        </ul>
      ) : null}
      {more ? <p>Older alerts appear here after you clear these.</p> : null}
    </section>
  );
}

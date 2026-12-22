import { useState, type RefObject } from "react";
import { Link } from "react-router";
import { AsyncActionButton, Button, InlineMessage } from "../components/ui/Primitives";
import { itemCommentLink } from "../lib/comment-link";
import { mediaCollectionsPath } from "../lib/routes";
import { commentTime } from "../lib/media-comment-labels";
import type { MediaAlert } from "../lib/media-feedback";

const ALERT_TEXT: Record<MediaAlert["kind"], string> = {
  assignment: "assigned you a comment",
  mention: "mentioned you",
  reply: "replied in a thread you are part of",
  resolved: "marked your thread resolved",
  reopened: "reopened your thread",
  collection_shared: "shared a collection with you",
};

export function mediaAlertLink(alert: MediaAlert): string {
  return alert.kind === "collection_shared"
    ? mediaCollectionsPath(alert.collectionId)
    : itemCommentLink(alert.ref, alert.itemKind, alert.commentId);
}

/** The reader's media alerts. An alert leaves the list when they open it or clear it. */
export function MediaAlerts({
  alerts,
  more,
  heading,
  onClear,
  onOpen,
}: {
  alerts: MediaAlert[];
  more: boolean;
  heading: RefObject<HTMLHeadingElement>;
  /** Clears alerts on the server, then takes them off the list. */
  onClear: (ids: string[]) => Promise<void>;
  onOpen: (id: string) => void;
}) {
  const [clearing, setClearing] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);

  async function clear(ids: string[]) {
    if (clearing.length) return;
    setFailed(false);
    setClearing(ids);
    try {
      await onClear(ids);
    } catch {
      setFailed(true);
    } finally {
      setClearing([]);
    }
  }

  return (
    <section className="assigned-comments" aria-labelledby="media-alerts-heading">
      <div className="media-alerts-heading">
        <h2 id="media-alerts-heading" ref={heading} tabIndex={-1}>
          New for you
        </h2>
        <AsyncActionButton
          label="Clear all"
          pending={clearing.length > 0}
          pendingAnnouncement="Clearing media alerts."
          pendingLabel="Clearing…"
          onClick={() => void clear(alerts.map(({ id }) => id))}
        />
      </div>
      {failed ? <InlineMessage tone="error">The alerts could not be cleared. Try again.</InlineMessage> : null}
      <ul className="assigned-comments-list">
        {alerts.map((alert) => (
          <li className="assigned-comment media-alert" key={alert.id}>
            <div>
              <h3>
                <Link to={mediaAlertLink(alert)} onClick={() => onOpen(alert.id)}>
                  {alert.by.name} {ALERT_TEXT[alert.kind]}
                </Link>
              </h3>
              <p className="assigned-comment-meta">
                {alert.itemName} · {commentTime(alert.createdAt)}
              </p>
              {alert.kind === "collection_shared" ? null : (
                <p className="assigned-comment-text media-alert-text">{alert.text}</p>
              )}
            </div>
            <Button
              variant="ghost"
              aria-disabled={clearing.length > 0}
              aria-label={`Clear: ${alert.by.name} ${ALERT_TEXT[alert.kind]}, ${alert.itemName}`}
              onClick={() => void clear([alert.id])}
            >
              Clear
            </Button>
          </li>
        ))}
      </ul>
      {more ? <p className="assigned-comments-help">Older alerts appear here after you clear these.</p> : null}
    </section>
  );
}

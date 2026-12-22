import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";
import { Button, EmptyState, InlineMessage } from "../components/ui/Primitives";
import {
  clearMediaAlerts,
  listAssignedMediaComments,
  listMediaAlerts,
  type AssignedMediaComment,
  type MediaAlert,
} from "../lib/media-feedback";
import { itemCommentLink } from "../lib/comment-link";
import { commentFileLabel, commentTime, passageChangedLabel } from "../lib/media-comment-labels";
import { commentTimeLabel } from "../lib/media-comment-time";
import { MediaAlerts } from "./MediaAlerts";
import "./AssignedCommentsLibrary.css";

const KIND_LABELS = { image: "Image", document: "PDF", audio: "Audio", video: "Video" } as const;

function AssignedComment({ row }: { row: AssignedMediaComment }) {
  const { comment, itemName, itemKind } = row;
  const facts = [
    KIND_LABELS[itemKind],
    comment.time ? commentTimeLabel(comment.time) : null,
    commentFileLabel(comment),
  ].filter(Boolean);
  const passageChanged = passageChangedLabel(comment);
  return (
    <li className="assigned-comment">
      <h3>
        <Link to={itemCommentLink(row.ref, itemKind, comment.id)}>
          {itemName}
          <span className="sr-only">, open the comment by {comment.authorName}</span>
        </Link>
      </h3>
      <p className="assigned-comment-meta">{facts.join(" · ")}</p>
      {comment.passage ? (
        <blockquote className="assigned-comment-quote" aria-label="Transcript passage">
          {comment.passage.quote}
        </blockquote>
      ) : null}
      {passageChanged ? <p className="assigned-comment-meta">{passageChanged}</p> : null}
      <p className="assigned-comment-text">{comment.text}</p>
      <p className="assigned-comment-meta">
        {comment.authorName} · {commentTime(comment.createdAt)}
        {comment.assignedBy ? ` · Assigned by ${comment.assignedBy.name}` : ""}
      </p>
    </li>
  );
}

type ListState = {
  status: "loading" | "error" | "ready";
  rows: AssignedMediaComment[];
  nextCursor: string | null;
};

type AlertState = { status: "loading" | "error" | "ready"; alerts: MediaAlert[]; more: boolean };

/** The reader's media alerts, then the open threads assigned to them, across every library item. */
export function AssignedCommentsLibrary({
  getIdToken,
  loadAssigned = listAssignedMediaComments,
  loadAlerts = listMediaAlerts,
  clearAlerts = clearMediaAlerts,
}: {
  getIdToken: () => Promise<string>;
  loadAssigned?: typeof listAssignedMediaComments;
  loadAlerts?: typeof listMediaAlerts;
  clearAlerts?: typeof clearMediaAlerts;
}) {
  const [state, setState] = useState<ListState>({ status: "loading", rows: [], nextCursor: null });
  const request = useRef<AbortController>();
  // A page can hold no rows and still have a next page, so a failed page keeps its own cursor.
  const failedCursor = useRef<string>();

  async function load(cursor?: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState((previous) => ({ ...previous, status: "loading" }));
    try {
      const page = await loadAssigned(await getIdToken(), cursor, controller.signal);
      if (controller.signal.aborted) return;
      setState((previous) => {
        const rows = new Map((cursor ? previous.rows : []).map((row) => [row.comment.id, row]));
        for (const row of page.assigned) rows.set(row.comment.id, row);
        return { status: "ready", rows: [...rows.values()], nextCursor: page.nextCursor };
      });
    } catch {
      if (controller.signal.aborted) return;
      failedCursor.current = cursor;
      setState((previous) => ({ ...previous, status: "error" }));
    }
  }

  const [alertState, setAlertState] = useState<AlertState>({ status: "loading", alerts: [], more: false });
  const alertRequest = useRef<AbortController>();
  async function readAlerts() {
    alertRequest.current?.abort();
    const controller = new AbortController();
    alertRequest.current = controller;
    try {
      const { alerts, more } = await loadAlerts(await getIdToken(), controller.signal);
      if (!controller.signal.aborted) setAlertState({ status: "ready", alerts, more });
    } catch {
      if (!controller.signal.aborted) setAlertState((previous) => ({ ...previous, status: "error" }));
    }
  }
  const alertsHeading = useRef<HTMLHeadingElement>(null);
  const assignedSection = useRef<HTMLElement>(null);
  const focusAfterClear = useRef(false);
  // The button that cleared an alert is gone, so focus moves to the list that is left.
  useEffect(() => {
    if (!focusAfterClear.current) return;
    focusAfterClear.current = false;
    (alertsHeading.current ?? assignedSection.current)?.focus();
  }, [alertState.alerts]);
  /** The comment opens at once. If the request fails, the alert stays for the next visit. */
  async function clearOpened(id: string) {
    try {
      await clearAlerts(await getIdToken(), [id]);
    } catch {
      // The alert is still in the list and can be cleared there.
    }
  }
  async function clear(ids: string[]) {
    await clearAlerts(await getIdToken(), ids);
    focusAfterClear.current = true;
    setAlertState((previous) => ({ ...previous, alerts: previous.alerts.filter(({ id }) => !ids.includes(id)) }));
    if (alertState.more && !alertRequest.current?.signal.aborted) await readAlerts();
  }

  useEffect(() => {
    void load();
    void readAlerts();
    return () => {
      request.current?.abort();
      alertRequest.current?.abort();
    };
    // The page reads the list once when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { status, rows, nextCursor } = state;
  // The alerts sit above the assigned list, so the page waits for them. Nothing moves down later.
  if (alertState.status === "loading") return <LoadingIndicator label="Loading comments" />;
  const assigned = (
    <section className="assigned-comments" aria-label="Assigned comments" ref={assignedSection} tabIndex={-1}>
      {alertState.alerts.length > 0 ? <h2>Assigned to you</h2> : null}
      <p className="assigned-comments-help">
        Open comments that you or a colleague assigned to you. A comment leaves this list when its thread is resolved.
      </p>
      {rows.length > 0 ? (
        <ul className="assigned-comments-list">
          {rows.map((row) => (
            <AssignedComment key={row.comment.id} row={row} />
          ))}
        </ul>
      ) : null}
      {status === "error" ? (
        <InlineMessage tone="error" title="Assigned comments could not be loaded">
          <Button onClick={() => void load(failedCursor.current)}>Try again</Button>
        </InlineMessage>
      ) : status === "loading" && rows.length === 0 ? (
        <LoadingIndicator label="Loading assigned comments" />
      ) : rows.length === 0 && !nextCursor ? (
        <EmptyState
          title="No comments are assigned to you"
          description="Open a file in the media library and choose Assign on a comment to give it to a colleague."
        />
      ) : nextCursor ? (
        <div>
          <Button aria-disabled={status === "loading"} onClick={() => status === "ready" && void load(nextCursor)}>
            {status === "loading" ? "Loading more comments" : "Load more comments"}
          </Button>
        </div>
      ) : null}
    </section>
  );
  return (
    <div className="media-alerts-page">
      {alertState.status === "error" ? (
        <InlineMessage tone="error" title="Media alerts could not be loaded">
          <Button onClick={() => void readAlerts()}>Load alerts again</Button>
        </InlineMessage>
      ) : null}
      {alertState.alerts.length > 0 ? (
        <MediaAlerts
          alerts={alertState.alerts}
          more={alertState.more}
          heading={alertsHeading}
          onClear={clear}
          onOpen={(id) => void clearOpened(id)}
        />
      ) : null}
      {assigned}
    </div>
  );
}

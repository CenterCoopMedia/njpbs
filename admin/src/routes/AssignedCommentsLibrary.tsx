import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { CommentRecord, ITEM_ICONS } from "../components/media/CommentRecord";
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
import { ClearAllAlerts, MediaAlerts, mediaAlertText } from "./MediaAlerts";
import "./AssignedCommentsLibrary.css";

const KIND_LABELS = { image: "Image", document: "PDF", audio: "Audio", video: "Video" } as const;
const assignedLinkId = (commentId: string) => `assigned-comment-${commentId}`;

function AssignedComment({
  row,
  alerts,
  clearing,
  onClear,
  onOpen,
}: {
  row: AssignedMediaComment;
  /** The reader's new alerts about this comment. The row marks itself as new and says why. */
  alerts: MediaAlert[];
  clearing: boolean;
  onClear: (ids: string[], focusId?: string) => void;
  onOpen: (ids: string[]) => void;
}) {
  const { comment, itemName, itemKind } = row;
  const facts = [
    KIND_LABELS[itemKind],
    comment.time ? commentTimeLabel(comment.time) : null,
    commentFileLabel(comment),
  ].filter(Boolean);
  const passageChanged = passageChangedLabel(comment);
  const alertIds = alerts.map(({ id }) => id);
  const reasons = alerts.map(mediaAlertText).join(". ");
  // The row already says who assigned the comment.
  const shownReasons = alerts.filter(({ kind }) => kind !== "assignment").map(mediaAlertText);
  return (
    <CommentRecord
      icon={ITEM_ICONS[itemKind]}
      thumbnail={row.itemThumbnail}
      isNew={alerts.length > 0}
      title={
        <Link
          id={assignedLinkId(comment.id)}
          to={itemCommentLink(row.ref, itemKind, comment.id)}
          onClick={() => alerts.length > 0 && onOpen(alertIds)}
        >
          {itemName}
          <span className="sr-only">, open the comment by {comment.authorName}</span>
        </Link>
      }
      clear={
        alerts.length > 0
          ? {
              label: `Clear the New mark: ${reasons}, ${itemName}`,
              pending: clearing,
              onClear: () => onClear(alertIds, assignedLinkId(comment.id)),
            }
          : undefined
      }
    >
      {shownReasons.length > 0 ? <p>{shownReasons.join(". ")}</p> : null}
      {comment.passage ? (
        <blockquote className="media-comment-quote" aria-label="Transcript passage">
          {comment.passage.quote}
        </blockquote>
      ) : null}
      {passageChanged ? <p>{passageChanged}</p> : null}
      <p className="media-comment-text">{comment.text}</p>
      <p>{facts.join(" · ")}</p>
      <p>
        {comment.authorName} · <span className="media-comment-time">{commentTime(comment.createdAt)}</span>
        {comment.assignedBy && comment.assignedBy.uid !== comment.authorUid
          ? ` · Assigned by ${comment.assignedBy.name}`
          : ""}
      </p>
    </CommentRecord>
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
  const [assignedRead, setAssignedRead] = useState(false);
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
    setAssignedRead(true);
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
  const [clearing, setClearing] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);
  const focusAfterClear = useRef<string>();
  // The button that cleared an alert is gone. Focus moves to its assigned comment, or to the list that is left.
  useEffect(() => {
    if (focusAfterClear.current === undefined) return;
    const row = document.getElementById(focusAfterClear.current);
    focusAfterClear.current = undefined;
    (row ?? alertsHeading.current ?? assignedSection.current)?.focus();
  }, [alertState.alerts]);
  /** The comment opens at once. If the request fails, the alert stays for the next visit. */
  async function clearOpened(ids: string[]) {
    try {
      await clearAlerts(await getIdToken(), ids);
    } catch {
      // The alert is still in the list and can be cleared there.
    }
  }
  async function clear(ids: string[], focusId = "") {
    if (clearing) return;
    setClearFailed(false);
    setClearing(true);
    try {
      await clearAlerts(await getIdToken(), ids);
      focusAfterClear.current = focusId;
      setAlertState((previous) => ({ ...previous, alerts: previous.alerts.filter(({ id }) => !ids.includes(id)) }));
      if (alertState.more && !alertRequest.current?.signal.aborted) await readAlerts();
    } catch {
      setClearFailed(true);
    } finally {
      setClearing(false);
    }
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
  // An alert about a comment in the assigned list marks its row there, so both lists are read before either shows.
  if (alertState.status === "loading" || !assignedRead) return <LoadingIndicator label="Loading comments" />;
  const assignedIds = new Set(rows.map((row) => row.comment.id));
  const isAssigned = (alert: MediaAlert) => "commentId" in alert && assignedIds.has(alert.commentId);
  const others = alertState.alerts.filter((alert) => !isAssigned(alert));
  const about = (commentId: string) =>
    alertState.alerts.filter((alert) => "commentId" in alert && alert.commentId === commentId);
  // The list of alerts also says that older ones wait, so it stays while there are any.
  const showAlerts = others.length > 0 || (alertState.more && alertState.alerts.length > 0);
  const bothLists = showAlerts && (rows.length > 0 || nextCursor !== null || status !== "ready");
  const clearAll = () => void clear(alertState.alerts.map(({ id }) => id));
  const clearProps = {
    clearing,
    onClear: (ids: string[], focusId?: string) => void clear(ids, focusId),
    onOpen: (ids: string[]) => void clearOpened(ids),
  };
  return (
    <div className="layout-page">
      {alertState.status === "error" ? (
        <InlineMessage tone="error" title="Media alerts could not be loaded">
          <Button onClick={() => void readAlerts()}>Load alerts again</Button>
        </InlineMessage>
      ) : null}
      {clearFailed ? <InlineMessage tone="error">The alerts could not be cleared. Try again.</InlineMessage> : null}
      <div className={bothLists ? "media-comments-columns side-by-side" : "media-comments-columns"}>
        {showAlerts ? (
          <MediaAlerts
            alerts={others}
            more={alertState.more}
            heading={alertsHeading}
            onClearAll={clearAll}
            {...clearProps}
          />
        ) : null}
        <section
          className="layout-section"
          aria-labelledby="assigned-comments-heading"
          ref={assignedSection}
          tabIndex={-1}
        >
          <div className="layout-heading media-comments-heading">
            <h2 id="assigned-comments-heading">Assigned to you</h2>
            {!showAlerts && alertState.alerts.length > 0 ? (
              <ClearAllAlerts clearing={clearing} onClearAll={clearAll} />
            ) : null}
          </div>
          {rows.length > 0 ? (
            <ul className="layout-records">
              {rows.map((row) => (
                <AssignedComment key={row.comment.id} row={row} alerts={about(row.comment.id)} {...clearProps} />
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
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";
import { Button, EmptyState, InlineMessage } from "../components/ui/Primitives";
import { listAssignedMediaComments, type AssignedMediaComment } from "../lib/media-feedback";
import { commentFileLabel, commentTime, passageChangedLabel } from "../lib/media-comment-labels";
import { commentTimeLabel } from "../lib/media-comment-time";
import { mediaCommentLink } from "../lib/media-permalink";
import { mediaImagesPath, mediaVideosPath, mediaVoiceoversPath } from "../lib/routes";
import "./AssignedCommentsLibrary.css";

const KIND_LABELS = { image: "Image", document: "PDF", audio: "Audio", video: "Video" } as const;

function commentLink({ ref, itemKind, comment }: AssignedMediaComment): string {
  const path =
    ref.backend === "s3"
      ? mediaVideosPath(ref.sourceId)
      : itemKind === "audio"
        ? mediaVoiceoversPath()
        : mediaImagesPath();
  return mediaCommentLink(path, ref.id, comment.id);
}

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
        <Link to={commentLink(row)}>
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

/** Open comment threads that colleagues assigned to the reader, across every library item. */
export function AssignedCommentsLibrary({
  getIdToken,
  loadAssigned = listAssignedMediaComments,
}: {
  getIdToken: () => Promise<string>;
  loadAssigned?: typeof listAssignedMediaComments;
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

  useEffect(() => {
    void load();
    return () => request.current?.abort();
    // The page reads the list once when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { status, rows, nextCursor } = state;
  return (
    <section className="assigned-comments" aria-label="Assigned comments">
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
}

import type { CommentThread } from "../../lib/media-comment-threads";
import { commentTimeLabel } from "../../lib/media-comment-time";
import type { MediaComment } from "../../lib/media-feedback";
import { Button } from "../ui/Primitives";

/** Read-only thread preview. The existing Comments pane owns replies and changes. */
export function TranscriptComment({
  thread,
  transcriptId,
  onOpen,
  incomplete,
}: {
  thread: CommentThread;
  /** The transcript on screen. */
  transcriptId?: string;
  onOpen?: (comment: MediaComment) => void;
  incomplete?: boolean;
}) {
  const { comment, replies } = thread;
  // The words above this comment can differ from the words it is about.
  const { passage } = comment;
  const other = Boolean(passage && passage.transcriptId !== transcriptId);
  const quoted = passage && (other || !passage.current) ? passage : null;
  return (
    <li className="transcript-comment">
      <details>
        <summary>
          <span>
            {comment.time ? commentTimeLabel(comment.time) : null} · {comment.authorName}
            {quoted ? (other ? " · Another transcript" : " · Transcript changed") : null}
          </span>
          <span className="transcript-comment-preview">{comment.text}</span>
        </summary>
        <div className="transcript-comment-body">
          {quoted ? (
            <>
              <p>
                {other
                  ? "This comment is about these words in another transcript of this video:"
                  : "The transcript changed after this comment. It is about these words:"}
              </p>
              <blockquote aria-label="Transcript passage">{quoted.quote}</blockquote>
            </>
          ) : null}
          <p>{comment.text}</p>
          {comment.resolvedAt ? <p>Resolved</p> : null}
          {replies.length ? (
            <ol aria-label={`Replies to ${comment.authorName}`}>
              {replies.map((reply) => (
                <li key={reply.id}>
                  <strong>{reply.authorName}</strong>
                  <p>{reply.text}</p>
                </li>
              ))}
            </ol>
          ) : null}
          {incomplete && comment.hasReplies ? (
            <p>More replies may be available. Use Load more comments below.</p>
          ) : null}
          {onOpen ? (
            <Button variant="ghost" onClick={() => onOpen(comment)}>
              Open in Comments
            </Button>
          ) : null}
        </div>
      </details>
    </li>
  );
}

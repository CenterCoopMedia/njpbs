import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AsyncActionButton, Button, InlineMessage } from "../ui/Primitives";
import { hasUse, MediaUsageArea, MediaUsageLinks, useMediaUsageCheck } from "./MediaUsageCheck";
import "./DeleteMediaDialog.css";
import { failureMessage } from "../../lib/upload-failure";

// One small delete dialog for photos, audio and videos (#1490, F-41, F-44). It says where the item
// goes and, when the content that uses it is known, names it. A photo or audio file still in use
// cannot be deleted (the server refuses it), so the dialog says so and leaves Delete off. A video
// in use can be deleted; the dialog names the posts and says they will show it as unavailable.

export interface MediaUsagePost {
  title: string;
  published: boolean;
  /** The filename at the last save, when that file has since been replaced. Empty when not recorded. */
  earlierFile?: string;
  /** True when readers still get an earlier web copy of a video. */
  earlierWebCopy?: boolean;
  /** The post is in the recycle bin, and still holds the item for when it is restored. */
  inRecycleBin?: boolean;
  /** Opens the editor of the post. */
  path?: string;
}

export interface MediaUsageSummary {
  /** Published posts first. */
  posts: MediaUsagePost[];
  /** True when more posts use the item than the list holds. */
  more: boolean;
  /** Content that this person may not open also uses the item. */
  hidden?: { count: number; published: boolean };
}

export interface DeleteMediaDialogProps {
  name: string;
  kind: "image" | "audio" | "video" | "document";
  /** Reads the posts that use the item. Omitted, or a failed read, shows the general warning only. */
  loadUsage?: (signal: AbortSignal) => Promise<MediaUsageSummary>;
  /** Sends the delete. Rejects with an Error whose message the dialog shows. */
  onDelete: () => Promise<void>;
  onClose: () => void;
  /** Reports a usage read failure for diagnostics; staff see only the general warning. */
  onUsageError?: (error: unknown) => void;
}

const SHOWN_POSTS = 5;

export function DeleteMediaDialog({ name, kind, loadUsage, onDelete, onClose, onUsageError }: DeleteMediaDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  // The dialog reads usage once for the item it opened on.
  const usage = useMediaUsageCheck(loadUsage, true, onUsageError);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second press can arrive before the pending state renders: one press sends one delete.
  const sending = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (element && !element.open) element.showModal();
    cancel.current?.focus();
    return () => {
      element?.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  const posts = typeof usage === "object" ? usage.posts : [];
  const used = typeof usage === "object" && hasUse(usage);
  const blocked = kind !== "video" && used;
  const single = posts.length === 1 && typeof usage === "object" && !usage.more && !usage.hidden;
  // Nothing to open when hidden content is the only use.
  const removeFirst = posts.length === 0 ? "" : ` Remove it from ${single ? "this item" : "these items"} first:`;
  const noun = kind === "audio" ? "audio file" : kind;
  // Unless no post uses it, a video says what deleting does to the posts that show it.
  const videoWarning =
    kind === "video" && (typeof usage !== "object" || posts.length > 0 || usage.more) ? (
      <p>Posts that use this video will show it as unavailable until it is restored.</p>
    ) : null;

  async function remove() {
    if (sending.current || blocked || (usage === "loading" && kind !== "video")) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      await onDelete();
      onClose();
    } catch (failure) {
      setError(failureMessage(failure, `${name} was not deleted. Try again.`));
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="delete-media-dialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
      // The dialog is portaled, but React still bubbles its events to the host. A viewer frame or
      // sheet under it must not also act on its Escape, arrows or clicks.
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <h2 id={titleId}>{`Delete “${name}”?`}</h2>
      <div id={bodyId} className="delete-media-dialog-body">
        {blocked ? (
          <p>{`This ${noun} is in use, so it cannot be deleted yet.${removeFirst}`}</p>
        ) : (
          <p>
            {kind === "image"
              ? "It moves to the recycle bin for 30 days. You can restore it from there."
              : kind === "audio"
                ? "It moves to the audio recycle bin. You can restore it from there."
                : kind === "document"
                  ? "Staff can no longer choose it for new content. Documents cannot be restored; the original file is kept for audit."
                  : "It moves to the video recycle bin. You can restore it from there."}
          </p>
        )}
        {loadUsage ? (
          <MediaUsageArea label={`Posts that use this ${noun}`} busy={usage === "loading"}>
            {videoWarning}
            {usage === "loading" ? (
              <p className="muted">{`Checking which posts use this ${noun}…`}</p>
            ) : used ? (
              // Staff must open each post that blocks the delete, so that list is not cut short.
              <MediaUsageLinks
                usage={usage}
                limit={blocked ? undefined : SHOWN_POSTS}
                binNote={blocked ? "in the recycle bin, so restore it first" : undefined}
              />
            ) : // An unfinished scan with no match proves nothing, so the warning stays alone.
            usage === "unknown" || usage.more ? null : (
              <p className="muted">{`No posts use this ${noun}.`}</p>
            )}
          </MediaUsageArea>
        ) : (
          videoWarning
        )}
      </div>
      {error ? (
        <InlineMessage tone="error" role="alert" title="Not deleted">
          {error}
        </InlineMessage>
      ) : null}
      <div className="delete-media-dialog-actions">
        <Button ref={cancel} disabled={pending} onClick={onClose}>
          {blocked ? "Close" : "Cancel"}
        </Button>
        {blocked ? null : (
          <AsyncActionButton
            // The server deletes a video that posts use, so its usage only informs: Delete does not
            // wait for it, and the general warning shows until the list is known.
            disabled={usage === "loading" && kind !== "video"}
            label="Delete"
            onClick={() => void remove()}
            pending={pending}
            pendingAnnouncement={`Deleting ${name}.`}
            pendingLabel="Deleting…"
            variant="danger"
          />
        )}
      </div>
    </dialog>,
    document.getElementById("admin-overlay-root") ?? document.body,
  );
}

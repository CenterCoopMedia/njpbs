import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HttpError, type EarlierMediaFile } from "../../lib/functions";
import { replaceRefusalMessage } from "../../lib/media-replace-refusal";
import { Button, InlineMessage } from "../ui/Primitives";
import "./MediaReplaceButton.css";

/** Asks before an earlier file of an image goes back into use. */
export function UseEarlierFileDialog({
  assetName,
  file,
  onUse,
  onClose,
  onReload,
}: {
  assetName: string;
  file: EarlierMediaFile;
  onUse: (file: EarlierMediaFile) => Promise<void>;
  onClose: (used: boolean) => void;
  onReload: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null);
  // A second press can arrive before the pending state renders: one press sends one request.
  const sending = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    confirm.current?.focus();
    return () => element?.close();
  }, []);

  async function use() {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      await onUse(file);
      onClose(true);
    } catch (cause) {
      setError({
        message: replaceRefusalMessage(cause),
        stale: cause instanceof HttpError && cause.status === 412,
      });
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="media-replace-dialog"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose(false);
      }}
      // React sends the events of a portaled dialog to the viewer too, which must not act on them.
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onSubmit={(event) => event.stopPropagation()}
    >
      <h2 id={titleId}>Use this file again?</h2>
      <div id={bodyId} className="media-replace-dialog-body">
        <p>
          "{assetName}" will show {file.name} again. The current file moves to Earlier files, and Boardwalk keeps it for
          30 days.
        </p>
        <p>The name, alt text, credit and tags stay the same. The focal point goes back to the center.</p>
      </div>
      {error ? (
        <InlineMessage tone="error">
          <span>{error.message}</span>
          {error.stale ? (
            <Button
              size="compact"
              onClick={() => {
                onClose(false);
                onReload();
              }}
            >
              Reload image
            </Button>
          ) : null}
        </InlineMessage>
      ) : null}
      <div className="media-form-actions">
        <Button ref={confirm} variant="primary" aria-disabled={pending} aria-busy={pending} onClick={() => void use()}>
          {pending ? "Changing the file" : "Use this file"}
        </Button>
        <Button aria-disabled={pending} onClick={() => !pending && onClose(false)}>
          Cancel
        </Button>
      </div>
    </dialog>,
    document.body,
  );
}

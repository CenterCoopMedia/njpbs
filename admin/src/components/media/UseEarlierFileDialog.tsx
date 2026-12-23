import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HttpError, type EarlierMediaFile } from "../../lib/functions";
import { replaceRefusalMessage } from "../../lib/media-replace-refusal";
import { Button, InlineMessage } from "../ui/Primitives";
import { publishedUse, ReplacedFileUsage, useMediaUsageCheck, type LoadMediaUsage } from "./MediaUsageCheck";
import "./MediaReplaceButton.css";

/** Asks before an earlier file of an image goes back into use. */
export function UseEarlierFileDialog({
  assetName,
  file,
  onUse,
  onClose,
  onReload,
  loadUsage,
}: {
  assetName: string;
  file: EarlierMediaFile;
  onUse: (file: EarlierMediaFile) => Promise<void>;
  onClose: (used: boolean) => void;
  onReload: () => void;
  /** Reads what uses the image, so the dialog can name it before staff confirm. */
  loadUsage?: LoadMediaUsage;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null);
  // A second press can arrive before the pending state renders: one press sends one request.
  const sending = useRef(false);
  const usage = useMediaUsageCheck(loadUsage, true);
  const checking = usage === "loading";
  const blocked = publishedUse(usage);

  const loadUsageRef = useRef(loadUsage);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    // Confirm waits for the usage check, so the focus starts on the button that works.
    (loadUsageRef.current ? cancel : confirm).current?.focus();
    return () => element?.close();
  }, []);

  async function use() {
    if (sending.current || checking || blocked) return;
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
          "{assetName}" will show {file.name} again. The current file stays in File history, and Boardwalk keeps it for
          30 days.
        </p>
        <p>The name, alt text, credit and tags stay the same. The focal point goes back to the center.</p>
        {loadUsage ? <ReplacedFileUsage usage={usage} /> : null}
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
        <Button
          ref={confirm}
          variant="primary"
          aria-disabled={pending || checking || blocked}
          aria-busy={pending}
          onClick={() => void use()}
        >
          {pending ? "Changing the file" : "Use this file"}
        </Button>
        <Button ref={cancel} aria-disabled={pending} onClick={() => !pending && onClose(false)}>
          Cancel
        </Button>
      </div>
    </dialog>,
    document.body,
  );
}

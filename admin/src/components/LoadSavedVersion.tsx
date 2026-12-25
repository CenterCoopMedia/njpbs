import { useId, useState, type ComponentProps } from "react";
import { LeaveGuardDialog } from "../routes/LeaveGuardDialog";
import { typedText } from "../lib/typed-text";
import { Button, Textarea } from "./ui/Primitives";
import "./LoadSavedVersion.css";

// Someone else saved first, so a form offers the saved version. That version takes the place of the text in
// the form, and the typed text is then gone: it was never saved, so version history does not have it. A
// message beside the button is easy to miss, and it does not give the text back. Each form with this choice
// uses this button. It asks before it replaces unsaved changes, and the question shows the typed text so that
// the person can copy it first. With no unsaved changes there is nothing to lose, and it loads at once.

export function LoadSavedQuestion({
  draft,
  saved,
  onLoad,
  onCancel,
}: {
  /** The values in the form, or a function that reads them at the time of the question. */
  draft: unknown;
  /** The saved values that the form started from. Text that is also there is not shown. */
  saved: unknown;
  onLoad: () => void;
  onCancel: () => void;
}) {
  // The text at the time of the question. An update that arrives while the question is open cannot change it.
  const [text] = useState(() => typedText(typeof draft === "function" ? draft() : draft, saved));
  const [message, setMessage] = useState("");
  const id = useId();

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage("Text copied.");
    } catch {
      const field = document.getElementById(id) as HTMLTextAreaElement | null;
      field?.focus();
      field?.select();
      setMessage("The text is selected. Copy it from the box.");
    }
  }

  return (
    <LeaveGuardDialog
      title="Load the saved version?"
      description={
        text
          ? "The saved version replaces your unsaved changes. Copy your text first if you want to keep it."
          : "The saved version replaces your unsaved changes."
      }
      confirmLabel="Load the saved version"
      onCancel={onCancel}
      onConfirm={onLoad}
    >
      {text ? (
        <div className="load-saved-text">
          <label className="editor-field-label" htmlFor={id}>
            Your unsaved text
          </label>
          <Textarea id={id} readOnly rows={Math.min(8, Math.max(3, text.split("\n").length))} value={text} />
          <div className="load-saved-text-copy">
            <Button onClick={() => void copy()}>Copy my text</Button>
            <span role="status">{message}</span>
          </div>
        </div>
      ) : null}
    </LeaveGuardDialog>
  );
}

export function LoadSavedVersion({
  unsaved,
  draft,
  saved,
  onLoad,
  ...button
}: {
  unsaved: boolean;
  draft: unknown;
  saved: unknown;
  onLoad: () => void;
} & Omit<ComponentProps<typeof Button>, "onClick" | "ref">) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button {...button} onClick={() => (unsaved ? setAsking(true) : onLoad())} />
      {asking ? (
        <LoadSavedQuestion
          draft={draft}
          saved={saved}
          onCancel={() => setAsking(false)}
          onLoad={() => {
            setAsking(false);
            onLoad();
          }}
        />
      ) : null}
    </>
  );
}

import { useId, useRef, useState, type FormEvent } from "react";
import { AsyncActionButton, InlineMessage, Textarea } from "./ui/Primitives";

export type CloseReportAction = "resolve" | "decline";

const COPY = {
  resolve: {
    heading: "Fix delivery",
    confirm: "I verified that the fix is available where the problem occurred.",
    noteLabel: "Resolution note",
    hint: "The reporter can read this note. Describe the fix and how you checked it.",
    submit: "Resolve report",
    pending: "Saving resolution",
  },
  decline: {
    heading: "Close as declined",
    confirm: "This report will close without a change.",
    noteLabel: "Note for the reporter",
    hint: "The reporter can read this note in Boardwalk and in the closing email. Explain why no change will be made.",
    submit: "Close as declined",
    pending: "Closing report",
  },
} as const;

export function CloseReportForm({
  action,
  version,
  onClose,
}: {
  action: CloseReportAction;
  version: number;
  onClose: (action: CloseReportAction, baseVersion: number, mutationId: string, note: string) => Promise<void>;
}) {
  const copy = COPY[action];
  const titleId = useId();
  const hintId = useId();
  const [confirmedVersion, setConfirmedVersion] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<{ version: number; note: string; id: string } | null>(null);
  const confirmed = confirmedVersion === version;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = note.trim();
    if (!confirmed || !trimmed || pending) return;
    if (attempt.current?.note !== trimmed || attempt.current.version !== version) {
      attempt.current = { version, note: trimmed, id: crypto.randomUUID() };
    }
    setPending(true);
    setError(null);
    try {
      await onClose(action, version, attempt.current.id, trimmed);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The report could not be saved. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby={titleId}>
      <h3 id={titleId}>{copy.heading}</h3>
      <form className="report-resolution-form" onSubmit={(event) => void submit(event)}>
        <label className="report-resolution-confirm">
          <input
            checked={confirmed}
            disabled={pending}
            onChange={(event) => setConfirmedVersion(event.target.checked ? version : null)}
            type="checkbox"
          />
          {copy.confirm}
        </label>
        {confirmed ? (
          <>
            <label className="report-resolution-note">
              {copy.noteLabel}
              <Textarea
                aria-describedby={hintId}
                maxLength={1_000}
                onChange={(event) => setNote(event.target.value)}
                readOnly={pending}
                required
                rows={3}
                value={note}
              />
            </label>
            <p className="field-hint" id={hintId}>
              {copy.hint}
            </p>
            <div className="button-row">
              <AsyncActionButton
                type="submit"
                variant="primary"
                label={copy.submit}
                pending={pending}
                pendingLabel={copy.pending}
                disabled={!note.trim()}
              />
            </div>
          </>
        ) : null}
        {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}
      </form>
    </section>
  );
}

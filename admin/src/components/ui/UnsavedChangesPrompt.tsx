// The one inline prompt for unsaved changes (#1490). Staff asked for the two choices to sit
// together next to the question, not spread across the banner: "Keep editing" is the safe,
// primary choice and comes first; "Discard" is secondary. The full-screen leave dialog
// (routes/LeaveGuardDialog.tsx) keeps its own layout.
import type { ReactNode, Ref } from "react";
import { Button, InlineMessage } from "./Primitives";

export interface UnsavedChangesPromptProps {
  title?: string;
  question: ReactNode;
  onKeep: () => void;
  onDiscard: () => void;
  keepLabel?: string;
  discardLabel?: string;
  keepRef?: Ref<HTMLButtonElement>;
  /** Both choices wait, for example while the viewer reloads. */
  disabled?: boolean;
  /** Only Discard waits; Keep editing stays available (a save still running). */
  discardDisabled?: boolean;
  className?: string;
}

export function UnsavedChangesPrompt({
  title,
  question,
  onKeep,
  onDiscard,
  keepLabel = "Keep editing",
  discardLabel = "Discard changes",
  keepRef,
  disabled = false,
  discardDisabled = false,
  className,
}: UnsavedChangesPromptProps) {
  return (
    <InlineMessage
      tone="warning"
      title={title}
      className={["unsaved-changes-prompt", className].filter(Boolean).join(" ")}
    >
      <p>{question}</p>
      <div className="button-row unsaved-changes-prompt-actions">
        <Button ref={keepRef} variant="primary" disabled={disabled} onClick={onKeep}>
          {keepLabel}
        </Button>
        <Button variant="secondary" disabled={disabled || discardDisabled} onClick={onDiscard}>
          {discardLabel}
        </Button>
      </div>
    </InlineMessage>
  );
}

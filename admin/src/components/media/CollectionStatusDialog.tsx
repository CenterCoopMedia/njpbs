import { ComponentEditorDialog } from "../ComponentEditorDialog";
import { AsyncActionButton, InlineMessage } from "../ui/Primitives";

const COPY = {
  archive: {
    title: "Archive",
    body: "Archiving hides this collection from active lists. It does not archive or delete any file, and you can restore it later.",
    label: "Archive collection",
    pending: "Archiving",
  },
  restore: {
    title: "Restore",
    body: "The collection will return to active lists.",
    label: "Restore collection",
    pending: "Restoring",
  },
} as const;

/** Confirms archiving or restoring a collection and says what it does. */
export function CollectionStatusDialog({
  name,
  action,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  name: string;
  action: keyof typeof COPY;
  pending: boolean;
  error: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const copy = COPY[action];
  return (
    <ComponentEditorDialog
      open
      className="collection-status-dialog"
      onClose={onClose}
      closeDisabled={pending}
      closeLabel="Cancel"
      title={`${copy.title} ${name}?`}
      footerNote={null}
      footerActions={
        <AsyncActionButton
          variant="primary"
          label={copy.label}
          pending={pending}
          pendingLabel={copy.pending}
          onClick={onConfirm}
        />
      }
    >
      <p>{copy.body}</p>
      {error ? (
        <InlineMessage tone="error" title="Collection status did not change">
          {error}
        </InlineMessage>
      ) : null}
    </ComponentEditorDialog>
  );
}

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
  delete: {
    title: "Delete",
    body: "The collection moves to the recycle bin, and you can restore it from there with its items, sharing and pins. Until then nobody can open it, and its link says that it was deleted.",
    label: "Delete collection",
    pending: "Deleting",
  },
} as const;

function keptItems(count: number): string {
  if (count === 0) return "This collection has no items.";
  return count === 1
    ? "This collection has 1 item, which stays in the media library."
    : `This collection has ${count.toLocaleString("en-US")} items. All of them stay in the media library.`;
}

/** Confirms archiving, restoring or deleting a collection and says what it does. */
export function CollectionStatusDialog({
  name,
  action,
  itemCount,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  name: string;
  action: keyof typeof COPY;
  /** Shown before a delete. */
  itemCount?: number;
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
          variant={action === "delete" ? "danger" : "primary"}
          label={copy.label}
          pending={pending}
          pendingLabel={copy.pending}
          onClick={onConfirm}
        />
      }
    >
      {itemCount === undefined ? null : <p>{keptItems(itemCount)}</p>}
      <p>{copy.body}</p>
      {error ? (
        <InlineMessage tone="error" title="Collection status did not change">
          {error}
        </InlineMessage>
      ) : null}
    </ComponentEditorDialog>
  );
}

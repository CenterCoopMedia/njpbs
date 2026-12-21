import { useEffect, useId, useRef, useState } from "react";
import type { MediaComment, MediaCommentPerson } from "../../lib/media-feedback";
import type { MediaFeedback } from "../../lib/use-media-feedback";
import { AsyncActionButton, Button, Select } from "../ui/Primitives";

export function CommentAssignee({ comment }: { comment: MediaComment }) {
  if (!comment.assignee) return null;
  return (
    <p className="media-feedback-comment-meta">
      Assigned to <strong>{comment.assignee.name}</strong>
      {comment.assignedBy ? ` by ${comment.assignedBy.name}` : ""}
    </p>
  );
}

/** Picks one colleague for a thread. The server refuses a person who cannot open the item. */
export function CommentAssignmentForm({
  comment,
  staff,
  onNeedStaff,
  disabled,
  pending,
  onSave,
  onCancel,
}: {
  comment: MediaComment;
  staff: MediaFeedback["staff"];
  onNeedStaff: () => void;
  disabled: boolean;
  pending: boolean;
  onSave: (person: MediaCommentPerson | null) => void;
  onCancel: () => void;
}) {
  const selectId = useId();
  const saved = comment.assignee?.uid ?? "";
  const [chosen, setChosen] = useState(saved);
  const people = staff.list ?? [];
  // A saved assignee who left the staff list stays selectable, so the field shows the truth.
  const options =
    comment.assignee && !people.some((person) => person.uid === saved) ? [comment.assignee, ...people] : people;
  // The form asks once when it opens. After a failure the person asks again with the button, so a
  // list that keeps failing is not requested on every render.
  const askedForStaff = useRef(false);
  useEffect(() => {
    if (askedForStaff.current) return;
    askedForStaff.current = true;
    onNeedStaff();
    document.getElementById(selectId)?.focus();
  }, [onNeedStaff, selectId]);
  return (
    <div className="media-feedback-assign" role="group" aria-label={`Assign the thread by ${comment.authorName}`}>
      <label htmlFor={selectId}>Assign to</label>
      <Select id={selectId} value={chosen} disabled={pending} onChange={(event) => setChosen(event.target.value)}>
        <option value="">No one</option>
        {options.map((person) => (
          <option key={person.uid} value={person.uid}>
            {person.name}
          </option>
        ))}
      </Select>
      <p className="media-feedback-status" role="status">
        {staff.loading ? "Loading the staff list" : staff.error}
      </p>
      <div className="media-feedback-actions">
        <AsyncActionButton
          label="Save assignee"
          pending={pending}
          pendingLabel="Saving assignee"
          pendingAnnouncement="Saving the assignee."
          disabled={disabled || chosen === saved}
          onClick={() => onSave(options.find((person) => person.uid === chosen) ?? null)}
        />
        <Button disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        {staff.error ? <Button onClick={onNeedStaff}>Load the staff list again</Button> : null}
      </div>
    </div>
  );
}

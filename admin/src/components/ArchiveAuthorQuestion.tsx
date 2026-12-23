import { HttpError, type ArchiveAuthorAnswer } from "../lib/functions";
import { Button } from "./ui/Primitives";

/** The server's question when old NJ Spotlight stories hold the address that a profile would get, or null. */
export function archiveAuthorQuestion(error: unknown): string | null {
  return error instanceof HttpError && error.data.code === "archive_author" ? error.message : null;
}

/** Only a person can say whether an old author and a staff member with the same name are one person. */
export function ArchiveAuthorQuestion({
  question,
  busy,
  onAnswer,
  onCancel,
}: {
  question: string;
  busy: boolean;
  onAnswer: (answer: ArchiveAuthorAnswer) => void;
  onCancel: () => void;
}) {
  return (
    <div aria-labelledby="archive-author-question" className="author-profile-confirm" role="group">
      <p id="archive-author-question">{question} Are the stories by the same person?</p>
      <p>If yes, the profile links to these stories. If no, the profile gets an address with a number.</p>
      <div className="author-profile-actions">
        <Button disabled={busy} onClick={() => onAnswer("same")} variant="secondary">
          Yes, the same person
        </Button>
        <Button disabled={busy} onClick={() => onAnswer("other")} variant="secondary">
          No, another person
        </Button>
        <Button disabled={busy} onClick={onCancel} variant="ghost">
          Cancel
        </Button>
      </div>
    </div>
  );
}

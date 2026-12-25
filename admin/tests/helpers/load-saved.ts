import { fireEvent, screen, within } from "@testing-library/react";
import { expect } from "vitest";

/** Answers the question that a form asks before the saved version replaces unsaved changes. */
export function confirmLoadSaved(unsavedText: string | null) {
  const question = within(screen.getByRole("dialog", { name: "Load the saved version?" }));
  const text = question.queryByRole<HTMLTextAreaElement>("textbox", { name: "Your unsaved text" });
  if (unsavedText === null) expect(text).toBeNull();
  else expect(text?.value).toBe(unsavedText);
  fireEvent.click(question.getByRole("button", { name: "Load the saved version" }));
}

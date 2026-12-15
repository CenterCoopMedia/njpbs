import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UnsavedChangesPrompt } from "../src/components/ui/UnsavedChangesPrompt";

describe("UnsavedChangesPrompt", () => {
  it("groups Keep editing (primary, first) and Discard (secondary) after the question", () => {
    const onKeep = vi.fn();
    const onDiscard = vi.fn();
    render(
      <UnsavedChangesPrompt
        title="Unsaved image changes"
        question="Close without saving?"
        onKeep={onKeep}
        onDiscard={onDiscard}
      />,
    );
    const question = screen.getByText("Close without saving?");
    const group = question.nextElementSibling as HTMLElement;
    const [keep, discard] = within(group).getAllByRole("button");
    expect(keep).toHaveTextContent("Keep editing");
    expect(keep).toHaveClass("button-primary");
    expect(discard).toHaveTextContent("Discard changes");
    expect(discard).toHaveClass("button-secondary");
    fireEvent.click(keep);
    fireEvent.click(discard);
    expect(onKeep).toHaveBeenCalledOnce();
    expect(onDiscard).toHaveBeenCalledOnce();
  });

  it("can hold only Discard while a save runs", () => {
    render(<UnsavedChangesPrompt question="Leave?" discardDisabled onKeep={() => {}} onDiscard={() => {}} />);
    expect(screen.getByRole("button", { name: "Discard changes" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Keep editing" })).toBeEnabled();
  });

  it("holds both choices while the viewer reloads", () => {
    render(<UnsavedChangesPrompt question="Close?" disabled onKeep={() => {}} onDiscard={() => {}} />);
    expect(screen.getByRole("button", { name: "Discard changes" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Keep editing" })).toBeDisabled();
  });
});

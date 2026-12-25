import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoadSavedVersion } from "../src/components/LoadSavedVersion";

function show(unsaved: boolean, draft = "My typed text", onLoad = vi.fn()) {
  render(
    <LoadSavedVersion unsaved={unsaved} draft={draft} saved="Saved text" onLoad={onLoad}>
      Reload saved heading
    </LoadSavedVersion>,
  );
  const button = screen.getByRole("button", { name: "Reload saved heading" });
  button.focus();
  fireEvent.click(button);
  return { onLoad, button };
}
const question = () => screen.queryByRole("dialog", { name: "Load the saved version?" });
const clipboard = (writeText: () => Promise<void>) =>
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

describe("LoadSavedVersion", () => {
  afterEach(() => { Reflect.deleteProperty(navigator, "clipboard"); });

  it("loads at once when nothing is unsaved", () => {
    const { onLoad } = show(false);
    expect(question()).toBeNull();
    expect(onLoad).toHaveBeenCalledOnce();
  });

  it.each(["button", "Escape"])("keeps the work and gives the focus back after %s", (way) => {
    const { onLoad, button } = show(true);
    const keep = screen.getByRole("button", { name: "Keep editing" });
    expect(keep).toHaveFocus();
    if (way === "button") fireEvent.click(keep);
    else fireEvent.keyDown(keep, { key: "Escape" });
    expect(question()).toBeNull();
    expect(onLoad).not.toHaveBeenCalled();
    expect(button).toHaveFocus();
  });

  it("copies the typed text and then loads", async () => {
    const writeText = vi.fn(async () => {});
    clipboard(writeText);
    const { onLoad } = show(true);
    expect(screen.getByRole("textbox", { name: "Your unsaved text" })).toHaveValue("My typed text");
    fireEvent.click(screen.getByRole("button", { name: "Copy my text" }));
    expect(await screen.findByText("Text copied.")).toBeVisible();
    expect(writeText).toHaveBeenCalledWith("My typed text");
    fireEvent.click(screen.getByRole("button", { name: "Load the saved version" }));
    expect(onLoad).toHaveBeenCalledOnce();
    expect(question()).toBeNull();
  });

  it("keeps its keys away from the surface that opened it", () => {
    const onKeyDown = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        <LoadSavedVersion unsaved draft="My typed text" saved="" onLoad={vi.fn()}>Reload asset</LoadSavedVersion>
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload asset" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Keep editing" }), { key: "ArrowRight" });
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it("selects the text when the browser refuses to copy", async () => {
    clipboard(async () => { throw new Error("Refused"); });
    show(true);
    fireEvent.click(screen.getByRole("button", { name: "Copy my text" }));
    const text = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your unsaved text" });
    await waitFor(() => expect(text).toHaveFocus());
    expect(text.value.slice(text.selectionStart, text.selectionEnd)).toBe("My typed text");
  });

  it("asks without a text box when only a choice changed", () => {
    show(true, "Saved text");
    expect(question()).not.toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

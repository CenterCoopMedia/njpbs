import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { MemoryRouter } from "react-router";
import { EditorWorkspacePane } from "../src/components/EditorWorkspacePanes";
import { EditorWorkspaceViewProvider, useEditorWorkspaceView } from "../src/context/EditorWorkspaceView";

beforeEach(() => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

function Controls() {
  const view = useEditorWorkspaceView()!;
  return <>
    <button ref={view.detailsTrigger} onClick={() => view.togglePane("details")}>Toolbar details</button>
    <button onClick={() => view.openPane("details", "selection")}>Edit image 1</button>
    <button onClick={() => view.setHistoryOpen(true)}>Open history</button>
    <output>{String(view.phone)}</output>
    {view.selectionTarget ? createPortal(<input aria-label="Caption" />, view.selectionTarget) : null}
  </>;
}

const open = () => render(<MemoryRouter><EditorWorkspaceViewProvider kind="post">
  <Controls /><EditorWorkspacePane pane="details" />
</EditorWorkspaceViewProvider></MemoryRouter>);

// #1947: on a phone the pane is a dialog, and closing it must lead back to the button that opened it.
it.each(["Edit image 1", "Toolbar details"])("returns the focus to %s when the phone dialog closes", async name => {
  // jsdom has no layout; every control counts as visible here.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  open();
  expect(screen.getByRole("status")).toHaveTextContent("true");
  const opener = screen.getByRole("button", { name });
  opener.focus();
  fireEvent.click(opener);
  expect(screen.getByRole("heading", { name: "Details" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Close details" }));
  expect(opener).toHaveFocus();
  // The view also returns the focus one frame later, and must not take it to the toolbar.
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(opener).toHaveFocus();
});

it("keeps the phone dialog open when a press begins inside it and ends beside it", () => {
  open();
  fireEvent.click(screen.getByRole("button", { name: "Edit image 1" }));
  const pane = document.querySelector<HTMLDialogElement>("#editor-details-pane")!;
  // jsdom has no layout, so any point but 0,0 is beside the dialog.
  // The editor puts its fields into the pane through a portal.
  fireEvent.pointerDown(screen.getByLabelText("Caption"));
  fireEvent.click(pane, { clientX: 10 });
  expect(pane).toHaveAttribute("open");
  fireEvent.pointerDown(pane, { clientX: 10 });
  fireEvent.click(pane, { clientX: 10 });
  expect(pane).not.toHaveAttribute("open");
});

it("moves the focus to the heading when the revision history closes", () => {
  open();
  fireEvent.click(screen.getByRole("button", { name: "Edit image 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Open history", hidden: true }));
  const back = screen.getByRole("button", { name: "Back to details" });
  back.focus();
  fireEvent.click(back);
  expect(document.activeElement).toBe(document.querySelector("#editor-details-pane h2"));
});

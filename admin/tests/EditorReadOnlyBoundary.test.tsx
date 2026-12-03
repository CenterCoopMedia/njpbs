import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EditorReadOnlyBoundary } from "../src/components/EditorReadOnlyBoundary";

function Fields({ readOnly, onChange = vi.fn(), onClick = vi.fn(), onKeyDown = vi.fn(), onSelect = vi.fn() }: {
  readOnly: boolean; onChange?: () => void; onClick?: () => void; onKeyDown?: () => void; onSelect?: () => void;
}) {
  return <div onKeyDown={onKeyDown}>
    <EditorReadOnlyBoundary readOnly={readOnly}>
      <label>Title<input value="Approved title" onChange={onChange} /></label>
      <label>Summary<textarea value="Saved summary" onChange={onChange} /></label>
      <label>Featured<input type="checkbox" checked={false} onChange={onChange} /></label>
      <label>Desk<select value="news" onChange={onChange}><option value="news">News</option><option value="arts">Arts</option></select></label>
      <button type="button" onClick={onClick}>Remove</button>
      <details><summary>Credits</summary><p>Photo: Staff</p></details>
      <p onClick={onSelect}>Block preview</p>
    </EditorReadOnlyBoundary>
  </div>;
}

describe("EditorReadOnlyBoundary", () => {
  it("keeps read-only fields focusable and readable while refusing every change", () => {
    const onChange = vi.fn(), onClick = vi.fn(), onKeyDown = vi.fn();
    render(<Fields readOnly onChange={onChange} onClick={onClick} onKeyDown={onKeyDown} />);
    const title = screen.getByRole("textbox", { name: "Title" });
    const summary = screen.getByRole("textbox", { name: "Summary" });
    const featured = screen.getByRole("checkbox", { name: "Featured" });
    const desk = screen.getByRole("combobox", { name: "Desk" });
    const remove = screen.getByRole("button", { name: "Remove" });

    for (const field of [title, summary]) {
      expect(field).toBeEnabled();
      expect(field).toHaveAttribute("readonly");
      field.focus();
      expect(field).toHaveFocus();
    }
    for (const control of [featured, desk, remove]) {
      expect(control).toBeEnabled();
      expect(control).toHaveAttribute("aria-disabled", "true");
    }
    expect(title.closest("[inert]")).toBeNull();

    expect(fireEvent(title, new InputEvent("beforeinput", { bubbles: true, cancelable: true, data: "x", inputType: "insertText" }))).toBe(false);
    fireEvent.click(featured);
    expect(featured).not.toBeChecked();
    fireEvent.change(desk, { target: { value: "arts" } });
    fireEvent.click(remove);
    fireEvent.keyDown(title, { key: "z", ctrlKey: true });
    fireEvent.keyDown(remove, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();

    // Tab and Escape still reach the page, and a disclosure still opens.
    fireEvent.keyDown(title, { key: "Tab" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    const credits = screen.getByText("Credits");
    fireEvent.click(credits);
    expect(credits.closest("details")).toHaveProperty("open", true);
  });

  it("lets a click on content that is not a control select it", () => {
    const onSelect = vi.fn();
    render(<Fields readOnly onSelect={onSelect} />);
    fireEvent.click(screen.getByText("Block preview"));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("leaves a control that only reads usable", () => {
    const onRetry = vi.fn();
    render(<EditorReadOnlyBoundary readOnly><button type="button" data-readonly-allowed onClick={onRetry}>Try again</button></EditorReadOnlyBoundary>);
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry).not.toHaveAttribute("aria-disabled");
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("restores the controls when the document becomes editable", () => {
    const onClick = vi.fn();
    const view = render(<Fields readOnly onClick={onClick} />);
    view.rerender(<Fields readOnly={false} onClick={onClick} />);
    expect(screen.getByRole("textbox", { name: "Title" })).not.toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Remove" })).not.toHaveAttribute("aria-disabled");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("marks controls added while the document is read-only", async () => {
    const view = render(<EditorReadOnlyBoundary readOnly><span /></EditorReadOnlyBoundary>);
    view.rerender(<EditorReadOnlyBoundary readOnly><button type="button">Late action</button></EditorReadOnlyBoundary>);
    await Promise.resolve();
    expect(screen.getByRole("button", { name: "Late action" })).toHaveAttribute("aria-disabled", "true");
  });

  it("keeps an enclosing lock when a nested boundary unlocks", () => {
    const view = render(<EditorReadOnlyBoundary readOnly><EditorReadOnlyBoundary readOnly>
      <label>Name<input value="Kept" readOnly={false} onChange={() => {}} /></label>
    </EditorReadOnlyBoundary></EditorReadOnlyBoundary>);
    view.rerender(<EditorReadOnlyBoundary readOnly><EditorReadOnlyBoundary readOnly={false}>
      <label>Name<input value="Kept" readOnly={false} onChange={() => {}} /></label>
    </EditorReadOnlyBoundary></EditorReadOnlyBoundary>);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute("readonly");
  });
});

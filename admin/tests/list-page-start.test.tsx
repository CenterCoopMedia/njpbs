import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LIST_PAGE_START, useListPageStart } from "../src/lib/list-page-start";

function List({ page, loading = false }: { page: number; loading?: boolean }) {
  const { startRef, turning } = useListPageStart(page, loading);
  return <>
    <button type="button">Filter</button>
    <p {...LIST_PAGE_START} ref={startRef}>Page {page}</p>
    <nav><button type="button" onClick={turning}>Next</button></nav>
  </>;
}
function turn() {
  const next = screen.getByRole("button", { name: "Next" });
  next.focus();
  fireEvent.click(next);
}

describe("useListPageStart", () => {
  it("moves once the new page is on screen, and only once", () => {
    const { rerender } = render(<List page={1} />);
    turn();
    rerender(<List page={1} loading />);
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
    rerender(<List page={2} />);
    expect(screen.getByText("Page 2")).toHaveFocus();
    screen.getByRole("button", { name: "Next" }).focus();
    rerender(<List page={3} />);
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
  });

  it("does not take the focus from staff who moved on", () => {
    const { rerender } = render(<List page={1} />);
    turn();
    screen.getByRole("button", { name: "Filter" }).focus();
    rerender(<List page={2} />);
    expect(screen.getByRole("button", { name: "Filter" })).toHaveFocus();
  });
});

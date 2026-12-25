import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HideAfterLabel, HideAfterMenu } from "../src/components/HideAfterControl";
import { blockEditorReducer, initialBlockEditorState, type BlockEditorState } from "../src/lib/block-editor-state";
import { createBlock, type AdminBlock } from "../src/lib/block-factory";
import { editContentRows } from "../src/lib/content-row-editing";
import { hideAfterFieldValue, hideAfterLabel, resolveHideAfter } from "../src/lib/hide-after";
import { buildRevisionDiff } from "../src/lib/revision-diff";

const NOW = Date.parse("2026-12-24T19:00:00.000Z");
const END = "2027-01-01T04:59:00.000Z";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const place = (blocks: AdminBlock[]) => blocks.map((block, order) => ({ ...block, order }));

describe("hide time in Eastern time", () => {
  it("reads as the station says it, with the year only for another year", () => {
    expect(hideAfterLabel(END, NOW)).toBe("Hides Dec. 31, 11:59 PM");
    expect(hideAfterLabel("2027-03-14T04:59:00.000Z", NOW)).toBe("Hides March 13, 2027, 11:59 PM");
    expect(hideAfterLabel(END, Date.parse(END))).toBe("Hidden since Dec. 31, 11:59 PM");
  });

  it("starts at the end of today in New Jersey, also after midnight UTC", () => {
    expect(hideAfterFieldValue(undefined, NOW)).toBe("2026-12-24T23:59");
    expect(hideAfterFieldValue(undefined, Date.parse("2026-12-25T03:00:00.000Z"))).toBe("2026-12-24T23:59");
    expect(hideAfterFieldValue(END, NOW)).toBe("2026-12-31T23:59");
  });

  it("follows the clocks on March 14 and November 7, 2027", () => {
    const read = (local: string, occurrence = "") => resolveHideAfter(local, occurrence, NOW);
    expect(read("2027-03-14T01:59").instant).toBe("2027-03-14T06:59:00.000Z");
    expect(read("2027-03-14T02:30")).toMatchObject({ instant: null, error: expect.stringMatching(/move forward/) });
    expect(read("2027-03-14T03:00").instant).toBe("2027-03-14T07:00:00.000Z");
    expect(read("2027-03-14T23:59").instant).toBe("2027-03-15T03:59:00.000Z");
    const twice = read("2027-11-07T01:30");
    expect(twice).toMatchObject({ instant: null, error: expect.stringMatching(/EDT or EST/) });
    expect(twice.options.map((option) => option.instant)).toEqual([
      "2027-11-07T05:30:00.000Z",
      "2027-11-07T06:30:00.000Z",
    ]);
    expect(read("2027-11-07T01:30", "2027-11-07T06:30:00.000Z").instant).toBe("2027-11-07T06:30:00.000Z");
  });

  it("refuses a time that has passed and an empty field", () => {
    expect(resolveHideAfter("2026-12-24T13:59", "", NOW).error).toMatch(/future/);
    expect(resolveHideAfter("", "", NOW).error).toMatch(/Choose a date/);
  });
});

describe("hide time in the editor state", () => {
  const run = (state: BlockEditorState, action: Parameters<typeof blockEditorReducer>[2]) =>
    blockEditorReducer("genericPage", state, action);

  it("sets, clears, undoes and redoes without touching later text", () => {
    let state = initialBlockEditorState([createBlock("divider", "d"), createBlock("headline", "h", 1)]);
    const clean = state.blocks;
    state = run(state, { kind: "setHideAfter", id: "h", hideAfter: END });
    expect(state.blocks[1].hideAfter).toBe(END);
    state = run(state, { kind: "undo" });
    expect(state.blocks).toEqual(clean);
    expect("hideAfter" in state.blocks[1]).toBe(false);
    state = run(state, { kind: "redo" });
    expect(state.blocks[1].hideAfter).toBe(END);
    state = run(state, { kind: "setHideAfter", id: "h", hideAfter: undefined });
    expect(state.blocks).toEqual(clean);
  });

  it("refuses a time inside a row and on a Post", () => {
    const blocks = place([
      createBlock("row", "r"),
      { ...createBlock("headline", "h"), layout: { rowId: "r", column: 0 } },
    ]);
    const state = run(initialBlockEditorState(blocks), { kind: "setHideAfter", id: "h", hideAfter: END });
    expect(state.blocks[1].hideAfter).toBeUndefined();
    expect(state.error).toMatch(/Set the hide time on the row/);
    const post = blockEditorReducer("post", initialBlockEditorState([createBlock("headline", "h")]), {
      kind: "setHideAfter",
      id: "h",
      hideAfter: END,
    });
    expect(post.error).toMatch(/only on Pages/);
  });

  it("refuses to move a section with a time into a row, and moves it at page level", () => {
    const blocks = place([createBlock("row", "r"), { ...createBlock("prose", "p"), hideAfter: END }]);
    const start = initialBlockEditorState(blocks);
    const move = (destination: object) =>
      run(start, { kind: "editRows", edit: { kind: "move", id: "p", destination } });
    const refused = move({ layout: { rowId: "r", column: 0 } });
    expect(refused.error).toMatch(/Remove the hide time before you move/);
    expect(refused.blocks).toEqual(start.blocks);
    expect(move({ beforeId: "r" }).blocks[0]).toMatchObject({ id: "p", hideAfter: END });
  });

  it("copies the time only while it is in the future", () => {
    const copy = (hideAfter: string) =>
      editContentRows("genericPage", [{ ...createBlock("prose", "h"), hideAfter }], {
        kind: "duplicate",
        id: "h",
        newIds: { h: "copy" },
      }).blocks;
    expect(copy(END).map((block) => block.hideAfter)).toEqual([END, END]);
    const past = "2026-11-04T04:59:00.000Z";
    const blocks = copy(past);
    expect(blocks[0].hideAfter).toBe(past);
    expect("hideAfter" in blocks[1]).toBe(false);
  });
});

describe("the menu and the label", () => {
  const base = { label: "Heading actions", items: [{ key: "duplicate", label: "Duplicate", onSelect: () => {} }] };
  const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "Heading actions" }));

  it("sets the time from the menu, and removes it", async () => {
    const onHideAfter = vi.fn();
    const block = createBlock("headline", "h");
    const view = render(<HideAfterMenu {...base} name="Heading" block={block} onHideAfter={onHideAfter} />);
    openMenu();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Hide after…", "Duplicate"]);
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Hide after…" })));
    const panel = screen.getByRole("dialog", { name: "Hide Heading after" });
    const field = within(panel).getByLabelText("Hide after (Eastern time)");
    expect(field).toHaveValue("2026-12-24T23:59");
    expect(within(panel).queryByRole("button", { name: "Remove time" })).toBeNull();
    fireEvent.change(field, { target: { value: "2026-12-31T23:59" } });
    expect(within(panel).getByText("Readers stop seeing it Dec. 31, 11:59 PM.")).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: "Set time" }));
    expect(onHideAfter).toHaveBeenLastCalledWith("h", END);

    view.rerender(
      <HideAfterMenu {...base} name="Heading" block={{ ...block, hideAfter: END }} onHideAfter={onHideAfter} />,
    );
    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Hide after…" })));
    fireEvent.click(screen.getByRole("button", { name: "Remove time" }));
    expect(onHideAfter).toHaveBeenLastCalledWith("h", undefined);
  });

  it("gives focus back to the menu button when Escape closes the panel", async () => {
    render(<HideAfterMenu {...base} name="Heading" block={createBlock("headline", "h")} onHideAfter={vi.fn()} />);
    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Hide after…" })));
    fireEvent.keyDown(screen.getByLabelText("Hide after (Eastern time)"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Heading actions" })).toHaveFocus();
  });

  it("is not offered in a Post, inside a row or on a fixed section", () => {
    const block = createBlock("headline", "h");
    const cases: Array<[AdminBlock, boolean]> = [
      [block, false],
      [{ ...block, layout: { rowId: "r", column: 0 } }, true],
      [{ ...block, section: "hero-actions" }, true],
    ];
    for (const [item, page] of cases) {
      render(<HideAfterMenu {...base} name="Heading" block={item} onHideAfter={page ? vi.fn() : undefined} />);
      openMenu();
      expect(screen.queryByRole("menuitem", { name: "Hide after…" })).toBeNull();
      cleanup();
    }
  });

  it("changes to Hidden since when the time passes", () => {
    render(<HideAfterLabel hideAfter={END} className="flag" />);
    expect(screen.getByText("Hides Dec. 31, 11:59 PM")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(Date.parse(END) - NOW);
    });
    expect(screen.getByText(/^Hidden since Dec\. 31/)).toBeInTheDocument();
  });
});

it("compares versions with a time that staff can read", () => {
  const before = { blocks: [createBlock("headline", "h")] };
  const after = { blocks: [{ ...createBlock("headline", "h"), hideAfter: END }] };
  expect(buildRevisionDiff(before, after).blocks[0].envelopeChanges).toEqual([
    { field: "hideAfter", before: undefined, after: "Dec 31, 2026, 11:59 PM EST" },
  ]);
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecordForm, type RecordSaveReceipt } from "../src/components/RecordForm";

const published = { metadata: { type: "post", title: "County vote" }, blocks: [] };
const initial = { title: "County vote", blocks: [], published };

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T04:30:00.000Z") }));
afterEach(() => vi.useRealTimers());

function open(record: Record<string, unknown>, props = {}) {
  const save = vi.fn(async (value: Record<string, unknown>): Promise<RecordSaveReceipt> => ({
    kind: "record-save-receipt", document: { ...value, id: "vote", version: 2 }, mintedIds: {},
  }));
  render(<RecordForm kind="post" canSave allowIncomplete initial={record} onSave={save} {...props} />);
  return save;
}

describe("corrections on a Post", () => {
  it("puts a new correction first, with today's New Jersey date, and saves it", async () => {
    const older = { date: "2026-12-01", text: "The name was wrong." };
    const save = open({ ...initial, corrections: [older] });
    fireEvent.click(screen.getByRole("button", { name: "Add a correction" }));
    const [text] = screen.getAllByRole("textbox", { name: "Correction text" });
    expect(text).toHaveFocus();
    fireEvent.change(text, { target: { value: "The vote was in 2025." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].corrections).toEqual([{ date: "2026-12-23", text: "The vote was in 2025." }, older]);
  });

  it("removes a correction", async () => {
    const save = open({ ...initial, corrections: [{ date: "2026-12-01", text: "The name was wrong." }] });
    fireEvent.click(screen.getByRole("button", { name: "Remove correction 1" }));
    expect(screen.getByText("Correction removed. Save and publish to apply.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0].corrections).toEqual([]);
  });

  it("shows the panel only for a story that readers could see", () => {
    open({ title: "New draft", blocks: [] });
    expect(screen.queryByRole("button", { name: "Corrections" })).not.toBeInTheDocument();
    open({ id: "wp-njspotlight-news-1", title: "Archive story", blocks: [] });
    fireEvent.click(screen.getByRole("button", { name: "Corrections" }));
    expect(screen.getByRole("button", { name: "Add a correction" })).toBeInTheDocument();
  });

  it("stops at ten corrections", () => {
    open({ ...initial, corrections: Array(10).fill({ date: "2026-12-01", text: "The name was wrong." }) });
    expect(screen.getByRole("button", { name: "Add a correction" })).toBeDisabled();
  });

  it("locks the corrections of a Post that is read only", () => {
    open({ ...initial, corrections: [{ date: "2026-12-01", text: "The name was wrong." }] }, { readOnly: true });
    expect(screen.getByRole("textbox", { name: "Correction text" })).toBeDisabled();
  });
});

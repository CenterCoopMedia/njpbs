import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UploadTray, type UploadTrayRow } from "../src/components/media/UploadTray";
import { ShellUploadTrayView } from "../src/components/media/ShellUploadTrayView";

function setViewport(compact: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: compact,
      media: "",
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}

beforeEach(() => setViewport(false));

describe("UploadTray", () => {
  it("renders controlled progress and only the supplied row actions", () => {
    const stop = vi.fn();
    const retry = vi.fn();
    const clear = vi.fn();
    const view = vi.fn();
    const rows: UploadTrayRow[] = [
      { id: "active", name: "studio.png", status: "uploading", progress: 42, onStop: stop },
      { id: "failed", name: "report.pdf", status: "failed", message: "Upload did not finish.", onRetry: retry, onClear: clear },
      { id: "done", name: "bumper.png", status: "succeeded", onViewAsset: view },
    ];
    render(<UploadTray announcement="One of three files uploaded." collapsed={false} onOpen={vi.fn()} rows={rows} summary="Uploading 2 of 3" />);

    const region = screen.getByRole("region", { name: "Upload progress" });
    expect(within(region).getByRole("progressbar", { name: "studio.png upload progress" }))
      .toHaveAttribute("value", "42");
    expect(within(region).getByText("Upload did not finish.")).toBeVisible();
    // A row without its own message says its state in plain words.
    expect(within(region).getByText("Uploading 42%")).toBeVisible();
    expect(within(region).getByText("Uploaded")).toBeVisible();
    expect(within(region).getByRole("status")).toHaveTextContent("One of three files uploaded.");
    const stopButton = within(region).getByRole("button", { name: "Stop studio.png" });
    const retryButton = within(region).getByRole("button", { name: "Try again for report.pdf" });
    const clearButton = within(region).getByRole("button", { name: "Clear report.pdf" });
    const viewButton = within(region).getByRole("button", { name: "Open bumper.png" });
    expect([stopButton, retryButton, clearButton, viewButton].map(button => button.textContent))
      .toEqual(["Stop", "Try again", "", ""]);

    fireEvent.click(stopButton);
    fireEvent.click(retryButton);
    fireEvent.click(clearButton);
    fireEvent.click(viewButton);
    expect(stop).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledOnce();
    expect(view).toHaveBeenCalledOnce();
  });

  it("puts the actions of every row in one order, and keeps an action that deletes a file as text", async () => {
    const every = { onRetry: vi.fn(), onViewAsset: vi.fn(), onRecycle: vi.fn(), onClear: vi.fn() };
    const rows: UploadTrayRow[] = [
      { id: "a", name: "dock.jpg", status: "succeeded", ...every },
      { id: "b", name: "pier.jpg", status: "failed", onRetry: vi.fn(), onClear: vi.fn(), clearText: "Remove", clearLabel: "Remove pier.jpg" },
    ];
    render(<UploadTray collapsed={false} onOpen={vi.fn()} rows={rows} summary="Done" />);
    const names = screen.getAllByRole("listitem").map((item) =>
      within(item).getAllByRole("button").map((button) => button.getAttribute("aria-label")));
    expect(names).toEqual([
      ["Try again for dock.jpg", "Open dock.jpg", "Move dock.jpg to the recycle bin", "Clear dock.jpg"],
      ["Try again for pier.jpg", "Remove pier.jpg"],
    ]);
    expect(screen.getByRole("button", { name: "Remove pier.jpg" })).toHaveTextContent("Remove");
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Clear dock.jpg" }), { pointerType: "mouse" });
    expect(await screen.findByRole("tooltip", { hidden: true })).toHaveTextContent("Clear dock.jpg");
  });

  it("announces each row result once while the rows are collapsed, including results that arrive together or change later", () => {
    const transfer: UploadTrayRow = { id: "t", name: "clip.mp4", status: "uploading" };
    const receipt = (id: string, name: string, message: string): UploadTrayRow =>
      ({ id, name, status: "succeeded", message, announceMessage: true });
    const tray = (rows: UploadTrayRow[]) =>
      <UploadTray collapsed onCollapsedChange={vi.fn()} onOpen={vi.fn()} rows={rows} summary="1 of 3 done" />;
    const view = render(tray([transfer]));
    const log = screen.getByRole("log", { name: "Upload results" });
    expect(log).toBeEmptyDOMElement();

    // One status poll settles two receipts; the collapsed tray shows no rows but reads both.
    const first = receipt("r1", "clip.mp4", "clip.mp4 is already in the video library.");
    const second = receipt("r2", "intro.mp4", "intro.mp4 uploaded. The viewing copy is being made.");
    view.rerender(tray([transfer, first, second]));
    expect(screen.queryByText("clip.mp4 is already in the video library.")).toBeNull();
    expect([...log.children].map(entry => entry.textContent)).toEqual([
      "clip.mp4. clip.mp4 is already in the video library.",
      "intro.mp4. intro.mp4 uploaded. The viewing copy is being made.",
    ]);

    // The earlier receipt changes after the later one was added: only the change is read.
    const ready = { ...second, message: "intro.mp4 uploaded. The viewing copy is ready." };
    view.rerender(tray([first, ready]));
    view.rerender(tray([first, ready]));
    expect([...log.children].map(entry => entry.textContent)).toEqual([
      "clip.mp4. clip.mp4 is already in the video library.",
      "intro.mp4. intro.mp4 uploaded. The viewing copy is being made.",
      "intro.mp4. intro.mp4 uploaded. The viewing copy is ready.",
    ]);
  });

  it("reads every result of one update, even more results than the log keeps", () => {
    const rows = (count: number, word: string) => Array.from({ length: count }, (_, index): UploadTrayRow =>
      ({ id: `r${index}`, name: `clip-${index}.mp4`, status: "succeeded", message: `${word} ${index}`, announceMessage: true }));
    const tray = (list: UploadTrayRow[]) => <UploadTray collapsed onCollapsedChange={vi.fn()} onOpen={vi.fn()} rows={list} summary="Uploads" />;
    const view = render(tray([]));
    view.rerender(tray(rows(12, "Saved")));
    const log = screen.getByRole("log", { name: "Upload results" });
    expect(log.children).toHaveLength(12);
    expect(log.firstElementChild).toHaveTextContent("clip-0.mp4. Saved 0");
    view.rerender(tray(rows(1, "Ready")));
    expect([...log.children].map(entry => entry.textContent).at(-1)).toBe("clip-0.mp4. Ready 0");
    expect(log.children).toHaveLength(10);
  });

  it("keeps reading results while the narrow-screen upload drawer makes the tray inert", () => {
    setViewport(true);
    const transfer: UploadTrayRow = { id: "t", name: "clip.mp4", status: "uploading" };
    const view = render(<ShellUploadTrayView rows={[transfer]} summary="0 of 1 done" />);
    fireEvent.click(screen.getByRole("button", { name: "Open upload details, 0 of 1 done" }));
    expect(screen.getByRole("dialog", { name: "Uploads" })).toBeInTheDocument();
    const receipt: UploadTrayRow = { id: "r", name: "clip.mp4", status: "succeeded", message: "clip.mp4 is already in the video library.", announceMessage: true };
    view.rerender(<ShellUploadTrayView rows={[receipt]} summary="1 of 1 done" />);
    const log = screen.getByRole("log", { name: "Upload results" });
    expect(document.querySelector(".media-upload-tray-dock")).toHaveAttribute("inert");
    expect(log.closest("[inert]")).toBeNull();
    expect(log).toHaveTextContent("clip.mp4. clip.mp4 is already in the video library.");
  });

  it("reads a shown row result only through the log, never from the row as well", () => {
    const row: UploadTrayRow = { id: "r", name: "clip.mp4", status: "succeeded", message: "clip.mp4 uploaded.", announceMessage: true };
    render(<UploadTray collapsed={false} onOpen={vi.fn()} rows={[row]} summary="1 of 1 done" />);
    expect(screen.getByText("clip.mp4 uploaded.")).toBeVisible();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("log", { name: "Upload results" })).toHaveTextContent("clip.mp4. clip.mp4 uploaded.");
  });

  it("collapses through its owner and expands from its summary pill", () => {
    function Harness() {
      const [collapsed, setCollapsed] = useState(false);
      return <UploadTray collapsed={collapsed} onCollapsedChange={setCollapsed} onOpen={() => undefined}
        rows={[{ id: "active", name: "studio.png", status: "uploading" }]}
        summary="Uploading 1 of 1" />;
    }
    render(<Harness />);
    const collapse = screen.getByRole("button", { name: "Collapse upload tray" });
    collapse.focus();
    fireEvent.click(collapse);
    expect(screen.queryByText("studio.png")).toBeNull();
    const pill = screen.getByRole("button", { name: "Uploading 1 of 1" });
    expect(pill).toHaveAttribute("aria-expanded", "false");
    expect(pill).toHaveFocus();
    fireEvent.click(pill);
    expect(screen.getByText("studio.png")).toBeVisible();
    expect(screen.getByRole("button", { name: "Collapse upload tray" })).toHaveFocus();
  });

  it("moves focus to the next row action when Clear removes a row", () => {
    function Harness() {
      const [rows, setRows] = useState<UploadTrayRow[]>([
        { id: "failed", name: "report.pdf", status: "failed" },
        { id: "done", name: "bumper.png", status: "succeeded", onViewAsset: () => undefined },
      ]);
      const controlled = rows.map(row => row.id === "failed"
        ? { ...row, onClear: () => setRows(current => current.filter(item => item.id !== row.id)) }
        : row);
      return <UploadTray collapsed={false} onOpen={() => undefined} rows={controlled} summary="1 of 2 uploaded" />;
    }

    render(<Harness />);
    const clear = screen.getByRole("button", { name: "Clear report.pdf" });
    clear.focus();
    fireEvent.click(clear);
    expect(screen.queryByText("report.pdf")).toBeNull();
    expect(screen.getByRole("button", { name: "Open bumper.png" })).toHaveFocus();
  });

  it("uses the compact pill below 62rem and opens the owner sheet", () => {
    setViewport(true);
    const open = vi.fn();
    render(<UploadTray collapsed={false}
      onOpen={open}
      rows={[{ id: "active", name: "studio.png", status: "uploading", progress: 20 }]}
      summary="Uploading 1 of 1" />);
    const pill = screen.getByRole("button", { name: "Open upload details, Uploading 1 of 1" });
    expect(pill).toHaveClass("media-upload-tray-pill");
    fireEvent.click(pill);
    expect(open).toHaveBeenCalledOnce();
    expect(screen.queryByText("studio.png")).toBeNull();

  });

  it("names a blocked compact sheet action and still lets a desktop tray expand", () => {
    setViewport(true);
    const open = vi.fn();
    const compact = render(<UploadTray collapsed={false}
      onOpen={open}
      openLockedReason="Save or discard video details first."
      rows={[{ id: "video", name: "studio.mp4", status: "paused" }]}
      summary="1 of 1 paused" />);
    const phonePill = screen.getByRole("button", { name: "Open upload details, 1 of 1 paused" });
    expect(phonePill).toHaveAttribute("aria-disabled", "true");
    expect(phonePill).toHaveAccessibleDescription("Save or discard video details first.");
    fireEvent.click(phonePill);
    expect(open).not.toHaveBeenCalled();
    compact.unmount();

    setViewport(false);
    function DesktopHarness() {
      const [collapsed, setCollapsed] = useState(true);
      return <UploadTray collapsed={collapsed} onCollapsedChange={setCollapsed}
        onOpen={open}
        openLockedReason="Save or discard video details first."
        rows={[{ id: "video", name: "studio.mp4", status: "paused" }]}
        summary="1 of 1 paused" />;
    }
    render(<DesktopHarness />);
    const desktopPill = screen.getByRole("button", { name: "1 of 1 paused" });
    expect(desktopPill).not.toHaveAttribute("aria-disabled");
    fireEvent.click(desktopPill);
    expect(screen.getByText("studio.mp4")).toBeVisible();
  });
});

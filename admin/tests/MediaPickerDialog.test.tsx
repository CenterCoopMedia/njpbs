import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { MediaPickerDialog } from "../src/components/MediaPickerDialog";
import { ShellProvider, type ShellData } from "../src/routes/ShellContext";
import { closeUploadDialog, uploadDialogRequest } from "../src/lib/upload-dialog-store";
import type { ListMediaResponse, MediaAssetSummary } from "../src/lib/functions";

afterEach(() => {
  cleanup();
  closeUploadDialog();
});

const shell: ShellData = {
  principal: { id: "editor-1", grants: [{ role: "editor" }] },
  user: { uid: "", email: "editor@example.org", displayName: "Editor" },
  userDoc: null,
  signOut: () => {},
  getIdToken: async () => "id-token",
};

const image: MediaAssetSummary = {
  id: "asset-news-desk",
  name: "News desk",
  originalName: "news-desk.png",
  category: "news",
  categories: ["news"],
  tags: ["studio"],
  description: null,
  altText: "A presenter at the news desk",
  license: "NJ PBS owned",
  credit: "NJ PBS",
  mimeType: "image/png",
  kind: "image",
  sizeBytes: 2_048,
  width: 1_600,
  height: 900,
  url: "https://media.njpbs.org/news-desk.png",
  lifecycle: "active",
  version: 1,
  etag: '"media.YXNzZXQtbmV3cy1kZXNr.1"',
  createdAt: "2026-08-13T12:00:00.000Z",
  createdBy: "editor-1",
  updatedAt: "2026-08-13T12:00:00.000Z",
  updatedBy: "editor-1",
};

const uploadedImage: MediaAssetSummary = {
  ...image,
  id: "asset-field-report",
  name: "Field report",
  originalName: "field-report.png",
  altText: "A reporter interviewing a guest outdoors",
  url: "https://media.njpbs.org/field-report.png",
  etag: '"media.YXNzZXQtZmllbGQtcmVwb3J0.1"',
};

function selection() {
  return {
    success: true as const,
    records: [image],
    total: 1,
    allCount: 1,
    page: 1,
    pageCount: 1,
    categoryCounts: { news: 1 },
    kindCounts: { image: 1, document: 0 },
  };
}

describe("MediaPickerDialog", () => {
  it("renders outside transformed editor cards", async () => {
    const loadMedia = vi.fn().mockResolvedValue(selection());
    const { container } = render(
      <section style={{ transform: "translateY(-1px)", overflow: "hidden" }}>
        <MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />
      </section>,
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Choose an image",
    });
    expect(container).not.toContainElement(dialog);
    expect(document.body).toContainElement(dialog);
    expect(dialog.closest("form, dialog")).toBeNull();
  });

  it("loads authorized images and returns the selected asset", async () => {
    const loadMedia = vi.fn().mockResolvedValue(selection());
    const onSelect = vi.fn();
    render(
      <MediaPickerDialog
        currentAssetId="asset-news-desk"
        loadMedia={loadMedia}
        onClose={() => {}}
        onSelect={onSelect}
      />,
    );

    expect(await screen.findByRole("button", { name: /^News desk/ })).toHaveAttribute("aria-pressed", "true");
    expect(loadMedia).toHaveBeenCalledWith({
      q: "",
      categories: [],
      kinds: ["image"],
      sort: "updatedAt",
      direction: "desc",
      page: 1,
    });

    fireEvent.click(screen.getByRole("button", { name: /^News desk/ }));
    expect(onSelect).toHaveBeenCalledWith(image);
  });

  it("searches from page one and retries a failed request", async () => {
    const loadMedia = vi.fn().mockRejectedValueOnce(new Error("Media is offline")).mockResolvedValue(selection());
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);

    expect(await screen.findByText("Media is offline")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /^News desk/ })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search images" }), {
      target: { value: "desk" },
    });
    const callsBeforeSearch = loadMedia.mock.calls.length;
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.submit(screen.getByRole("search"));
      });
      expect(loadMedia).toHaveBeenLastCalledWith(expect.objectContaining({ q: "desk", page: 1, kinds: ["image"] }));
      expect(loadMedia).toHaveBeenCalledTimes(callsBeforeSearch + 1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(loadMedia).toHaveBeenCalledTimes(callsBeforeSearch + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("updates after a typing pause and keeps the current grid when refresh fails", async () => {
    let rejectSearch: (reason?: unknown) => void = () => {};
    const loadMedia = vi
      .fn()
      .mockResolvedValueOnce(selection())
      .mockImplementationOnce(
        () =>
          new Promise<ListMediaResponse>((_resolve, reject) => {
            rejectSearch = reject;
          }),
      )
      .mockResolvedValue(selection());
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);

    expect(await screen.findByRole("button", { name: /^News desk/ })).toBeInTheDocument();
    const grid = screen.getByRole("list", { name: "Available images" });
    const search = screen.getByRole("searchbox", { name: "Search images" });
    vi.useFakeTimers();
    try {
      fireEvent.change(search, { target: { value: "desk" } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(299);
      });
      expect(loadMedia).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(loadMedia).toHaveBeenLastCalledWith(expect.objectContaining({ q: "desk", page: 1 }));
      expect(grid.closest(".media-picker-results")).toHaveAttribute("aria-busy", "true");

      await act(async () => {
        rejectSearch(new Error("Search refresh failed"));
      });
      expect(screen.getByText("Search refresh failed")).toBeInTheDocument();
      expect(grid).toBeInTheDocument();
      expect(grid.closest(".media-picker-results")).not.toHaveAttribute("aria-busy");

      fireEvent.change(search, { target: { value: "" } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(loadMedia).toHaveBeenLastCalledWith(expect.objectContaining({ q: "", page: 1 }));
      expect(screen.queryByText("Search refresh failed")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    const loadMedia = vi.fn().mockResolvedValue(selection());

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Choose image
          </button>
          {open ? (
            <MediaPickerDialog
              currentAssetId=""
              loadMedia={loadMedia}
              onClose={() => setOpen(false)}
              onSelect={() => {}}
            />
          ) : null}
        </>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Choose image" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", {
      name: "Choose an image",
    });
    expect(screen.getByRole("searchbox", { name: "Search images" })).toHaveFocus();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("keeps focus in the dialog after a backdrop press and wraps Tab focus", async () => {
    const loadMedia = vi.fn().mockResolvedValue(selection());
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);

    const dialog = await screen.findByRole("dialog", {
      name: "Choose an image",
    });
    const search = screen.getByRole("searchbox", { name: "Search images" });
    expect(search).toHaveFocus();

    const overlay = dialog.parentElement;
    expect(overlay).toHaveClass("media-picker-overlay");
    fireEvent.mouseDown(overlay!);
    expect(search).toHaveFocus();

    const close = screen.getByRole("button", { name: "Close" });
    const asset = screen.getByRole("button", { name: /^News desk/ });
    close.focus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(asset).toHaveFocus();
    fireEvent.keyDown(asset, { key: "Tab" });
    expect(close).toHaveFocus();
  });

  it("keeps legacy numbered paging for a narrow loader", async () => {
    const loadMedia = vi.fn().mockImplementation(async (query) => ({
      ...selection(),
      page: query.page,
      pageCount: 2,
    }));
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);

    expect(await screen.findByText("Page 1 of 2")).toBeVisible();
    const firstNext = screen.getByRole("button", { name: "Next page" });
    firstNext.focus();
    fireEvent.click(firstNext);
    const secondPage = await screen.findByText("Page 2 of 2");
    expect(secondPage).toBeVisible();
    const previous = screen.getByRole("button", { name: "Previous page" });
    await waitFor(() => expect(previous).toHaveFocus());
    expect(loadMedia).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));

    previous.focus();
    fireEvent.click(previous);
    const firstPage = await screen.findByText("Page 1 of 2");
    expect(firstPage).toBeVisible();
    const next = screen.getByRole("button", { name: "Next page" });
    await waitFor(() => expect(next).toHaveFocus());
    expect(loadMedia).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
  });

  it("keeps the current grid on screen while the next page loads", async () => {
    let finishSecondPage: (value: ListMediaResponse) => void = () => {};
    const loadMedia = vi.fn().mockImplementation(async (query) => {
      if (query.page === 1) return { ...selection(), page: 1, pageCount: 2 };
      return new Promise<ListMediaResponse>((resolve) => {
        finishSecondPage = resolve;
      });
    });
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);

    expect(await screen.findByText("Page 1 of 2")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));

    // The first page's images stay mounted and marked busy rather than being replaced by a
    // loading line, so the person keeps their place while the next page arrives.
    const grid = screen.getByRole("list", { name: "Available images" });
    expect(grid).toBeInTheDocument();
    expect(grid.closest(".media-picker-results")).toHaveAttribute("aria-busy", "true");
    const updating = screen.getByText("Updating images");
    expect(updating).toBeInTheDocument();
    // The refresh path gets the shared indicator, not only a sentence beside a dimmed grid.
    expect(updating.closest(".loading-indicator")?.querySelector(".spinner")).not.toBeNull();
    expect(screen.queryByText("Loading images…")).toBeNull();

    finishSecondPage({ ...selection(), page: 2, pageCount: 2 });
    expect(await screen.findByText("Page 2 of 2")).toBeVisible();
    expect(grid.closest(".media-picker-results")).not.toHaveAttribute("aria-busy");
  });

  it("pages forward and back with opaque cursor history", async () => {
    const loadMedia = vi.fn(async (query) =>
      query.cursor
        ? {
            success: true as const,
            records: [uploadedImage],
            paging: "cursor" as const,
            nextCursor: null,
            total: 2,
            allCount: 2,
            page: 2,
            pageCount: null,
            categoryCounts: null,
            kindCounts: null,
          }
        : {
            success: true as const,
            records: [image],
            paging: "cursor" as const,
            nextCursor: "cursor_page_2_token_1234567890ab",
            total: null,
            allCount: null,
            page: 1,
            pageCount: null,
            categoryCounts: null,
            kindCounts: null,
          },
    );
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);

    expect(await screen.findByText("Page 1 · reload returns to page 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByRole("button", { name: /^Field report/ })).toBeVisible();
    expect(loadMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: "cursor_page_2_token_1234567890ab",
        page: 2,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(await screen.findByRole("button", { name: /^News desk/ })).toBeVisible();
    expect(loadMedia).toHaveBeenLastCalledWith(expect.not.objectContaining({ cursor: expect.anything() }));
  });

  it("offers Next when a bounded cursor page has no verified matches", async () => {
    const loadMedia = vi.fn(async (query) =>
      query.cursor
        ? {
            success: true as const,
            records: [image],
            paging: "cursor" as const,
            nextCursor: null,
            total: 1,
            allCount: null,
            page: 2,
            pageCount: null,
            categoryCounts: null,
            kindCounts: null,
          }
        : {
            success: true as const,
            records: [],
            paging: "cursor" as const,
            nextCursor: "cursor_page_2_token_1234567890ab",
            total: null,
            allCount: null,
            page: 1,
            pageCount: null,
            categoryCounts: null,
            kindCounts: null,
          },
    );
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);

    expect(await screen.findByText("Search continues")).toBeVisible();
    expect(screen.getByText("No matches on this page. Continue to search more items.")).toBeVisible();
    expect(screen.queryByText("No images found")).toBeNull();
    const countStatus = document.querySelector(".media-picker-count[role=status]");
    expect(countStatus?.querySelector("[role=status]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByRole("button", { name: /^News desk/ })).toBeVisible();
    expect(document.querySelector(".media-picker-count[role=status]")).toBe(countStatus);
    expect(countStatus?.querySelector("[role=status]")).toBeNull();
  });

  it("keeps Previous on an empty terminal cursor page after earlier matches", async () => {
    const loadMedia = vi.fn(async (query) =>
      query.cursor
        ? {
            success: true as const,
            records: [],
            paging: "cursor" as const,
            nextCursor: null,
            total: 1,
            allCount: null,
            page: 2,
            pageCount: null,
            categoryCounts: null,
            kindCounts: null,
          }
        : {
            success: true as const,
            records: [image],
            paging: "cursor" as const,
            nextCursor: "cursor_page_2_token_1234567890ab",
            total: null,
            allCount: null,
            page: 1,
            pageCount: null,
            categoryCounts: null,
            kindCounts: null,
          },
    );
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);

    await screen.findByRole("button", { name: /^News desk/ });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("No matches on this page", { selector: ".empty-state-title" })).toBeVisible();
    expect(screen.getByText("No matches on this page. Return to a previous page.")).toBeVisible();
    expect(screen.queryByText("No images found")).toBeNull();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
  });

  it("keeps the picker choose-only when upload permission is absent", async () => {
    const loadMedia = vi.fn().mockResolvedValue(selection());
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);

    expect(await screen.findByRole("button", { name: /^News desk/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upload image" })).not.toBeInTheDocument();
  });

  it("names the search when it finds nothing", async () => {
    const loadMedia = vi.fn(async (query: { q: string }) =>
      query.q ? { ...selection(), records: [], total: 0, allCount: 0 } : selection(),
    );
    render(<MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={() => {}} />);
    const search = (await screen.findByRole("searchbox", { name: "Search images" })) as HTMLInputElement;
    await screen.findByRole("button", { name: /^News desk/ });
    fireEvent.change(search, { target: { value: "harbor" } });
    fireEvent.submit(search.form!);
    expect(await screen.findByText('No images match "harbor"')).toBeVisible();
    expect(screen.getByText("Check the spelling, or try fewer or other words.")).toBeVisible();
    // While the next search runs, the message still names the search on screen.
    loadMedia.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.change(search, { target: { value: "dock" } });
    fireEvent.submit(search.form!);
    await waitFor(() => expect(loadMedia).toHaveBeenLastCalledWith(expect.objectContaining({ q: "dock" })));
    expect(screen.getByText('No images match "harbor"')).toBeVisible();
    expect(screen.queryByText('No images match "dock"')).toBeNull();
  });
  it("opens the shared upload dialog and selects one new image after the list reloads", async () => {
    const loadMedia = vi
      .fn()
      .mockResolvedValueOnce(selection())
      .mockResolvedValueOnce({ ...selection(), records: [uploadedImage, image], total: 2, allCount: 2 });
    const onSelect = vi.fn();
    render(
      <ShellProvider value={shell}>
        <MediaPickerDialog currentAssetId="" loadMedia={loadMedia} onClose={() => {}} onSelect={onSelect} />
      </ShellProvider>,
    );
    await screen.findByRole("button", { name: /^News desk/ });
    fireEvent.click(screen.getByRole("button", { name: "Upload image" }));
    const request = uploadDialogRequest();
    expect(request?.caller?.scope).toBe("image");
    act(() => (request!.caller as { onUploaded: (assets: MediaAssetSummary[], result: { reused: never[] }) => void }).onUploaded([uploadedImage], { reused: [] }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(uploadedImage));
    expect(loadMedia).toHaveBeenCalledTimes(2);
  });

  it("asks for a PDF upload from a PDF picker and leaves a choice of several uploads to the person", async () => {
    const loadMedia = vi.fn().mockResolvedValue(selection());
    const onSelect = vi.fn();
    render(
      <ShellProvider value={shell}>
        <MediaPickerDialog
          kind="document"
          currentAssetId=""
          loadMedia={loadMedia}
          onClose={() => {}}
          onSelect={onSelect}
        />
      </ShellProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Upload PDF" }));
    const request = uploadDialogRequest();
    expect(request?.caller?.scope).toBe("document");
    act(() =>
      (request!.caller as { onUploaded: (assets: MediaAssetSummary[], result: { reused: never[] }) => void }).onUploaded([image, uploadedImage], { reused: [] }),
    );
    await waitFor(() => expect(loadMedia).toHaveBeenCalledTimes(2));
    expect(onSelect).not.toHaveBeenCalled();
  });
});

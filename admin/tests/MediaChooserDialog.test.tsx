import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaChooserDialog } from "../src/components/media/MediaChooserDialog";
import type { SourceMediaAssetSummary } from "../src/lib/source-media";
import { ShellProvider, type ShellData } from "../src/routes/ShellContext";
import { connectVideoTransfers, uploadWorkChanged } from "../src/lib/upload-batch-store";
import { closeUploadDialog, uploadDialogRequest } from "../src/lib/upload-dialog-store";

// Only the network boundary is faked. Video list pages answer in order; any other request
// (favorites, saved views) gets an empty success.
type Page = { status?: number; body: Record<string, unknown> };
function stubVideoPages(pages: Page[]) {
  const fetchMock = vi.fn(async (url: string) => {
    const endpoint = String(url).split("/").at(-1)!;
    const reply: Page =
      endpoint === "cmsListSourceMedia" ? pages.shift()! : { body: { success: true, records: [], states: [] } };
    const status = reply.status ?? 200;
    return {
      ok: status < 400,
      status,
      statusText: "",
      headers: { get: () => null },
      json: async () => reply.body,
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
function listBodies(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith("/cmsListSourceMedia"))
    .map(([, init]) => JSON.parse((init as RequestInit).body as string));
}
const page = (records: SourceMediaAssetSummary[], nextCursor: string | null = null) => ({
  body: { success: true, records, nextCursor, hasMore: nextCursor !== null, total: records.length },
});
const asset = (changes: Partial<SourceMediaAssetSummary>): SourceMediaAssetSummary => ({
  id: "clip-1",
  sourceId: "video-library",
  name: "Station clip",
  description: null,
  originalName: "clip.mov",
  mimeType: "video/quicktime",
  kind: "video",
  sizeBytes: 10,
  preview: "browser",
  viewingCopy: { state: "ready", durationSeconds: 65 },
  license: "Station owned",
  credit: null,
  tags: [],
  rightsStatus: "complete",
  version: 1,
  createdAt: null,
  updatedAt: null,
  ...changes,
});

const shell: ShellData = {
  principal: { id: "editor-1", grants: [{ role: "editor" }] },
  user: { uid: "", email: "editor@example.org", displayName: "Editor" },
  userDoc: null,
  signOut: () => {},
  getIdToken: async () => "id-token",
};
function chooser(props: { open?: boolean; onChoose?: (choice: unknown) => void } = {}) {
  return (
    <ShellProvider value={shell}>
      <MediaChooserDialog
        open={props.open ?? true}
        title="Choose a video"
        confirmLabel="Use this video"
        types={["video"]}
        onClose={() => {}}
        onChoose={props.onChoose ?? (() => {})}
      />
    </ShellProvider>
  );
}
const card = (name: RegExp) => screen.findByRole("button", { name });

afterEach(() => vi.unstubAllGlobals());

describe("choosing a video", () => {
  it("lets staff choose a video whose rights are pending, then confirm it", async () => {
    const pending = asset({ name: "Pending clip", rightsStatus: "pending" });
    const fetchMock = stubVideoPages([page([pending])]);
    const onChoose = vi.fn();
    render(chooser({ onChoose }));

    fireEvent.click(await card(/^Pending clip, video, 1:05$/));
    fireEvent.click(screen.getByRole("button", { name: "Use this video" }));
    expect(onChoose).toHaveBeenCalledWith({ type: "video", asset: pending });
    expect(listBodies(fetchMock)[0]).toMatchObject({ sourceId: "video-library" });
  });

  it("lists a video without a web copy, greyed with the reason, and does not choose it", async () => {
    stubVideoPages([page([asset({ name: "Still processing", viewingCopy: { state: "processing" } })])]);
    render(chooser());

    fireEvent.click(await card(/^Still processing, video/));
    expect(screen.getAllByText(/Web copy still processing/).length).toBeGreaterThan(0);
    expect(screen.getByText("Nothing selected")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Use this video" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lists a video that finished after staff closed the upload window", async () => {
    const fetchMock = stubVideoPages([page([]), page([asset({ name: "Late clip" })])]);
    let landed = 0;
    connectVideoTransfers({
      hasUnsavedWork: () => false,
      hasRunning: () => false,
      stopAll: () => {},
      hiddenTransfers: () => "",
      landedVideos: (sourceId) => (sourceId === "video-library" ? landed : 0),
      loadShellRows: () => Promise.reject(new Error("The chooser shows no transfer rows.")),
    });
    render(chooser());
    await screen.findByText("No videos match");

    act(() => {
      landed = 1;
      uploadWorkChanged();
    });
    expect(await card(/^Late clip/)).toBeTruthy();
    expect(listBodies(fetchMock)).toHaveLength(2);
    // Staff who dismiss the finished row in the Uploads list ask for nothing new.
    act(() => {
      landed = 0;
      uploadWorkChanged();
    });
    expect(listBodies(fetchMock)).toHaveLength(2);
  });

  it("makes a video choosable in the open window when its web copy becomes ready", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const busy = asset({ id: "clip-busy", name: "New clip", viewingCopy: { state: "processing" } });
      const first = asset({ id: "clip-first", name: "First clip" });
      const copy = { state: "ready" as const, durationSeconds: 65 };
      const poster = { assetId: "clip-busy", url: "https://media.example.org/poster.jpg", expiresAt: "2099-01-01" };
      const status = (viewingCopy: SourceMediaAssetSummary["viewingCopy"]) => ({
        body: { success: true, records: [{ id: "clip-busy", viewingCopy }] },
      });
      const ready = page([{ ...busy, viewingCopy: copy }]);
      const fetchMock = stubVideoPages([
        page([first, busy]),
        status({ state: "processing" }),
        status(copy),
        { body: { ...ready.body, posters: [poster] } },
      ]);
      const onChoose = vi.fn();
      render(chooser({ onChoose }));

      const open = await card(/^New clip, video/);
      open.focus();
      fireEvent.click(await card(/^First clip, video/));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.getAllByText(/Web copy still processing/).length).toBeGreaterThan(0);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.queryByText(/Web copy still processing/)).toBeNull();
      const note = "The web copy is ready. You can choose this video now.";
      expect(screen.getAllByText(note).length).toBeGreaterThan(0);
      expect(screen.getByText(`New clip: ${note}`).getAttribute("role")).toBe("status");
      expect(open.getAttribute("aria-describedby")).toBeTruthy();
      expect(screen.getByText("2 videos")).toBeTruthy();
      // The list stays as it is: the same cards, the same choice and the same focus.
      expect(open.isConnected).toBe(true);
      expect(screen.getByText(/^Selected: First clip/)).toBeTruthy();
      expect(document.activeElement).toBe(open);
      await waitFor(() => expect(document.querySelector(`img[src="${poster.url}"]`)).toBeTruthy());

      fireEvent.click(open);
      fireEvent.click(screen.getByRole("button", { name: "Use this video" }));
      expect(onChoose).toHaveBeenCalledWith({ type: "video", asset: { ...busy, viewingCopy: copy } });
      expect(listBodies(fetchMock).slice(1)).toEqual([
        { sourceId: "video-library", pendingIds: ["clip-busy"] },
        { sourceId: "video-library", pendingIds: ["clip-busy"] },
        { sourceId: "video-library", assetId: "clip-busy", posters: true },
      ]);
      // Nothing is left to follow, so the window asks no more.
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(listBodies(fetchMock)).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the new file of a video that was replaced while the window is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const old = asset({
        id: "clip-busy",
        name: "New clip",
        fileVersion: "old",
        viewingCopy: { state: "processing" },
      });
      const copy = { state: "ready" as const, durationSeconds: 65 };
      const poster = (name: string) => ({
        assetId: "clip-busy",
        url: `https://media.example.org/${name}.jpg`,
        expiresAt: "2099-01-01",
      });
      const shown = () => document.querySelector(".media-tile img")?.getAttribute("src");
      const replaced = { ...old, version: old.version + 1, fileVersion: "new", viewingCopy: copy };
      const fetchMock = stubVideoPages([
        page([old]),
        { body: { success: true, records: [{ id: "clip-busy", fileVersion: "new", viewingCopy: copy }] } },
        { body: { ...page([replaced]).body, posters: [poster("second")] } },
        { body: { ...page([{ ...replaced, fileVersion: "third" }]).body, posters: [poster("third")] } },
      ]);
      const onChoose = vi.fn();
      render(chooser({ onChoose }));
      const open = await card(/^New clip, video/);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await waitFor(() => expect(screen.queryByText(/Web copy still processing/)).toBeNull());
      fireEvent.click(open);
      fireEvent.click(screen.getByRole("button", { name: "Use this video" }));
      expect(onChoose).toHaveBeenCalledWith({ type: "video", asset: replaced });
      expect(shown()).toBe(poster("second").url);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(listBodies(fetchMock)).toHaveLength(3);
      // A list read after one more replacement shows the poster of that file.
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "clip" } });
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      await waitFor(() => expect(shown()).toBe(poster("third").url));
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a video that changes in the open window (#2099)", () => {
    const copy = { state: "ready" as const, durationSeconds: 65 };
    const working = { state: "processing" as const };
    const note = "The web copy is ready. You can choose this video now.";
    const poster = (assetId: string, name: string, expiresAt = "2099-01-01T00:00:00.000Z") => ({
      assetId,
      url: `https://media.example.org/${name}.jpg`,
      expiresAt,
    });
    const status = (...records: Partial<SourceMediaAssetSummary>[]): Page => ({ body: { success: true, records } });
    const withPosters = (records: SourceMediaAssetSummary[], ...posters: ReturnType<typeof poster>[]) => ({
      body: { ...page(records).body, posters },
    });
    const shown = () => document.querySelector(".media-tile img")?.getAttribute("src");
    const poll = () => act(() => vi.advanceTimersByTimeAsync(10_000));
    const search = async (value: string) => {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
      await act(() => vi.advanceTimersByTimeAsync(2_000));
    };
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("keeps the line that shows where the search words were found", async () => {
      const busy = asset({ id: "a", viewingCopy: working });
      const match = { field: "transcript" as const, excerpt: [{ text: "harbor", match: true }] };
      stubVideoPages([
        page([{ ...busy, match } as SourceMediaAssetSummary]),
        status({ id: "a", viewingCopy: copy }),
        withPosters([{ ...busy, viewingCopy: copy }], poster("a", "one")),
      ]);
      render(chooser());
      await card(/^Station clip, video/);
      expect(document.querySelector(".media-tile-match")?.textContent).toContain("harbor");
      await poll();
      await waitFor(() => expect(shown()).toBe(poster("a", "one").url));
      expect(document.querySelector(".media-tile-match")?.textContent).toContain("harbor");
    });

    it("takes the old picture away when the poster of a new file cannot be read", async () => {
      const old = asset({ id: "a", fileVersion: "old", viewingCopy: working });
      const next = { ...old, version: 2, fileVersion: "new", viewingCopy: copy };
      stubVideoPages([
        withPosters([old], poster("a", "old")),
        status({ id: "a", fileVersion: "new", viewingCopy: copy }),
        page([next]),
      ]);
      render(chooser());
      await card(/^Station clip, video/);
      expect(shown()).toBe(poster("a", "old").url);
      await poll();
      await waitFor(() => expect(screen.getAllByText(note).length).toBeGreaterThan(0));
      expect(shown()).toBeUndefined();
    });

    it("shows the poster address that ends last", async () => {
      const busy = asset({ id: "a", fileVersion: "one", viewingCopy: working });
      const done = { ...busy, viewingCopy: copy };
      stubVideoPages([
        page([busy]),
        status({ id: "a", fileVersion: "one", viewingCopy: copy }),
        withPosters([done], poster("a", "read", "2098-01-01T00:00:00.000Z")),
        withPosters([done], poster("a", "newer", "2098-01-01T01:00:00.000Z")),
      ]);
      render(chooser());
      await card(/^Station clip, video/);
      await poll();
      await waitFor(() => expect(shown()).toBe(poster("a", "read").url));
      await search("clip");
      await waitFor(() => expect(shown()).toBe(poster("a", "newer").url));
    });

    it("ends the message for screen readers when its video leaves the results", async () => {
      const busy = asset({ id: "a", viewingCopy: working });
      const done = { ...busy, viewingCopy: copy };
      stubVideoPages([
        page([busy]),
        status({ id: "a", viewingCopy: copy }),
        page([done]),
        page([asset({ id: "b", name: "Other clip" })]),
        page([done]),
      ]);
      render(chooser());
      await card(/^Station clip, video/);
      const region = document.querySelector(".media-chooser-body > [role=status]")!;
      await poll();
      await waitFor(() => expect(region.textContent).toBe(`Station clip: ${note}`));
      await search("other");
      await card(/^Other clip/);
      expect(region.textContent).toBe("");
      await search("station");
      await card(/^Station clip, video/);
      expect(region.textContent).toBe("");
    });

    it("tells a screen reader each time a video becomes ready, and once for each time", async () => {
      const [a, b] = ["a", "b"].map((id) => asset({ id, name: `Clip ${id}`, fileVersion: "1", viewingCopy: working }));
      const done = (video: SourceMediaAssetSummary) => ({ ...video, viewingCopy: copy });
      const again = { ...a, version: 2, fileVersion: "2" };
      stubVideoPages([
        page([a, b]),
        status({ id: "a", fileVersion: "1", viewingCopy: copy }, { id: "b", fileVersion: "1", viewingCopy: working }),
        page([done(a)]),
        status({ id: "b", fileVersion: "1", viewingCopy: copy }),
        page([done(b)]),
        // Staff replace the file of the first video, then search.
        page([again, done(b)]),
        status({ id: "a", fileVersion: "2", viewingCopy: copy }),
        page([done(again)]),
      ]);
      render(chooser());
      await card(/^Clip a, video/);
      const news: string[] = [];
      const region = document.querySelector(".media-chooser-body > [role=status]")!;
      const observer = new MutationObserver(() => {
        const text = region.textContent ?? "";
        if (text !== news.at(-1)) news.push(text);
      });
      observer.observe(region, { childList: true, characterData: true, subtree: true });
      await poll();
      await poll();
      await search("clip");
      await waitFor(() => expect(screen.getAllByText(/Web copy still processing/).length).toBeGreaterThan(0));
      await poll();
      await waitFor(() => expect(region.textContent).toBe(`Clip a: ${note}`));
      observer.disconnect();
      expect(news).toEqual([`Clip a: ${note}`, `Clip b: ${note}`, `Clip a: ${note}`]);
    });
  });

  it("does not start with the current video chosen when it has no usable web copy", async () => {
    stubVideoPages([
      page([asset({ id: "clip-busy", name: "Still processing", viewingCopy: { state: "processing" } })]),
    ]);
    render(
      <ShellProvider value={shell}>
        <MediaChooserDialog
          open
          title="Choose a video"
          confirmLabel="Use this video"
          types={["video"]}
          currentId="clip-busy"
          onClose={() => {}}
          onChoose={() => {}}
        />
      </ShellProvider>,
    );
    await card(/^Still processing, video/);
    expect(screen.getByText("Nothing selected")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Use this video" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("loads the next page with the cursor", async () => {
    const fetchMock = stubVideoPages([
      page([asset({ id: "clip-0" })], "page-2"),
      page([asset({ id: "clip-2", name: "Later clip" })]),
    ]);
    render(chooser());

    fireEvent.click(await screen.findByRole("button", { name: "Next page" }));
    expect(await card(/^Later clip/)).toBeTruthy();
    expect(listBodies(fetchMock)[1]).toMatchObject({ sourceId: "video-library", cursor: "page-2" });
  });

  it("sends a new request when staff retry after a failed list", async () => {
    const fetchMock = stubVideoPages([
      { status: 500, body: { error: "Source unavailable" } },
      page([asset({ name: "Recovered clip" })]),
    ]);
    render(chooser());

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await card(/^Recovered clip/)).toBeTruthy();
    expect(listBodies(fetchMock)).toHaveLength(2);
  });

  it("keeps the page and retries the same next page after it fails", async () => {
    const fetchMock = stubVideoPages([
      page([asset({ id: "clip-0", name: "First clip" })], "page-2"),
      { status: 500, body: { error: "Source unavailable" } },
      page([asset({ id: "clip-2", name: "Later clip" })]),
    ]);
    render(chooser());

    fireEvent.click(await screen.findByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Source unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^First clip/ })).toBeTruthy();
    // Paging waits for the failed page: another Next would stack the same cursor.
    expect((screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await card(/^Later clip/)).toBeTruthy();
    expect(listBodies(fetchMock).slice(1)).toEqual([
      expect.objectContaining({ cursor: "page-2" }),
      expect.objectContaining({ cursor: "page-2" }),
    ]);
  });

  it("says when favorites cannot load and offers to try again", async () => {
    const fetchMock = stubVideoPages([page([asset({})])]);
    fetchMock.mockImplementation((async (url: string) => {
      const endpoint = String(url).split("/").at(-1)!;
      const failed = endpoint === "cmsListMediaFavorites";
      const body =
        endpoint === "cmsListSourceMedia"
          ? page([asset({})]).body
          : failed
            ? { error: "Favorites are offline" }
            : { success: true, records: [], states: [] };
      return {
        ok: !failed,
        status: failed ? 500 : 200,
        statusText: "",
        headers: { get: () => null },
        json: async () => body,
      } as unknown as Response;
    }) as never);
    render(
      <ShellProvider value={{ ...shell, user: { ...shell.user, uid: "editor-1" } }}>
        <MediaChooserDialog
          open
          title="Choose a video"
          confirmLabel="Use this video"
          types={["video"]}
          onClose={() => {}}
          onChoose={() => {}}
        />
      </ShellProvider>,
    );
    expect(await screen.findByText("Favorites need attention")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("searches without submitting the post form it renders inside", async () => {
    const fetchMock = stubVideoPages([page([asset({})]), page([asset({})])]);
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(<form onSubmit={onSubmit}>{chooser()}</form>);
    await card(/^Station clip/);

    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "  storm  " } });
    fireEvent.submit(search.closest("form")!);
    await waitFor(() => expect(listBodies(fetchMock)).toHaveLength(2));
    expect(listBodies(fetchMock)[1]).toMatchObject({ sourceId: "video-library", q: "storm" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("starts again at the first page with nothing chosen when staff reopen it", async () => {
    const first = asset({ id: "clip-1", name: "First clip" });
    const fetchMock = stubVideoPages([
      page([first], "page-2"),
      page([asset({ id: "clip-2", name: "Later clip" })]),
      page([first], "page-2"),
    ]);
    const view = render(chooser());
    fireEvent.click(await screen.findByRole("button", { name: "Next page" }));
    fireEvent.click(await card(/^Later clip/));
    expect(screen.getByText("Selected: Later clip")).toBeTruthy();

    view.rerender(chooser({ open: false }));
    view.rerender(chooser());
    await waitFor(() => expect(listBodies(fetchMock)).toHaveLength(3));
    expect(listBodies(fetchMock)[2]).not.toHaveProperty("cursor");
    await card(/^First clip/);
    expect(screen.queryByRole("button", { name: /^Later clip/ })).toBeNull();
    expect(within(document.body).getByText("Nothing selected")).toBeTruthy();
  });
});

describe("choosing an image", () => {
  const image = (id: string, name: string) =>
    ({ id, name, kind: "image", tags: [], sizeBytes: 1000, url: `/${id}.webp`, width: 1600, height: 900 }) as never;
  const loader = (records: unknown[]) =>
    vi.fn(async () => ({
      success: true as const,
      records,
      total: records.length,
      allCount: records.length,
      page: 1,
      pageCount: 1,
      categoryCounts: {},
      kindCounts: { image: records.length, document: 0 },
    })) as never;
  function imageChooser(loadMedia: never, onChoose = vi.fn(), currentId?: string, principal = shell.principal) {
    return (
      <ShellProvider value={{ ...shell, principal }}>
        <MediaChooserDialog
          open
          title="Choose an image"
          confirmLabel="Use this image"
          types={["image"]}
          currentId={currentId}
          loadMedia={loadMedia}
          onClose={() => {}}
          onChoose={onChoose}
        />
      </ShellProvider>
    );
  }
  afterEach(() => closeUploadDialog());

  it("asks for images only and returns the chosen one", async () => {
    stubVideoPages([]);
    const garden = image("garden", "Garden State newsroom");
    const loadMedia = loader([garden]);
    const onChoose = vi.fn();
    render(imageChooser(loadMedia, onChoose));
    fireEvent.click(await card(/^Garden State newsroom, image/));
    fireEvent.click(screen.getByRole("button", { name: "Use this image" }));
    expect(onChoose).toHaveBeenCalledWith({ type: "image", asset: garden });
    expect((loadMedia as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ kinds: ["image"] });
  });

  it("starts with the caller's current image selected", async () => {
    stubVideoPages([]);
    render(imageChooser(loader([image("one", "First"), image("two", "Second")]), vi.fn(), "two"));
    expect(await screen.findByText("Selected: Second")).toBeTruthy();
  });

  it("keeps the one choice and the focus on the same card for every selection key", async () => {
    stubVideoPages([]);
    render(imageChooser(loader([image("one", "First"), image("two", "Second"), image("three", "Third")]), vi.fn(), "two"));
    const second = await card(/^Second, image/);
    act(() => second.focus());
    fireEvent.keyDown(second, { key: "a", ctrlKey: true });
    expect(screen.getByText("Selected: Second")).toBeTruthy();
    fireEvent.keyDown(second, { key: "ArrowRight", shiftKey: true });
    expect(screen.getByText("Selected: Third")).toBeTruthy();
    expect(document.activeElement).toBe(await card(/^Third, image/));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft", shiftKey: true });
    expect(screen.getByText("Selected: Second")).toBeTruthy();
    expect(document.activeElement).toBe(await card(/^Second, image/));
  });

  it("names the file behind the choice and when it replaced an earlier one", async () => {
    stubVideoPages([]);
    const replaced = {
      ...(image("two", "Second") as object),
      originalName: "second-v2.jpg",
      fileReplacedAt: "2026-12-20T17:00:00.000Z",
    };
    render(imageChooser(loader([replaced]), vi.fn(), "two"));
    expect(await screen.findByText("· second-v2.jpg · file replaced Dec 20, 2026")).toBeTruthy();
  });

  it("uploads through the shared upload dialog and selects the first upload in a fresh list", async () => {
    stubVideoPages([]);
    const fresh = image("fresh", "Fresh upload");
    const loadMedia = loader([image("one", "First")]);
    render(imageChooser(loadMedia));
    await card(/^First, image/);
    fireEvent.click(screen.getByRole("button", { name: "Upload media" }));
    const request = uploadDialogRequest();
    expect(request?.caller?.scope).toBe("image");
    act(() =>
      (request!.caller as { onUploaded: (assets: unknown[], result: { reused: never[] }) => void }).onUploaded(
        [fresh],
        { reused: [] },
      ),
    );
    expect(screen.getByText("Selected: Fresh upload")).toBeTruthy();
    await waitFor(() => expect((loadMedia as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2));
  });

  it("keeps an upload chosen when the refresh after it fails", async () => {
    stubVideoPages([]);
    const fresh = image("fresh", "Fresh upload");
    const first = image("one", "First");
    const loadMedia = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        records: [first],
        total: 1,
        allCount: 1,
        page: 1,
        pageCount: 1,
        categoryCounts: {},
        kindCounts: { image: 1, document: 0 },
      })
      .mockRejectedValueOnce(new Error("The library could not refresh."));
    const onChoose = vi.fn();
    render(imageChooser(loadMedia as never, onChoose));
    await card(/^First, image/);
    fireEvent.click(screen.getByRole("button", { name: "Upload media" }));
    const request = uploadDialogRequest();
    act(() =>
      (request!.caller as { onUploaded: (assets: unknown[], result: { reused: never[] }) => void }).onUploaded(
        [fresh],
        { reused: [] },
      ),
    );
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByText("Selected: Fresh upload")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use this image" }));
    expect(onChoose).toHaveBeenCalledWith({ type: "image", asset: fresh });
  });

  it("returns several images in the order chosen, with uploads after them", async () => {
    stubVideoPages([]);
    const [one, two, three] = [image("one", "First"), image("two", "Second"), image("three", "Third")];
    const onChooseMany = vi.fn();
    render(
      <ShellProvider value={shell}>
        <MediaChooserDialog
          open
          title="Choose images"
          confirmLabel="Add images"
          types={["image"]}
          loadMedia={loader([one, two, three])}
          onClose={() => {}}
          onChooseMany={onChooseMany}
        />
      </ShellProvider>,
    );
    fireEvent.click(await card(/^Third, image/));
    fireEvent.click(await card(/^First, image/));
    fireEvent.click(await card(/^Second, image/));
    fireEvent.click(await card(/^First, image/));
    expect(screen.getByText("2 images selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Upload media" }));
    act(() =>
      (uploadDialogRequest()!.caller as { onUploaded: (assets: unknown[], result: { reused: never[] }) => void }).onUploaded(
        [image("four", "Fourth"), image("five", "Fifth")],
        { reused: [] },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add 4 images" }));
    expect(onChooseMany.mock.calls[0][0].map((asset: { id: string }) => asset.id)).toEqual(["three", "two", "four", "five"]);
  });

  it("uploads a PDF from the PDF chooser and chooses it", async () => {
    stubVideoPages([]);
    const pdf = (id: string, name: string) =>
      ({
        id,
        name,
        kind: "document",
        tags: [],
        sizeBytes: 1000,
        url: `/${id}.pdf`,
        contentType: "application/pdf",
      }) as never;
    const minutes = pdf("minutes", "Board minutes");
    const loadMedia = vi.fn(async () => ({
      success: true as const,
      records: [pdf("notice", "Meeting notice")],
      total: 1,
      allCount: 1,
      page: 1,
      pageCount: 1,
      categoryCounts: {},
      kindCounts: { image: 0, document: 1 },
    }));
    const onChoose = vi.fn();
    render(
      <ShellProvider value={shell}>
        <MediaChooserDialog
          open
          title="Choose a PDF"
          confirmLabel="Use this PDF"
          types={["document"]}
          loadMedia={loadMedia as never}
          onClose={() => {}}
          onChoose={onChoose}
        />
      </ShellProvider>,
    );
    await card(/^Meeting notice/);
    expect((loadMedia.mock.calls[0] as unknown[])[0]).toMatchObject({ kinds: ["document"] });
    fireEvent.click(screen.getByRole("button", { name: "Upload media" }));
    const request = uploadDialogRequest();
    expect(request?.caller?.scope).toBe("document");
    act(() =>
      (request!.caller as { onUploaded: (assets: unknown[], result: { reused: never[] }) => void }).onUploaded(
        [minutes],
        { reused: [] },
      ),
    );
    expect(screen.getByText("Selected: Board minutes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use this PDF" }));
    expect(onChoose).toHaveBeenCalledWith({ type: "document", asset: minutes });
  });

  it("says the search continues when a cursor page is empty but more pages follow", async () => {
    stubVideoPages([]);
    const loadMedia = vi.fn(async () => ({
      success: true as const,
      paging: "cursor" as const,
      records: [],
      total: null,
      allCount: 3,
      page: 1,
      pageCount: 1,
      nextCursor: "page-2",
      categoryCounts: {},
      kindCounts: { image: 3, document: 0 },
    }));
    render(imageChooser(loadMedia as never));
    expect(await screen.findByText("Search continues")).toBeTruthy();
    expect(screen.getByText("Choose Next to check more images.")).toBeTruthy();
    expect(screen.queryByText("No images match")).toBeNull();
  });

  it("pages a numbered image list and asks for the next page", async () => {
    stubVideoPages([]);
    const pageOf = (n: number, name: string) => ({
      success: true as const,
      records: [image(`p${n}`, name)],
      total: 2,
      allCount: 2,
      page: n,
      pageCount: 2,
      categoryCounts: {},
      kindCounts: { image: 2, document: 0 },
    });
    const loadMedia = vi.fn(async (query: { page?: number }) =>
      pageOf(query.page ?? 1, query.page === 2 ? "Second page image" : "First page image"),
    );
    render(imageChooser(loadMedia as never));
    await card(/^First page image, image/);
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Image pages" })).getByRole("button", { name: "Next page" }),
    );
    await card(/^Second page image, image/);
    expect(loadMedia.mock.calls.at(-1)?.[0]).toMatchObject({ page: 2 });
  });

  it("pages a cursor image list forward and back", async () => {
    stubVideoPages([]);
    const cursorPage = (name: string, nextCursor: string | null) => ({
      success: true as const,
      paging: "cursor" as const,
      records: [image(name.toLowerCase().replace(/ /g, "-"), name)],
      total: null,
      allCount: 2,
      page: 1,
      pageCount: 1,
      nextCursor,
      categoryCounts: {},
      kindCounts: { image: 2, document: 0 },
    });
    const loadMedia = vi.fn(async (query: { cursor?: string }) =>
      query.cursor === "after-one" ? cursorPage("Later image", null) : cursorPage("Earlier image", "after-one"),
    );
    render(imageChooser(loadMedia as never));
    await card(/^Earlier image, image/);
    const pager = () => within(screen.getByRole("navigation", { name: "Image pages" }));
    fireEvent.click(pager().getByRole("button", { name: "Next page" }));
    await card(/^Later image, image/);
    expect(loadMedia.mock.calls.at(-1)?.[0]).toMatchObject({ cursor: "after-one" });
    fireEvent.click(pager().getByRole("button", { name: "Previous page" }));
    await card(/^Earlier image, image/);
    expect(loadMedia.mock.calls.at(-1)?.[0]).not.toHaveProperty("cursor");
  });

  it("offers no upload to someone who may not upload", async () => {
    stubVideoPages([]);
    render(
      imageChooser(loader([image("one", "First")]), vi.fn(), undefined, {
        id: "viewer",
        grants: [{ role: "viewer" }],
      } as never),
    );
    await card(/^First, image/);
    expect(screen.queryByRole("button", { name: "Upload media" })).toBeNull();
  });
});

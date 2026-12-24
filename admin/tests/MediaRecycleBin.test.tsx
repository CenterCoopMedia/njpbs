import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deletedOnText, RecycleBin, removalText, type RecycleBinVideoSource } from "../src/components/media/RecycleBin";
import { HttpError, type BinnedMediaAsset } from "../src/lib/functions";
import type { BinnedMediaCollection } from "../src/lib/media-collections";
import type { BinnedVideo, BinnedVideoPage } from "../src/lib/source-media";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  restore: vi.fn(),
  purge: vi.fn(),
  listVideos: vi.fn(),
  restoreVideo: vi.fn(),
  videoUsage: vi.fn(),
  listCollections: vi.fn(),
  mutateCollection: vi.fn(),
  token: vi.fn(),
}));
vi.mock("../src/lib/functions", async (original) => ({
  ...(await original<typeof import("../src/lib/functions")>()),
  cmsListBinnedMedia: mocks.list,
  cmsRestoreMedia: mocks.restore,
  cmsPurgeBinnedImage: mocks.purge,
}));
vi.mock("../src/lib/source-media", async (original) => ({
  ...(await original<typeof import("../src/lib/source-media")>()),
  listBinnedVideos: mocks.listVideos,
  restoreBinnedVideo: mocks.restoreVideo,
  listBinnedVideoUsage: mocks.videoUsage,
}));
vi.mock("../src/lib/media-collections", async (original) => ({
  ...(await original<typeof import("../src/lib/media-collections")>()),
  listBinnedCollections: mocks.listCollections,
  mutateMediaCollection: mocks.mutateCollection,
}));

const now = Date.parse("2026-09-25T12:00:00Z");
const day = 86_400_000;
const library: RecycleBinVideoSource = { id: "video-library", label: "Videos" };

function asset(id: string, deletedDaysAgo: number, overrides: Partial<BinnedMediaAsset> = {}): BinnedMediaAsset {
  return {
    id,
    name: id,
    originalName: `${id}.png`,
    category: "news",
    categories: ["news"],
    tags: [],
    description: null,
    altText: null,
    license: null,
    credit: null,
    mimeType: "image/png",
    kind: "image",
    sizeBytes: 20,
    width: 100,
    height: 100,
    url: `https://media.example/${id}.png`,
    thumbnails: [{ url: `https://media.example/${id}-thumb.webp`, width: 96, height: 96 }],
    lifecycle: "tombstoned",
    version: 2,
    etag: `"media.${id}.2"`,
    createdAt: null,
    createdBy: null,
    updatedAt: null,
    updatedBy: null,
    purgeAfter: new Date(now - deletedDaysAgo * day + 30 * day).toISOString(),
    tombstonedAt: new Date(now - deletedDaysAgo * day).toISOString(),
    tombstonedByName: "Pat Editor",
    ...overrides,
  };
}
function video(id: string, deletedDaysAgo: number): BinnedVideo {
  return { id, name: id, version: 3, deletedAt: new Date(now - deletedDaysAgo * day).toISOString(), deletedByName: "Pat Editor" };
}
function collection(id: string, deletedDaysAgo: number, overrides: Partial<BinnedMediaCollection> = {}): BinnedMediaCollection {
  return { id, name: id, scope: "private", version: 5, itemCount: 3,
    deletedAt: new Date(now - deletedDaysAgo * day).toISOString(), deletedByName: "Pat Editor", ...overrides };
}
function page(records: BinnedMediaAsset[], current = 1, pageCount = 1) {
  return { success: true, records, total: records.length, page: current, pageCount };
}
function bins({
  images = [] as BinnedMediaAsset[],
  audio = [] as BinnedMediaAsset[],
  videos = [] as BinnedVideoPage[],
  collections = [] as BinnedMediaCollection[],
  canDeletePermanently = false,
} = {}) {
  mocks.list.mockImplementation(async (_token: string, body: { kind?: string }) =>
    body.kind === "audio" ? page(audio) : { ...page(images), canDeletePermanently },
  );
  mocks.listCollections.mockImplementation(async (_token: string, { scope }: { scope: string }) => ({
    collections: collections.filter((item) => item.scope === scope), nextCursor: null }));
  mocks.listVideos.mockImplementation(
    async (_token: string, _source: string, cursor?: string) =>
      videos[cursor ? Number(cursor) : 0] ?? { records: [], nextCursor: null },
  );
}
function open(
  search = "",
  { canManageImages = true, videoSources = [library] as RecycleBinVideoSource[] | null } = {},
) {
  return render(
    <MemoryRouter initialEntries={[`/media/recycle-bin${search}`]}>
      <RecycleBin
        getIdToken={mocks.token}
        categories={[{ id: "news", label: "News" }]}
        canManageImages={canManageImages}
        videoSources={videoSources}
      />
    </MemoryRouter>,
  );
}
async function rowNames() {
  const table = await screen.findByRole("table");
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.getAttribute("aria-label"));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(now);
  mocks.token.mockResolvedValue("token");
  mocks.restore.mockResolvedValue({ success: true });
  mocks.restoreVideo.mockResolvedValue({});
  mocks.videoUsage.mockResolvedValue({ items: [], nextCursor: null, incomplete: false });
  bins();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("removal text", () => {
  it("counts image days and keeps videos and audio until restored", () => {
    const image = { key: "image:a", kind: "image" as const, name: "a", deletedAt: "", asset: asset("a", 28) };
    expect(removalText(image, now)).toBe("2 days");
    expect(removalText({ ...image, asset: asset("a", 29) }, now)).toBe("1 day");
    expect(removalText({ ...image, asset: asset("a", 31) }, now)).toBe("Due for removal");
    expect(removalText({ ...image, asset: asset("a", 1, { purgeAfter: null }) }, now)).toBe("Kept until restored");
    expect(removalText({ ...image, asset: asset("a", 1, { purgeAfter: "soon" }) }, now)).toBe("Date unavailable");
    expect(removalText({ ...image, asset: asset("a", 1, { lifecycle: "purging" }) }, now)).toBe("Being removed");
    expect(removalText({ ...image, kind: "audio" }, now)).toBe("Kept until restored");
    expect(
      removalText({ key: "v", kind: "video", name: "v", deletedAt: "", asset: video("v", 1), source: library }, now),
    ).toBe("Kept until restored");
  });
});

describe("deleted date", () => {
  it("uses newsroom month style", () => {
    expect(deletedOnText("2026-09-14T19:02:00")).toBe("Sept. 14, 7:02 PM");
    expect(deletedOnText("2026-03-02T09:05:00")).toBe("March 2, 9:05 AM");
    expect(deletedOnText("")).toBe("Unknown");
  });
});

describe("recycle bin", () => {
  it("merges images, videos and audio newest first with who deleted each and when", async () => {
    bins({
      images: [asset("old-image", 9), asset("new-image", 1, { tombstonedByName: null })],
      audio: [asset("voice", 3, { kind: "audio" })],
      videos: [{ records: [video("clip", 2), { ...video("old-clip", 12), deletedByName: null }], nextCursor: null }],
    });
    open();
    expect(await rowNames()).toEqual(["new-image", "clip", "voice", "old-image", "old-clip"]);
    const newest = screen.getByRole("row", { name: "new-image" });
    expect(within(newest).getByText("A staff member")).toBeInTheDocument();
    expect(within(newest).getByText("29 days")).toBeInTheDocument();
    expect(within(newest).getByText("Image · News")).toBeInTheDocument();
    expect(within(screen.getByRole("row", { name: "clip" })).getByText("Kept until restored")).toBeInTheDocument();
    expect(within(screen.getByRole("row", { name: "clip" })).getByText("Pat Editor")).toBeInTheDocument();
    expect(within(screen.getByRole("row", { name: "old-clip" })).getByText("Not recorded")).toBeInTheDocument();
    expect(screen.getByText("5 items · newest first")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledWith("token", { kind: "image", page: 1, pageSize: 100 }, expect.any(AbortSignal));
    expect(mocks.listVideos).toHaveBeenCalledWith("token", "video-library", undefined, expect.any(AbortSignal));
  });

  it("filters by type and by the search in the address", async () => {
    bins({
      images: [asset("harbor-photo", 1)],
      audio: [asset("harbor-voice", 2, { kind: "audio" })],
      videos: [{ records: [video("storm", 3)], nextCursor: null }],
    });
    open("?q=harbor");
    expect(await rowNames()).toEqual(["harbor-photo", "harbor-voice"]);
    fireEvent.click(screen.getByRole("radio", { name: "Audio" }));
    expect(await rowNames()).toEqual(["harbor-voice"]);
    fireEvent.click(screen.getByRole("radio", { name: "Videos" }));
    expect(await screen.findByText("Nothing in the recycle bin matches this search")).toBeInTheDocument();
  });

  it("shows only the types the user may restore", async () => {
    bins({ videos: [{ records: [video("clip", 1)], nextCursor: null }], collections: [collection("package", 2)] });
    const view = open("", { canManageImages: false });
    expect(await rowNames()).toEqual(["clip", "package"]);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(within(screen.getByRole("radiogroup", { name: "Show" })).getAllByRole("radio").map((radio) =>
      radio.getAttribute("aria-label") ?? radio.closest("label")?.textContent ?? radio.textContent,
    )).toEqual(["All", "Videos", "Collections"]);
    view.unmount();
    // Someone who can restore only their own collections has one type, so there is nothing to choose.
    open("", { canManageImages: false, videoSources: [] });
    expect(await rowNames()).toEqual(["package"]);
    expect(screen.queryByRole("radiogroup", { name: "Show" })).toBeNull();
  });

  it("lists deleted collections with their item count and restores one with its version", async () => {
    bins({
      images: [asset("photo", 1)],
      collections: [collection("package", 2), collection("shared", 3, { scope: "all_staff", itemCount: 0 })],
    });
    mocks.mutateCollection.mockResolvedValue({ success: true, collection: { lifecycle: "archived" } });
    open();
    expect(await rowNames()).toEqual(["photo", "package", "shared"]);
    const row = screen.getByRole("row", { name: "package" });
    expect(within(row).getByText("Collection · Private")).toBeInTheDocument();
    expect(within(row).getByText("3 items in the library")).toBeInTheDocument();
    expect(within(row).getByText("Kept until restored")).toBeInTheDocument();
    expect(within(screen.getByRole("row", { name: "shared" })).getByText("No items")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Collections" }));
    expect(await rowNames()).toEqual(["package", "shared"]);
    fireEvent.click(screen.getByRole("button", { name: "Restore package" }));
    expect(await screen.findByText("Restored “package” to archived collections.")).toBeInTheDocument();
    expect(mocks.mutateCollection).toHaveBeenCalledExactlyOnceWith("token", {
      action: "restore", requestId: expect.any(String), collectionId: "package", baseVersion: 5 });
    expect(await rowNames()).toEqual(["shared"]);
  });

  it("keeps a collection whose parent must come back first", async () => {
    bins({ collections: [collection("inner", 1)] });
    mocks.mutateCollection.mockRejectedValue(new HttpError(409, "Restore the parent collection first", {
      code: "media_collection_parent_archived" }));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Restore inner" }));
    expect(await screen.findByText("Restore the parent collection first")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: "inner" })).toBeInTheDocument();
  });

  it("waits for video sources before the first read", async () => {
    const view = open("", { videoSources: null });
    expect(screen.getByLabelText("Loading the recycle bin")).toBeInTheDocument();
    expect(mocks.list).not.toHaveBeenCalled();
    view.rerender(
      <MemoryRouter initialEntries={["/media/recycle-bin"]}>
        <RecycleBin getIdToken={mocks.token} categories={[]} canManageImages videoSources={[]} />
      </MemoryRouter>,
    );
    expect(await screen.findByText("The recycle bin is empty")).toBeInTheDocument();
  });

  it("keeps the merged order across video pages until Show more", async () => {
    bins({
      images: [asset("old-image", 10)],
      videos: [
        { records: [video("clip-1", 1), video("clip-2", 2)], nextCursor: "1" },
        { records: [video("clip-3", 20)], nextCursor: null },
      ],
    });
    open();
    expect(await rowNames()).toEqual(["clip-1", "clip-2"]);
    expect(screen.getByText("2 items so far · newest first")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(async () => expect(await rowNames()).toEqual(["clip-1", "clip-2", "old-image", "clip-3"]));
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("restores an image once on a double click and removes its row", async () => {
    bins({ images: [asset("photo", 1)] });
    let finish!: (value: unknown) => void;
    mocks.restore.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    open();
    const button = await screen.findByRole("button", { name: "Restore photo" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("button", { name: "Restoring photo" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Restoring photo" }));
    await act(async () => finish({ success: true }));
    expect(mocks.restore).toHaveBeenCalledTimes(1);
    expect(mocks.restore).toHaveBeenCalledWith(
      "token",
      expect.objectContaining({ id: "photo", etag: '"media.photo.2"' }),
    );
    expect(await screen.findByText("Restored “photo” to Images.")).toBeInTheDocument();
    expect(screen.queryByRole("row", { name: "photo" })).toBeNull();
  });

  it("restores two items at once, each with its own version check", async () => {
    bins({ images: [asset("photo", 1)], videos: [{ records: [video("clip", 2)], nextCursor: null }] });
    const pending: ((value: unknown) => void)[] = [];
    mocks.restore.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    mocks.restoreVideo.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Restore photo" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore clip" }));
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(mocks.restoreVideo).toHaveBeenCalledWith(
      "token",
      "video-library",
      expect.objectContaining({ id: "clip", version: 3 }),
    );
    await act(async () => pending.forEach((resolve) => resolve({})));
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    expect(screen.getByText("The recycle bin is empty")).toBeInTheDocument();
  });

  it("reports an item someone else restored first", async () => {
    bins({ images: [asset("photo", 1)] });
    open();
    const restore = await screen.findByRole("button", { name: "Restore photo" });
    bins();
    mocks.restore.mockRejectedValue(new HttpError(412, "This media asset changed since you opened it."));
    fireEvent.click(restore);
    expect(
      await screen.findByText("“photo” is no longer in the recycle bin. Someone else may have restored it."),
    ).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledTimes(4);
  });

  it("keeps a row and shows the refusal when a version conflict leaves it in the bin", async () => {
    bins({ videos: [{ records: [video("clip", 1)], nextCursor: null }] });
    mocks.restoreVideo.mockRejectedValue(new HttpError(409, "This video changed. Reload and try again."));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Restore clip" }));
    expect(await screen.findByText("This video changed. Reload and try again.")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: "clip" })).toBeInTheDocument();
    expect(mocks.listVideos).toHaveBeenCalledTimes(2);
  });

  it("shows a permission refusal without reloading", async () => {
    bins({ images: [asset("photo", 1)] });
    mocks.restore.mockRejectedValue(new HttpError(403, "Your role cannot restore media."));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Restore photo" }));
    expect(await screen.findByText("Your role cannot restore media.")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("focuses the item an upload conflict points at, or says it is gone", async () => {
    bins({ images: [asset("photo", 1), asset("binned-image", 2)] });
    open("?show=images&asset=binned-image");
    const row = await screen.findByRole("row", { name: "binned-image" });
    await waitFor(() => expect(row).toHaveFocus());
  });

  it("says when the pointed item is no longer in the bin", async () => {
    bins({ images: [asset("photo", 1)] });
    open("?asset=missing");
    expect(await screen.findByText("The matching item is no longer in the recycle bin.")).toBeInTheDocument();
  });

  it("confirms a permanent image deletion before calling the server", async () => {
    bins({ images: [asset("photo", 1), asset("neighbor", 2)], canDeletePermanently: true });
    mocks.purge.mockResolvedValue({ success: true, outcome: "scheduled" });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Delete photo permanently" }));
    const confirm = screen.getByRole("group", { name: "Confirm permanent deletion of photo" });
    await waitFor(() => expect(confirm).toHaveFocus());
    fireEvent.click(within(confirm).getByRole("button", { name: "Keep image" }));
    expect(mocks.purge).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete photo permanently" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm permanent deletion" }));
    expect(await screen.findByText(/will be deleted permanently once nothing on the site uses it/)).toBeInTheDocument();
    expect(mocks.purge).toHaveBeenCalledExactlyOnceWith(
      "token",
      expect.objectContaining({ id: "photo", etag: '"media.photo.2"' }),
    );
  });

  it("cancels a confirmation whose row a filter hides, so Restore still works", async () => {
    bins({
      images: [asset("photo", 1)],
      videos: [{ records: [video("clip", 2)], nextCursor: null }],
      canDeletePermanently: true,
    });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Delete photo permanently" }));
    fireEvent.click(screen.getByRole("radio", { name: "Videos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore clip" }));
    await waitFor(() => expect(mocks.restoreVideo).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(screen.queryByRole("group", { name: "Confirm permanent deletion of photo" })).toBeNull();
  });

  it("moves focus to the bin heading when the restored row leaves", async () => {
    bins({ images: [asset("photo", 1), asset("other", 2)] });
    open();
    const button = await screen.findByRole("button", { name: "Restore photo" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Recycle bin" })).toHaveFocus());
  });

  it("moves focus to the bin heading when a permanent deletion finishes", async () => {
    bins({ images: [asset("photo", 1), asset("other", 2)], canDeletePermanently: true });
    mocks.purge.mockResolvedValue({ success: true, outcome: "purged" });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Delete photo permanently" }));
    const confirm = screen.getByRole("button", { name: "Confirm permanent deletion" });
    confirm.focus();
    fireEvent.click(confirm);
    expect(await screen.findByText("Permanently deleted “photo”.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Recycle bin" })).toHaveFocus());
  });

  it("reloads audio after a restore when a later audio page is unread", async () => {
    let audio = [asset("voice-1", 1, { kind: "audio" }), asset("voice-2", 2, { kind: "audio" })];
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string; page?: number }) =>
      body.kind === "audio" ? page(audio.slice(0, 1), body.page ?? 1, 2) : page([]),
    );
    open("?show=audio");
    const restore = await screen.findByRole("button", { name: "Restore voice-1" });
    const audioReads = () => mocks.list.mock.calls.filter(([, body]) => body.kind === "audio").length;
    expect(audioReads()).toBe(1);
    audio = audio.slice(1);
    fireEvent.click(restore);
    await waitFor(() => expect(audioReads()).toBe(2));
    expect(mocks.list.mock.calls.at(-1)?.[1]).toMatchObject({ kind: "audio", page: 1 });
    expect(await screen.findByRole("button", { name: "Restore voice-2" })).toBeInTheDocument();
    expect(mocks.list.mock.calls.filter(([, body]) => body.kind !== "audio")).toHaveLength(1);
  });

  it("reads the next deleted images with Show more, without a limit on their number", async () => {
    const images = Array.from({ length: 6 }, (_, index) => asset(`photo-${index}`, index + 1));
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string; page: number }) =>
      body.kind === "audio" ? page([]) : page(images.slice((body.page - 1) * 3, body.page * 3), body.page, 2));
    open("?show=images");
    expect(await rowNames()).toEqual(["photo-0", "photo-1", "photo-2"]);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(async () => expect(await rowNames()).toHaveLength(6));
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it.each(["?show=audio&q=voice-5", "?asset=voice-5"])("looks in every page for %s", async (search) => {
    const audio = Array.from({ length: 6 }, (_, index) => asset(`voice-${index}`, index + 1, { kind: "audio" }));
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string; page: number }) =>
      body.kind === "audio" ? page(audio.slice((body.page - 1) * 2, body.page * 2), body.page, 3) : page([]));
    open(search);
    expect(await screen.findByRole("button", { name: "Restore voice-5" })).toBeInTheDocument();
    expect(mocks.list.mock.calls.filter(([, body]) => body.kind === "audio").map(([, body]) => body.page)).toEqual([1, 2, 3]);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("does not say that nothing matches while a page is missing, and goes on with Show more", async () => {
    let fail = true;
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string; page: number }) => {
      if (body.kind !== "audio") return page([]);
      if (body.page === 2 && fail) throw new Error("The connection failed.");
      return page([asset(body.page === 1 ? "voice" : "weather", body.page, { kind: "audio" })], body.page, 2);
    });
    open("?q=weather");
    expect(await screen.findByText("The connection failed.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing in the recycle bin matches this search")).toBeNull();
    // One try only: a server that fails is not asked again and again.
    expect(mocks.list.mock.calls.filter(([, body]) => body.page === 2)).toHaveLength(1);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByRole("button", { name: "Restore weather" })).toBeInTheDocument();
  });

  it("offers no permanent deletion for an image without a removal date", async () => {
    bins({ images: [asset("dated", 1), asset("undated", 2, { purgeAfter: null })], canDeletePermanently: true });
    open();
    expect(await screen.findByRole("button", { name: "Delete dated permanently" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore undated" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Delete undated permanently" })).toBeNull();
  });

  it("keeps a restored row out when a reload read it before the restore finished", async () => {
    bins({ images: [asset("photo", 1), asset("other", 2)] });
    open();
    const restoreOther = await screen.findByRole("button", { name: "Restore other" });
    // The first reload read answers with the bin as it was before the photo's restore committed.
    let release = () => {};
    let held = false;
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string }) => {
      if (body.kind === "audio") return page([]);
      if (held) return page([asset("other", 2)]);
      held = true;
      return new Promise((resolve) => {
        release = () => resolve(page([asset("photo", 1), asset("other", 2)]));
      });
    });
    mocks.restore
      .mockRejectedValueOnce(new HttpError(412, "This media asset changed since you opened it."))
      .mockResolvedValueOnce(undefined);
    fireEvent.click(restoreOther);
    await waitFor(() => expect(mocks.list.mock.calls.filter(([, body]) => body.kind !== "audio")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Restore photo" }));
    expect(await screen.findByText("Restored “photo” to Images.")).toBeInTheDocument();
    act(() => release());
    expect(await screen.findByText("This media asset changed since you opened it.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore photo" })).toBeNull();
    expect(screen.getByRole("button", { name: "Restore other" })).toBeInTheDocument();
  });

  it("reads image pages again from page 1 when an image restore lands during the read", async () => {
    // Two items per page. Restoring the photo moves "tail" from page 2 to page 1 on the server.
    let server = [asset("photo", 1), asset("other", 2), asset("tail", 3)];
    const serverPage = (number: number) =>
      page(server.slice((number - 1) * 2, number * 2), number, Math.ceil(server.length / 2));
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string; page?: number }) =>
      body.kind === "audio" ? page([]) : serverPage(body.page ?? 1));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    await screen.findByRole("button", { name: "Restore tail" });
    const restoreOther = screen.getByRole("button", { name: "Restore other" });
    mocks.list.mockClear();
    let release = () => {};
    let held = false;
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string; page?: number }) => {
      if (body.kind === "audio") return page([]);
      const number = body.page ?? 1;
      if (number !== 2 || held) return serverPage(number);
      held = true;
      return new Promise((resolve) => {
        release = () => resolve(serverPage(2));
      });
    });
    mocks.restore
      .mockRejectedValueOnce(new HttpError(412, "This media asset changed since you opened it."))
      .mockImplementationOnce(async () => {
        server = server.filter((item) => item.id !== "photo");
      });
    fireEvent.click(restoreOther);
    await waitFor(() => expect(mocks.list.mock.calls.some(([, body]) => body.page === 2)).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Restore photo" }));
    expect(await screen.findByText("Restored “photo” to Images.")).toBeInTheDocument();
    act(() => release());
    expect(await screen.findByRole("button", { name: "Restore tail" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore photo" })).toBeNull();
  });

  it("shows Delete permanently only to a user with the delegation", async () => {
    bins({ images: [asset("photo", 1)] });
    open();
    expect(await screen.findByRole("button", { name: "Restore photo" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete photo permanently" })).toBeNull();
  });

  it("keeps a refusal when the item's type fails to load on the recheck", async () => {
    bins({ images: [asset("photo", 1)] });
    open();
    const restore = await screen.findByRole("button", { name: "Restore photo" });
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string }) => {
      if (body.kind === "audio") return page([]);
      throw new HttpError(503, "Images are unavailable.");
    });
    mocks.restore.mockRejectedValue(new HttpError(412, "This media asset changed since you opened it."));
    fireEvent.click(restore);
    expect(await screen.findByText("This media asset changed since you opened it.")).toBeInTheDocument();
    expect(screen.queryByText(/no longer in the recycle bin/)).toBeNull();
  });

  it("shows the types that loaded when another endpoint fails", async () => {
    bins({ images: [asset("photo", 1)] });
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string }) => {
      if (body.kind === "audio") throw new HttpError(503, "Audio is unavailable.");
      return page([asset("photo", 1)]);
    });
    open("?show=images");
    expect(await rowNames()).toEqual(["photo"]);
    expect(screen.getByText("Part of the recycle bin could not be loaded")).toBeInTheDocument();
    expect(screen.getByText(/Audio did not load/)).toBeInTheDocument();
  });

  it("never calls a type that failed to load empty or the pointed item gone", async () => {
    bins({ audio: [asset("voice", 1)] });
    mocks.list.mockImplementation(async (_token: string, body: { kind?: string }) => {
      if (body.kind === "audio") return page([asset("voice", 1)]);
      throw new HttpError(503, "Images are unavailable.");
    });
    open("?show=images&asset=photo");
    expect(await screen.findByText(/Images did not load/)).toBeInTheDocument();
    expect(
      screen.getByText("The matching item could not be checked because part of the recycle bin did not load."),
    ).toBeInTheDocument();
    expect(screen.queryByText("The recycle bin is empty")).toBeNull();
    expect(screen.queryByText(/no longer in the recycle bin/)).toBeNull();
    expect(screen.queryByText(/The other items are shown/)).toBeNull();
  });

  it("keeps a refusal for an item on a later video page after the reload", async () => {
    bins({
      videos: [
        { records: [video("clip-1", 1)], nextCursor: "1" },
        { records: [video("clip-2", 5)], nextCursor: null },
      ],
    });
    mocks.restoreVideo.mockRejectedValue(new HttpError(409, "The retained original is unavailable."));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore clip-2" }));
    expect(await screen.findByText("The retained original is unavailable.")).toBeInTheDocument();
    expect(screen.queryByText(/Someone else may have restored it/)).toBeNull();
  });

  it("keeps a restored row removed when Show more finishes later", async () => {
    let finishPage!: (value: BinnedVideoPage) => void;
    bins({ images: [asset("photo", 1)], videos: [{ records: [video("clip-1", 0)], nextCursor: "1" }] });
    const first = mocks.listVideos.getMockImplementation()!;
    mocks.listVideos.mockImplementation(async (token: string, source: string, cursor?: string, signal?: AbortSignal) =>
      cursor ? new Promise((resolve) => (finishPage = resolve)) : first(token, source, cursor, signal),
    );
    open();
    await screen.findByRole("button", { name: "Restore clip-1" });
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(finishPage).toBeTypeOf("function"));
    fireEvent.click(screen.getByRole("button", { name: "Restore clip-1" }));
    await waitFor(() => expect(screen.queryByRole("row", { name: "clip-1" })).toBeNull());
    await act(async () => finishPage({ records: [video("clip-2", 9)], nextCursor: null }));
    expect(await rowNames()).toEqual(["photo", "clip-2"]);
  });

  it("hides restore for an image being removed", async () => {
    bins({ images: [asset("photo", 1, { lifecycle: "purging" })] });
    open();
    const row = await screen.findByRole("row", { name: "photo" });
    expect(within(row).getByText("Being removed")).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /Restore/ })).toBeNull();
  });

  it("offers a retry when the bin cannot load", async () => {
    mocks.list.mockRejectedValueOnce(new Error("Network down")).mockRejectedValueOnce(new Error("Network down"));
    mocks.listVideos.mockRejectedValueOnce(new Error("Network down"));
    mocks.listCollections.mockRejectedValueOnce(new Error("Network down")).mockRejectedValueOnce(new Error("Network down"));
    open();
    expect(await screen.findByText("Network down")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("The recycle bin is empty")).toBeInTheDocument();
  });
});

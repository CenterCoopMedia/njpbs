import { beforeEach, describe, expect, it, vi } from "vitest";
import { cmsListMediaUsage } from "../src/lib/functions";
import type { MediaUsagePage } from "../src/lib/functions-media-types";
import { readMediaUsage, readVideoUsage, VIDEO_USAGE_PAGES } from "../src/lib/media-delete";
import { listBinnedVideoUsage } from "../src/lib/source-media";

vi.mock("../src/lib/source-media", () => ({ listBinnedVideoUsage: vi.fn() }));
vi.mock("../src/lib/functions", async (original) => ({
  ...(await original<typeof import("../src/lib/functions")>()),
  cmsListMediaUsage: vi.fn(),
}));

describe("readMediaUsage", () => {
  it("keeps the earlier file of a draft whose published copy is listed first", async () => {
    const item = (documentId: string) => ({
      collection: "cmsPosts" as const,
      documentId,
      recordType: "post",
      title: documentId,
    });
    const page = (items: MediaUsagePage["items"]) => ({ items, page: 1, pageCount: 1 });
    vi.mocked(cmsListMediaUsage).mockImplementation(async (_token, _asset, state) =>
      state === "published"
        ? page([{ ...item("both"), fileVersion: "unrecorded" }])
        : page([
            { ...item("both"), fileVersion: "earlier", savedFileName: "first.jpg" },
            { ...item("draft"), fileVersion: "current" },
          ]),
    );
    expect(await readMediaUsage("token", "photo", new AbortController().signal)).toEqual({
      posts: [
        { title: "both", published: true, earlierFile: "first.jpg", path: "/content/post/both/edit" },
        { title: "draft", published: false, path: "/content/post/draft/edit" },
      ],
      more: false,
    });
  });

  it("opens a post or page that is in the recycle bin, so staff can restore it", async () => {
    vi.mocked(cmsListMediaUsage).mockImplementation(async (_token, _asset, state) => ({
      items:
        state === "published"
          ? []
          : [
              { collection: "cmsPosts", documentId: "old", recordType: "post", title: "Old story", inRecycleBin: true },
              { collection: "cmsPosts", documentId: "fair", recordType: "event", title: "Fair", inRecycleBin: true },
            ],
      page: 1,
      pageCount: 1,
    }));
    expect((await readMediaUsage("token", "photo", new AbortController().signal)).posts).toEqual([
      { title: "Old story", published: false, inRecycleBin: true, path: "/content/post/old/edit" },
      { title: "Fair", published: false, inRecycleBin: true, path: "/content/event/fair/edit" },
    ]);
  });
});

describe("readMediaUsage completeness", () => {
  const item = (documentId: string) => ({ collection: "cmsPosts" as const, documentId, recordType: "post", title: documentId });

  it("asks once for each list, so a change between pages cannot drop a use", async () => {
    vi.mocked(cmsListMediaUsage).mockClear();
    vi.mocked(cmsListMediaUsage).mockImplementation(async (_token, _asset, state) => ({
      items: state === "published" ? [] : Array.from({ length: 60 }, (_, index) => item(`draft-${index}`)),
      page: 1,
      pageCount: 1,
    }));
    const usage = await readMediaUsage("token", "photo", new AbortController().signal);
    expect(usage.posts).toHaveLength(60);
    expect(usage.more).toBe(false);
    expect(cmsListMediaUsage).toHaveBeenCalledTimes(2);
  });

  it.each([
    [2, 1, { count: 3, published: true }],
    [0, 1, { count: 1, published: false }],
  ])("adds up %i published and %i other items that the person may not open", async (published, working, hidden) => {
    vi.mocked(cmsListMediaUsage).mockImplementation(async (_token, _asset, state) => ({
      items: [],
      page: 1,
      pageCount: 0,
      hidden: state === "published" ? published : working,
    }));
    expect(await readMediaUsage("token", "photo", new AbortController().signal)).toEqual({ posts: [], more: false, hidden });
  });
});

const use = (documentId: string, published = false) => ({
  collection: "cmsPosts" as const,
  documentId,
  recordType: "event",
  title: documentId,
  working: !published,
  published,
});

describe("readVideoUsage", () => {
  beforeEach(() => vi.resetAllMocks());

  it("stops after its page limit and reports more", async () => {
    let page = 0;
    vi.mocked(listBinnedVideoUsage).mockImplementation(async () => {
      page += 1;
      return { items: page === 1 ? [use("first")] : [], nextCursor: `cmsPosts:${page * 200}`, incomplete: false };
    });
    const summary = await readVideoUsage("token", "video-library", "video-1", new AbortController().signal);
    expect(listBinnedVideoUsage).toHaveBeenCalledTimes(VIDEO_USAGE_PAGES);
    expect(summary).toEqual({ posts: [{ title: "first", published: false, path: "/content/event/first/edit" }], more: true });
  });

  it("reports more when the server could not scan every record", async () => {
    vi.mocked(listBinnedVideoUsage)
      .mockResolvedValueOnce({ items: [], nextCursor: "cmsPages:0", incomplete: true })
      .mockResolvedValueOnce({ items: [use("page", true)], nextCursor: null, incomplete: false });
    expect(await readVideoUsage("token", "video-library", "video-1", new AbortController().signal)).toEqual({
      posts: [{ title: "page", published: true, path: "/content/event/page/edit" }],
      more: true,
    });
  });

  it("marks a post whose readers still get an earlier web copy", async () => {
    vi.mocked(listBinnedVideoUsage).mockResolvedValueOnce({
      items: [{ ...use("old", true), webCopy: "earlier" }, { ...use("new", true), webCopy: "current" }],
      nextCursor: null,
      incomplete: false,
    });
    expect((await readVideoUsage("token", "video-library", "video-1", new AbortController().signal)).posts).toEqual([
      { title: "old", published: true, earlierWebCopy: true, path: "/content/event/old/edit" },
      { title: "new", published: true, path: "/content/event/new/edit" },
    ]);
  });

  it("names an untitled post and keeps one row per document, published when any copy is", async () => {
    vi.mocked(listBinnedVideoUsage)
      .mockResolvedValueOnce({ items: [{ ...use("same"), title: "" }], nextCursor: "cmsPosts:200", incomplete: false })
      .mockResolvedValueOnce({ items: [{ ...use("same", true), title: "" }], nextCursor: null, incomplete: false });
    expect(await readVideoUsage("token", "video-library", "video-1", new AbortController().signal)).toEqual({
      posts: [{ title: "Untitled", published: true, path: "/content/event/same/edit" }],
      more: false,
    });
  });
});

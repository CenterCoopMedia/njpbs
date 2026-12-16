import { beforeEach, describe, expect, it, vi } from "vitest";
import { readVideoUsage, VIDEO_USAGE_PAGES } from "../src/lib/media-delete";
import { listBinnedVideoUsage } from "../src/lib/source-media";

vi.mock("../src/lib/source-media", () => ({ listBinnedVideoUsage: vi.fn() }));

const use = (documentId: string, published = false) => ({
  collection: "cmsPosts" as const,
  documentId,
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
    expect(summary).toEqual({ posts: [{ title: "first", published: false }], more: true });
  });

  it("reports more when the server could not scan every record", async () => {
    vi.mocked(listBinnedVideoUsage)
      .mockResolvedValueOnce({ items: [], nextCursor: "cmsPages:0", incomplete: true })
      .mockResolvedValueOnce({ items: [use("page", true)], nextCursor: null, incomplete: false });
    expect(await readVideoUsage("token", "video-library", "video-1", new AbortController().signal)).toEqual({
      posts: [{ title: "page", published: true }],
      more: true,
    });
  });

  it("names an untitled post and keeps one row per document, published when any copy is", async () => {
    vi.mocked(listBinnedVideoUsage)
      .mockResolvedValueOnce({ items: [{ ...use("same"), title: "" }], nextCursor: "cmsPosts:200", incomplete: false })
      .mockResolvedValueOnce({ items: [{ ...use("same", true), title: "" }], nextCursor: null, incomplete: false });
    expect(await readVideoUsage("token", "video-library", "video-1", new AbortController().signal)).toEqual({
      posts: [{ title: "Untitled", published: true }],
      more: false,
    });
  });
});

import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect, type PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlockPreview } from "../src/components/BlockPreview";
import { useResolvedMediaAsset, useResolvedMediaAssets } from "../src/components/useResolvedMediaAsset";
import type { MediaChooserLoader } from "../src/components/media/MediaChooserDialog";
import type { MediaAssetSummary, ListMediaResponse } from "../src/lib/functions";
import type { AdminBlock } from "../src/lib/block-factory";
import { invalidateMediaLists, publishFavoritesChange, setMediaCachePrincipal, setMediaCacheUser } from "../src/lib/media-session-cache";

afterEach(() => vi.restoreAllMocks());

const shelfImage: MediaAssetSummary = {
  id: "asset-alpha",
  name: "Alpha image",
  originalName: "alpha.png",
  category: "news",
  categories: ["news"],
  tags: [],
  description: null,
  altText: "Alpha image",
  license: "NJ PBS owned",
  credit: null,
  mimeType: "image/png",
  kind: "image",
  sizeBytes: 128,
  width: 800,
  height: 450,
  url: "https://media.njpbs.org/alpha.png",
  lifecycle: "active",
  version: 1,
  etag: '"media.YXNzZXQtYWxwaGE.1"',
  createdAt: "2026-08-13T12:00:00.000Z",
  createdBy: "editor-1",
  updatedAt: "2026-08-13T12:00:00.000Z",
  updatedBy: "editor-1",
};

function result(records: MediaAssetSummary[]): ListMediaResponse {
  return { success: true, records, total: records.length, allCount: records.length, page: 1, pageCount: 1, categoryCounts: {}, kindCounts: { image: records.length, document: 0 } };
}
function deferred() {
  let resolve!: (value: ListMediaResponse) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ListMediaResponse>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("block preview", () => {
  it("renders formatted draft text through the safe renderer with no navigation or second editor", () => {
    const block: AdminBlock = { id: "text", type: "prose", order: 0, visible: true, data: { content: { type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: "<img src=x onerror=alert(1)>", marks: [{ type: "bold" }, { type: "link", attrs: { href: "javascript:alert(1)" } }] }] },
      { type: "paragraph", content: [{ type: "text", text: "Second paragraph" }] },
    ] } } };
    const view = render(<BlockPreview block={block} />);
    expect(view.container.querySelector("strong")).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(view.container.querySelectorAll(".block-preview-rich p")).toHaveLength(2);
    expect(view.container.querySelector("a, img, iframe, [contenteditable]")).toBeNull();
    expect(view.container.querySelector(".block-preview-content")).toHaveAttribute("inert");
  });

  it("shows every item to assistive technology in a read-only document", () => {
    const entries = ["One", "Two", "Three", "Four", "Five"].map(title => ({ title, outlet: "NJ PBS" }));
    const block: AdminBlock = { id: "coverage", type: "coverage_list", order: 0, visible: true, data: { entries } };
    const view = render(<BlockPreview block={block} />);
    expect(view.container.querySelectorAll("li")).toHaveLength(3);
    expect(view.getByText("Edit to view all items")).toBeInTheDocument();
    expect(view.container.querySelector(".block-preview-content")).toHaveAttribute("inert");

    // The document can turn read-only while the preview stays mounted.
    view.rerender(<BlockPreview block={block} complete />);
    expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual(entries.map(entry => `${entry.title} · NJ PBS`));
    expect(view.container.querySelector("[inert], [aria-hidden]")).toBeNull();
    expect(screen.queryByText("Edit to view all items")).toBeNull();
  });

  it("shows every row and column of a data table in a read-only document", () => {
    const csv = ["A,B,C,D,E", "1,2,3,4,5", "6,7,8,9,10", "11,12,13,14,15"].join("\n");
    const block: AdminBlock = { id: "table", type: "data_table", order: 0, visible: true, data: { title: "Counts", csv } };
    render(<BlockPreview block={block} complete />);
    expect(screen.getAllByRole("columnheader")).toHaveLength(5);
    expect(screen.getAllByRole("row")).toHaveLength(4);
  });

  it("shows a data table that still has an empty header, and asks for data only when it has none", () => {
    const table = (csv: string): AdminBlock => ({ id: "table", type: "data_table", order: 0, visible: true, data: { title: "", csv } });
    const view = render(<BlockPreview block={table(",2027\nNewark,5")} complete />);
    expect(screen.getByText("1 row · 2 columns")).toBeInTheDocument();
    view.rerender(<BlockPreview block={table("")} complete />);
    expect(screen.getByText("Add table data")).toBeInTheDocument();
  });

  it("reads gallery image descriptions beside their captions", async () => {
    const request = deferred();
    const loader = vi.fn<MediaChooserLoader>(() => request.promise);
    const block: AdminBlock = { id: "gallery", type: "image_gallery", order: 0, visible: true, data: { images: [
      { assetId: shelfImage.id, alt: "Anchor at the news desk", caption: "Election night" },
      { assetId: shelfImage.id, alt: "Same text", caption: "Same text" },
    ] } };
    render(<BlockPreview block={block} loadMedia={loader} complete />);
    await act(async () => request.resolve(result([shelfImage])));
    expect(screen.getByRole("img", { name: "Anchor at the news desk" })).toBeInTheDocument();
    expect(screen.getByText("Election night")).toBeInTheDocument();
    // A description that repeats the caption is not read twice.
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("keeps an image description readable when the image cannot load", async () => {
    const request = deferred();
    const loader = vi.fn<MediaChooserLoader>(() => request.promise);
    const block: AdminBlock = { id: "image", type: "image", order: 0, visible: true, data: { assetId: "missing-asset", alt: "Voters in line", caption: "Trenton" } };
    render(<BlockPreview block={block} loadMedia={loader} complete />);
    await act(async () => request.resolve(result([])));
    expect(screen.getByText("Image preview unavailable: Voters in line")).toBeInTheDocument();
  });

  it("keeps a scroll story step's published paragraph breaks", () => {
    const block: AdminBlock = { id: "story", type: "scroll_story", order: 0, visible: true, data: { steps: [
      { text: "Polls opened at six.\n\nLines formed by seven.", assetId: "", alt: "", caption: "" }] } };
    render(<BlockPreview block={block} complete />);
    const step = screen.getByRole("listitem");
    expect([...step.querySelectorAll("p")].map(paragraph => paragraph.textContent)).toEqual(["Polls opened at six.", "Lines formed by seven."]);
  });

  it("renders a scroll story step's data figure in a read-only document", async () => {
    const figure = { datasetId: "turnout", version: { mode: "latestApproved" }, display: "expanded" };
    const block: AdminBlock = { id: "story", type: "scroll_story", order: 0, visible: true, data: { steps: [{ text: "Turnout rose", assetId: "", alt: "", caption: "", figure }] } };
    render(<BlockPreview block={block} complete />);
    expect(await screen.findByRole("region", { name: "Data figure" })).toBeInTheDocument();
  });

  it("shows every scroll story passage in a read-only document", () => {
    const steps = ["First passage", "Second passage"].map(text => ({ text, assetId: "", alt: "", caption: "" }));
    const block: AdminBlock = { id: "story", type: "scroll_story", order: 0, visible: true, data: { steps: [...steps,
      { text: "Third passage", assetId: "", alt: "", caption: "", video: { sourceId: "", assetId: "video-1", title: "Flood walk", caption: "Hoboken", public: true } }] } };
    expect(render(<BlockPreview block={block} />).container).toHaveTextContent("3 story steps");
    cleanup();
    render(<BlockPreview block={block} complete />);
    expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual(["First passage", "Second passage", "Third passageVideo: Flood walk · Hoboken"]);
  });

  it("keeps the image, its loading state and its fallback in one frame that takes the asset's proportions", async () => {
    const request = deferred();
    const loader = vi.fn<MediaChooserLoader>(() => request.promise);
    const block: AdminBlock = { id: "image", type: "image", order: 0, visible: true, data: { assetId: shelfImage.id, caption: "Studio" } };
    const view = render(<BlockPreview block={block} loadMedia={loader} />);
    const frame = view.container.querySelector(".block-preview-image-frame") as HTMLElement;
    expect(frame).toHaveTextContent("Image preview unavailable");
    expect(frame.style.getPropertyValue("--block-preview-image-ratio")).toBe("");
    await act(async () => request.resolve(result([shelfImage])));
    expect(view.container.querySelector(".block-preview-image-frame")).toBe(frame);
    expect(frame.querySelector("img")).toHaveAttribute("src", shelfImage.url);
    expect(frame.style.getPropertyValue("--block-preview-image-ratio")).toBe("800 / 450");
  });

  it("uses the authoritative asset URL and clears it when loader authority changes", async () => {
    const request = deferred();
    const loader = vi.fn<MediaChooserLoader>(() => request.promise);
    const block: AdminBlock = { id: "image", type: "image", order: 0, visible: true, data: { assetId: shelfImage.id, alt: "Alpha", caption: "Studio" } };
    const view = render(<BlockPreview block={block} loadMedia={loader} />);
    expect(view.container.querySelector("img")).toBeNull();
    await act(async () => request.resolve(result([shelfImage])));
    expect(view.container.querySelector("img")).toHaveAttribute("src", shelfImage.url);
    view.rerender(<BlockPreview block={block} />);
    expect(view.container.querySelector("img")).toBeNull();
    expect(screen.getByText("Image preview unavailable")).toBeTruthy();
  });
});

describe("media preview request ownership", () => {
  it("keeps mounted images during writes and refreshes the next acquisition", async () => {
    const request = deferred();
    const loader = vi.fn<MediaChooserLoader>(() => request.promise);
    const first = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    const second = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledWith(expect.objectContaining({
      q: "",
      assetIds: [shelfImage.id],
    }), { signal: expect.any(AbortSignal) });
    first.unmount();
    await act(async () => request.resolve(result([shelfImage])));
    expect(second.result.current).toBe(shelfImage);
    renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(1);
    await act(async () => invalidateMediaLists());
    await act(async () => publishFavoritesChange());
    expect(second.result.current).toBe(shelfImage);
    expect(loader).toHaveBeenCalledTimes(1);
    renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("delivers a pre-write response only to its mounted consumers", async () => {
    const oldRequest = deferred();
    const freshRequest = deferred();
    const loader = vi.fn<MediaChooserLoader>().mockReturnValueOnce(oldRequest.promise).mockReturnValue(freshRequest.promise);
    const mounted = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => {});
    await act(async () => invalidateMediaLists());
    await act(async () => oldRequest.resolve(result([shelfImage])));
    expect(mounted.result.current).toBe(shelfImage);
    const fresh = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
    expect(fresh.result.current).toBeNull();
    const updated = { ...shelfImage, url: "https://media.njpbs.org/updated.png" };
    await act(async () => freshRequest.resolve(result([updated])));
    expect(fresh.result.current).toBe(updated);
    expect(mounted.result.current).toBe(shelfImage);
  });

  it.each(["account", "role"])("clears mounted images on a %s change and rejects old authority", async change => {
    setMediaCachePrincipal("original-account", "editor");
    const oldRequest = deferred();
    const newRequest = deferred();
    const loader = vi.fn<MediaChooserLoader>().mockResolvedValueOnce(result([shelfImage]))
      .mockReturnValueOnce(oldRequest.promise).mockReturnValue(newRequest.promise);
    const mounted = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await waitFor(() => expect(mounted.result.current).toBe(shelfImage));
    const pending = renderHook(() => useResolvedMediaAsset("pending", loader));
    await act(async () => {});
    const oldSignal = loader.mock.calls[1]![1]!.signal!;
    await act(async () => change === "account"
      ? setMediaCacheUser("different-account") : setMediaCachePrincipal("original-account", "viewer"));
    expect(mounted.result.current).toBeNull();
    expect(oldSignal.aborted).toBe(true);
    await act(async () => oldRequest.resolve(result([{ ...shelfImage, id: "pending" }])));
    expect(pending.result.current).toBeNull();
    expect(mounted.result.current).toBeNull();
    await act(async () => newRequest.resolve(result([])));
  });

  it("isolates loader authority and ignores a stale response after an asset change", async () => {
    const oldRequest = deferred();
    const newRequest = deferred();
    const oldLoader = vi.fn<MediaChooserLoader>(() => oldRequest.promise);
    const newLoader = vi.fn<MediaChooserLoader>(() => newRequest.promise);
    const hook = renderHook(({ id, loader }) => useResolvedMediaAsset(id, loader), { initialProps: { id: shelfImage.id, loader: oldLoader } });
    const separate = renderHook(() => useResolvedMediaAsset(shelfImage.id, newLoader));
    await act(async () => {});
    expect(newLoader).toHaveBeenCalledTimes(1);
    hook.rerender({ id: "different", loader: newLoader });
    await act(async () => oldRequest.resolve(result([shelfImage])));
    expect(hook.result.current).toBeNull();
    await act(async () => newRequest.resolve(result([shelfImage])));
    expect(hook.result.current).toBeNull();
    expect(separate.result.current).toBe(shelfImage);
  });

  it("recovers when identity changes between rendering and acquiring the image", async () => {
    setMediaCachePrincipal("layout-account", "editor");
    const loader = vi.fn<MediaChooserLoader>(async () => result([shelfImage]));
    function IdentityChange({ children }: PropsWithChildren) {
      useLayoutEffect(() => setMediaCachePrincipal("layout-account", "viewer"), []);
      return children;
    }
    const mounted = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader), { wrapper: IdentityChange });
    await waitFor(() => expect(mounted.result.current).toBe(shelfImage));
  });

  it("handles a loader that throws before returning its promise", async () => {
    const loader = vi.fn<MediaChooserLoader>(() => { throw new Error("No media authority"); });
    const hook = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => {});
    expect(hook.result.current).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it.each(["rejected", "malformed"])("releases %s requests so another mount can retry", async failure => {
    const request = deferred();
    const loader = vi.fn<MediaChooserLoader>(() => request.promise);
    const first = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => failure === "rejected"
      ? request.reject(new Error("Permission changed"))
      : request.resolve(undefined as unknown as ListMediaResponse));
    expect(first.result.current).toBeNull();
    renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("batches a mounted gallery within server and concurrency limits and advances its queue", async () => {
    const requests = Array.from({ length: 5 }, () => deferred());
    let next = 0;
    const loader = vi.fn<MediaChooserLoader>(() => requests[next++]!.promise);
    const hooks = Array.from({ length: 60 }, (_, index) =>
      renderHook(() => useResolvedMediaAsset(`image-${index}`, loader)));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(4);
    expect(loader.mock.calls.map(([query]) => query.assetIds?.length)).toEqual([12, 12, 12, 12]);
    await act(async () => requests[0]!.resolve(result([])));
    expect(loader).toHaveBeenCalledTimes(5);
    for (const hook of hooks) hook.unmount();
    for (const [, options] of loader.mock.calls.slice(1)) expect(options?.signal?.aborted).toBe(true);
    await act(async () => { for (const request of requests.slice(1)) request.resolve(result([])); });
  });

  it("drops undispatched work when its consumers leave", async () => {
    const request = deferred();
    const loader = vi.fn<MediaChooserLoader>(() => request.promise);
    const hooks = Array.from({ length: 60 }, (_, index) =>
      renderHook(() => useResolvedMediaAsset(`image-${index}`, loader)));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(4);
    for (const hook of hooks) hook.unmount();
    await act(async () => request.resolve(result([])));
    expect(loader).toHaveBeenCalledTimes(4);
    expect(loader.mock.calls.every(([, options]) => options?.signal?.aborted)).toBe(true);
  });

  it("evicts old results from a large document while keeping recent previews reusable", async () => {
    const ids = Array.from({ length: 140 }, (_, index) => `image-${index}`);
    const loader = vi.fn<MediaChooserLoader>(async query => result(
      (query.assetIds ?? []).map(id => ({ ...shelfImage, id })),
    ));
    const all = renderHook(() => useResolvedMediaAssets(ids, loader));
    await waitFor(() => expect(all.result.current.size).toBe(140));
    all.unmount();
    const calls = loader.mock.calls.length;
    const recent = renderHook(() => useResolvedMediaAsset("image-139", loader));
    await waitFor(() => expect(recent.result.current?.id).toBe("image-139"));
    expect(loader).toHaveBeenCalledTimes(calls);
    const old = renderHook(() => useResolvedMediaAsset("image-0", loader));
    await waitFor(() => expect(old.result.current?.id).toBe("image-0"));
    expect(loader).toHaveBeenCalledTimes(calls + 1);
  });

  it("aborts only after the last shared consumer leaves and ignores an uncancellable late result", async () => {
    const request = deferred();
    const loader = vi.fn<MediaChooserLoader>(() => request.promise);
    const first = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    const second = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => {});
    const signal = loader.mock.calls[0]![1]!.signal!;
    first.unmount();
    expect(signal.aborted).toBe(false);
    second.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => request.resolve(result([shelfImage])));
    renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await act(async () => {});
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("expires results and forgets them when the same account's authority changes", async () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const loader = vi.fn<MediaChooserLoader>(async () => result([shelfImage]));
    setMediaCachePrincipal("preview-account", "editor");
    const first = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await waitFor(() => expect(first.result.current).toBe(shelfImage));
    first.unmount();
    now += 60_001;
    const second = renderHook(() => useResolvedMediaAsset(shelfImage.id, loader));
    await waitFor(() => expect(second.result.current).toBe(shelfImage));
    expect(loader).toHaveBeenCalledTimes(2);
    await act(async () => setMediaCachePrincipal("preview-account", "viewer"));
    expect(loader).toHaveBeenCalledTimes(3);
  });
});

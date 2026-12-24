import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cmsUploadMedia, type ListMediaResponse, type MediaListQuery } from "../src/lib/functions";
import { useMediaLibraryList, type MediaLibraryListState } from "../src/lib/use-media-library-list";

const query = { page: 1 } as MediaListQuery;
const result = { success: true, records: [], total: 0, allCount: null } as unknown as ListMediaResponse;

function renderList(reloadHeld: boolean) {
  let finishList: (value: ListMediaResponse) => void = () => {};
  const loadMedia = vi.fn(() => new Promise<ListMediaResponse>((resolve) => { finishList = resolve; }));
  const reloadList = vi.fn();
  const setState = vi.fn<(value: MediaLibraryListState | ((previous: MediaLibraryListState) => MediaLibraryListState)) => void>();
  const view = renderHook((props: { reloadHeld: boolean }) => useMediaLibraryList({
    attempt: 0,
    loadMedia,
    requestKey: "page-1",
    requestQuery: query,
    userId: "editor-1",
    mediaIdentity: "editor",
    locationPage: 1,
    setState,
    setUpdating: () => {},
    setCursorRestartRequired: () => {},
    reloadList,
    leaveEmptyPage: () => false, leaveLostPage: () => false,
    onCountChange: () => {},
    onLoaded: () => {},
    onFailed: () => {},
    onCorrectPage: () => {},
    reloadHeld: props.reloadHeld,
  }), { initialProps: { reloadHeld } });
  return { ...view, loadMedia, reloadList, setState, finishList: (value: ListMediaResponse) => finishList(value) };
}

// The real upload transport clears the media list cache when an upload succeeds.
async function uploadThroughTransport() {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    success: true,
    asset: { id: "asset-new", name: "Studio" },
  }), { status: 200, headers: { "Content-Type": "application/json" } })));
  await cmsUploadMedia("id-token", new File(["image"], "studio.png", { type: "image/png" }), {
    name: "Studio",
    category: "news",
  } as Parameters<typeof cmsUploadMedia>[2]);
}

afterEach(() => vi.unstubAllGlobals());

describe("useMediaLibraryList", () => {
  it("keeps the shown list while held when an upload makes an in-flight request stale", async () => {
    const list = renderList(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(list.loadMedia).toHaveBeenCalledTimes(1);

    await act(async () => { await uploadThroughTransport(); });
    await act(async () => { list.finishList(result); });
    expect(list.reloadList).not.toHaveBeenCalled();
    expect(list.setState).not.toHaveBeenCalledWith(expect.objectContaining({ status: "ready" }));

    list.rerender({ reloadHeld: false });
    expect(list.reloadList).toHaveBeenCalledTimes(1);
  });

  it("reloads at once when nothing holds the list", async () => {
    const list = renderList(false);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { await uploadThroughTransport(); });
    await act(async () => { list.finishList(result); });
    expect(list.reloadList).toHaveBeenCalledTimes(1);
  });
});

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleActionsPanel } from "../src/components/LifecycleActionsPanel";
import { BlockPreview } from "../src/components/BlockPreview";
import { VideoBlockEditor } from "../src/components/VideoBlockEditor";
import { SuccessNoticeProvider } from "../src/components/ui/SuccessNoticeRegion";
import type { AdminBlock } from "../src/lib/block-factory";
import type { SourceMediaAssetSummary } from "../src/lib/source-media";
import { ShellProvider, type ShellData } from "../src/routes/ShellContext";
import { clearVideoReads } from "../src/lib/video-rights";
import { VideoDetailsInspector } from "../src/components/media/VideoDetailsInspector";

function libraryRecord(id: string, changes: Partial<SourceMediaAssetSummary>) {
  return {
    id, sourceId: "video-library", name: `Clip ${id}`, description: null, originalName: "clip.mov",
    mimeType: "video/quicktime", kind: "video", sizeBytes: 10, preview: "browser",
    viewingCopy: { state: "ready" }, license: "Station owned", credit: null, tags: [],
    rightsStatus: "complete", version: 1, createdAt: null, updatedAt: null, ...changes,
  };
}

// Only the network boundary is faked: each cmsListSourceMedia call answers for the asked asset.
function stubLibrary(assets: Record<string, Partial<SourceMediaAssetSummary> | "missing" | "error">) {
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    // The chooser also reads favorites; this library has none.
    if (!String(url).endsWith("/cmsListSourceMedia"))
      return { ok: true, status: 200, statusText: "", headers: { get: () => null },
        json: async () => ({ success: true, states: [] }) } as unknown as Response;
    const { assetId } = JSON.parse(init.body as string) as { assetId?: string };
    if (!assetId) {
      const ids = Object.keys(assets).filter(id => typeof assets[id] === "object");
      const records = ids.map(id => libraryRecord(id, assets[id] as Partial<SourceMediaAssetSummary>));
      return { ok: true, status: 200, statusText: "", headers: { get: () => null },
        json: async () => ({ success: true, records, nextCursor: null, hasMore: false, total: records.length }) } as unknown as Response;
    }
    const entry = assets[assetId];
    if (entry === "error") {
      return { ok: false, status: 500, statusText: "", headers: { get: () => null }, json: async () => ({ error: "Source unavailable" }) } as unknown as Response;
    }
    const records = entry === "missing" ? [] : [libraryRecord(assetId, entry)];
    return { ok: true, status: 200, statusText: "", headers: { get: () => null },
      json: async () => ({ success: true, records, nextCursor: null, hasMore: false, total: records.length }) } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const shell = {
  principal: { id: "publisher", grants: [{ role: "admin" }] },
  user: { uid: "publisher", email: "publisher@example.org", displayName: "Publisher" },
  userDoc: null,
  signOut: () => undefined,
  getIdToken: async () => "id-token",
} as unknown as ShellData;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); clearVideoReads(); });

const readsOf = (fetchMock: ReturnType<typeof stubLibrary>) => fetchMock.mock.calls
  .map(call => JSON.parse((call as unknown as [string, RequestInit])[1].body as string).assetId as string | undefined)
  .filter(Boolean);
const videoBlock = (id: string, assetId: string) => ({ id, type: "video", order: 0, visible: true,
  data: { sourceId: "video-library", assetId, title: "County meeting" } } as unknown as AdminBlock);

describe("optional video rights (#2012)", () => {
  it("shows no rights notice in the editor or the publish step, and staff can publish", async () => {
    const fetchMock = stubLibrary({ "clip-1": { rightsStatus: "pending", license: "" } });
    const onPublish = vi.fn(async () => ({ document: { status: "published" }, buildQueued: true }));
    render(<ShellProvider value={shell}><SuccessNoticeProvider routeKey="post-1">
      <VideoBlockEditor block={videoBlock("video-1", "clip-1")} onChange={() => {}} />
      <BlockPreview block={videoBlock("video-1", "clip-1")} editorFrame="post" />
      <LifecycleActionsPanel baseVersion={7} collection="cmsPosts" documentId="post-1" status="approved"
        canPublish canArchive canRestore canUnpublish publicationSupported onPublish={onPublish} />
    </SuccessNoticeProvider></ShellProvider>);

    await waitFor(() => expect(readsOf(fetchMock)).toEqual(["clip-1"]));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.queryByText(/Rights are not confirmed|no license recorded|Check video rights/)).toBeNull();
    expect(screen.getByRole("button", { name: "Review rights" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(onPublish).toHaveBeenCalled());
  });

  it.each([
    [{ rightsStatus: "pending" }, /Rights are not confirmed for this video yet/],
    [{ license: "" }, /This video has no license recorded yet/],
  ] as const)("reminds staff on the video's own page (%o)", (changes, reminder) => {
    stubLibrary({});
    render(<ShellProvider value={shell}><VideoDetailsInspector asset={libraryRecord("clip-1", changes) as never}
      canDelete={false} canEditMetadata getIdToken={async () => "id-token"} onDirtyChange={() => {}}
      onSavingChange={() => {}} onUpdated={() => {}} onDeleted={() => {}} /></ShellProvider>);
    expect(screen.getByText(reminder)).toBeTruthy();
  });

  it("shows no reminder when the rights and license are recorded", () => {
    stubLibrary({});
    render(<ShellProvider value={shell}><VideoDetailsInspector asset={libraryRecord("clip-1", {}) as never}
      canDelete={false} canEditMetadata getIdToken={async () => "id-token"} onDirtyChange={() => {}}
      onSavingChange={() => {}} onUpdated={() => {}} onDeleted={() => {}} /></ShellProvider>);
    expect(screen.queryByText(/You can add these details at any time/)).toBeNull();
  });

  it("warns that a video left the library, and does not warn after a failed read", async () => {
    const fetchMock = stubLibrary({ "clip-2": "missing", "clip-3": "error" });
    render(<ShellProvider value={shell}>
      <VideoBlockEditor block={videoBlock("video-2", "clip-2")} onChange={() => {}} />
      <VideoBlockEditor block={videoBlock("video-3", "clip-3")} onChange={() => {}} />
    </ShellProvider>);
    expect(await screen.findByText(/no longer in the media library/)).toBeTruthy();
    await waitFor(() => expect(readsOf(fetchMock).sort()).toEqual(["clip-2", "clip-3"]));
    expect(screen.getAllByText(/no longer in the media library/)).toHaveLength(1);
  });

  it("checks the library again when staff pick the same video", async () => {
    const library: Record<string, Partial<SourceMediaAssetSummary>> = { "clip-1": {} };
    const fetchMock = stubLibrary(library);
    render(<ShellProvider value={shell}><VideoBlockEditor block={videoBlock("video-1", "clip-1")} onChange={() => {}} /></ShellProvider>);
    await waitFor(() => expect(readsOf(fetchMock)).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Choose a different video" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Clip clip-1/ }));
    fireEvent.click(screen.getByRole("button", { name: "Use this video" }));
    await waitFor(() => expect(readsOf(fetchMock)).toHaveLength(2));
  });

  it("reads each video once when its blocks open together", async () => {
    const fetchMock = stubLibrary({ "clip-1": {}, "clip-2": {} });
    render(<ShellProvider value={shell}>
      <VideoBlockEditor block={videoBlock("video-1", "clip-1")} onChange={() => {}} />
      <VideoBlockEditor block={videoBlock("video-2", "clip-1")} onChange={() => {}} />
      <VideoBlockEditor block={videoBlock("video-3", "clip-2")} onChange={() => {}} />
    </ShellProvider>);
    await waitFor(() => expect(readsOf(fetchMock).sort()).toEqual(["clip-1", "clip-2"]));
  });
});

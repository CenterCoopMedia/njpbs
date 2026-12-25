import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleActionsPanel } from "../src/components/LifecycleActionsPanel";
import { videoRightsReminder } from "../src/lib/video-rights";
import { SuccessNoticeProvider } from "../src/components/ui/SuccessNoticeRegion";
import { saveContentWithPublicVideos } from "../src/lib/publication-videos";
import type { SourceMediaAssetSummary } from "../src/lib/source-media";

// Only the network boundary is faked. Each response is keyed by the Function endpoint.
type Reply = { status: number; body: unknown };
function stubEndpoints(replies: Record<string, Reply>) {
  const fetchMock = vi.fn(async (url: string) => {
    const endpoint = String(url).split("/").at(-1)!;
    const reply = replies[endpoint];
    if (!reply) throw new Error(`Unexpected request to ${endpoint}`);
    return {
      ok: reply.status < 400,
      status: reply.status,
      statusText: "",
      headers: { get: () => null },
      json: async () => reply.body,
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
function endpointsCalled(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.map(([url]) => String(url).split("/").at(-1));
}
function bodyOf(fetchMock: ReturnType<typeof vi.fn>, endpoint: string) {
  const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith(`/${endpoint}`))!;
  return JSON.parse((call[1] as RequestInit).body as string);
}

const media = {
  url: "https://media.njpbs.org/cms-media/video/clip-1/" + "a".repeat(64) + ".mp4",
  posterUrl: "https://media.njpbs.org/cms-media/video/clip-1/" + "b".repeat(64) + ".jpg",
  width: 1920, height: 1080, mimeType: "video/mp4",
};
const saved = { status: 200, body: { success: true, collection: "cmsPosts", id: "post-1", created: false,
  mintedIds: {}, document: { id: "post-1", version: 8 } } };
const blocks = [
  { id: "v1", type: "video", order: 0, visible: true, data: { sourceId: "video-library", assetId: "clip-1", title: "Clip" } },
  { id: "v2", type: "video", order: 1, visible: true, data: { sourceId: "video-library", assetId: "clip-1", title: "Again" } },
  { id: "v3", type: "video", order: 2, visible: false, data: { sourceId: "video-library", assetId: "hidden-clip", title: "Hidden" } },
];
const scrollVideo = { id: "scroll", type: "scroll_story", order: 0, visible: true, data: {
  steps: [{ text: "Watch the clip.", assetId: "", alt: "", caption: "", video: blocks[0].data }],
} };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("publishing content that holds a video block (#2751)", () => {
  it("copies each visible video once, before the publish save", async () => {
    const fetchMock = stubEndpoints({
      cmsPublishSourceVideo: { status: 200, body: { success: true, media } },
      cmsSaveContent: saved,
    });
    const progress: string[] = [];
    await saveContentWithPublicVideos("id-token", {
      collection: "cmsPosts", id: "post-1", baseVersion: 7, publish: true, document: {},
    }, { blocks, onProgress: message => progress.push(message) });

    expect(endpointsCalled(fetchMock)).toEqual(["cmsPublishSourceVideo", "cmsSaveContent"]);
    expect(bodyOf(fetchMock, "cmsPublishSourceVideo")).toEqual({
      sourceId: "video-library", assetId: "clip-1", collection: "cmsPosts", id: "post-1",
    });
    expect(progress[0]).toBe("Copying video to the public site…");
  });

  it.each([[true, 0], [false, 1]])("names a video without approved captions after the publish (approved: %s)", async (approvedCaptions, missing) => {
    const fetchMock = stubEndpoints({
      cmsPublishSourceVideo: { status: 200, body: { success: true, media, approvedCaptions } },
      cmsSaveContent: saved,
    });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<SuccessNoticeProvider routeKey="post-1">
      <LifecycleActionsPanel baseVersion={7} collection="cmsPosts" documentId="post-1" status="approved"
        canPublish canArchive canRestore canUnpublish publicationSupported
        onPublish={(baseVersion, onProgress) => saveContentWithPublicVideos("id-token", {
          collection: "cmsPosts", id: "post-1", baseVersion, publish: true, document: {},
        }, { blocks, onProgress })} />
    </SuccessNoticeProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(screen.getAllByText(/Publication requested/).length).toBeGreaterThan(0));
    expect(endpointsCalled(fetchMock)).toEqual(["cmsPublishSourceVideo", "cmsSaveContent"]);
    expect(screen.queryAllByText(/This video has no approved captions\./).length > 0).toBe(missing === 1);
    const link = screen.queryByRole("button", { name: "Open the video in a new tab" });
    expect(Boolean(link)).toBe(missing === 1);
    if (link) fireEvent.click(link);
    expect(open.mock.calls.map(([url]) => url)).toEqual(missing ? ["/media/videos/video-library?asset=clip-1"] : []);
  });

  it("copies a scroll story video before a schedule save too", async () => {
    const fetchMock = stubEndpoints({
      cmsPublishSourceVideo: { status: 200, body: { success: true, media } },
      cmsSaveContent: saved,
    });
    await saveContentWithPublicVideos("id-token", {
      collection: "cmsPosts", id: "post-1", baseVersion: 7, scheduleAt: "2026-10-08T14:00:00.000Z", document: {},
    }, { blocks: [scrollVideo] });
    expect(endpointsCalled(fetchMock)).toEqual(["cmsPublishSourceVideo", "cmsSaveContent"]);
    expect(bodyOf(fetchMock, "cmsPublishSourceVideo")).toEqual({
      sourceId: "video-library", assetId: "clip-1", collection: "cmsPosts", id: "post-1",
    });
  });

  it("does not copy a video on a draft save, and strips server-owned public data", async () => {
    const fetchMock = stubEndpoints({ cmsSaveContent: saved });
    const draftBlocks = [{ ...blocks[0]!, data: { ...blocks[0]!.data, public: media } }, {
      ...scrollVideo, data: { steps: scrollVideo.data.steps.map(step => ({ ...step, video: { ...step.video, public: media } })) },
    }];
    await saveContentWithPublicVideos("id-token", {
      collection: "cmsPosts", id: "post-1", baseVersion: 7, document: { blocks: draftBlocks },
    }, { blocks: draftBlocks });

    expect(endpointsCalled(fetchMock)).toEqual(["cmsSaveContent"]);
    expect(bodyOf(fetchMock, "cmsSaveContent").document.blocks[0].data).toEqual(
      { sourceId: "video-library", assetId: "clip-1", title: "Clip" },
    );
    expect(bodyOf(fetchMock, "cmsSaveContent").document.blocks[1]).toEqual(scrollVideo);
  });

  it("binds a page video to the saved page without adding another request", async () => {
    const fetchMock = stubEndpoints({
      cmsPublishSourceVideo: { status: 200, body: { success: true, media } },
      cmsSaveContent: saved,
    });
    await saveContentWithPublicVideos("id-token", {
      collection: "cmsPages", id: "watch", baseVersion: 7, publish: true, document: {},
    }, { blocks });
    expect(endpointsCalled(fetchMock)).toEqual(["cmsPublishSourceVideo", "cmsSaveContent"]);
    expect(bodyOf(fetchMock, "cmsPublishSourceVideo")).toEqual({
      sourceId: "video-library", assetId: "clip-1", collection: "cmsPages", id: "watch",
    });
  });

  it("refuses a video copy without a saved record and sends no request", async () => {
    const fetchMock = stubEndpoints({
      cmsPublishSourceVideo: { status: 200, body: { success: true, media } },
      cmsSaveContent: saved,
    });
    await expect(saveContentWithPublicVideos("id-token", {
      collection: "cmsPosts", publish: true, document: {},
    }, { blocks })).rejects.toThrow("Save this content before publishing its videos.");
    expect(endpointsCalled(fetchMock)).toEqual([]);
  });

  it("stops before the save when the copy fails and shows why in the publish panel", async () => {
    const fetchMock = stubEndpoints({
      cmsPublishSourceVideo: { status: 409, body: { error: "The viewing copy is not ready." } },
      cmsSaveContent: saved,
    });
    render(<SuccessNoticeProvider routeKey="post-1">
      <LifecycleActionsPanel baseVersion={7} collection="cmsPosts" documentId="post-1" status="approved"
        canPublish canArchive canRestore canUnpublish publicationSupported
        onPublish={(baseVersion, onProgress) => saveContentWithPublicVideos("id-token", {
          collection: "cmsPosts", id: "post-1", baseVersion, publish: true, document: {},
        }, { blocks, onProgress })} />
    </SuccessNoticeProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    const message = "The video could not be copied to the public site: The viewing copy is not ready.";
    await waitFor(() => expect(screen.getAllByText(message, { exact: false }).length).toBeGreaterThan(0));
    expect(endpointsCalled(fetchMock)).toEqual(["cmsPublishSourceVideo"]);
  });
});

describe("video rights reminder", () => {
  const asset = (changes: Partial<SourceMediaAssetSummary>): SourceMediaAssetSummary => ({
    id: "clip-1", sourceId: "video-library", name: "Pending clip", description: null, originalName: "clip.mov",
    mimeType: "video/quicktime", kind: "video", sizeBytes: 10, preview: "browser",
    viewingCopy: { state: "ready", durationSeconds: 65 }, license: "Station owned", credit: null, tags: [],
    rightsStatus: "complete", version: 1, createdAt: null, updatedAt: null, ...changes,
  });

  it("reminds for pending rights and a missing license, and not otherwise", () => {
    expect(videoRightsReminder(asset({ rightsStatus: "pending" }))).toMatch(/Rights are not confirmed/);
    expect(videoRightsReminder(asset({ license: "" }))).toMatch(/no license recorded/);
    expect(videoRightsReminder(asset({ license: null }))).toMatch(/no license recorded/);
    expect(videoRightsReminder(asset({}))).toBeNull();
  });
});

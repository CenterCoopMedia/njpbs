import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageDownload, ImageViewerHeaderActions } from "../src/components/media/ImageViewer";
import type { MediaAssetSummary } from "../src/lib/functions";
import { downloadMediaSet, type MediaDownloadItem } from "../src/lib/media-download";
import type { SourceMediaAssetSummary } from "../src/lib/source-media";

const asset: MediaAssetSummary = {
  id: "photo-1", name: "Boardwalk", originalName: "Boardwalk.jpg", category: "news", categories: ["news"],
  tags: [], description: null, altText: null, license: "Check rights", credit: null,
  mimeType: "image/webp", kind: "image", sizeBytes: 2048, width: 1600, height: 900,
  url: "https://media.example.test/photo.webp", source: "upload", lifecycle: "active", originalAvailable: true, originalFormat: "JPG",
  version: 1, etag: '"photo-1.1"', createdAt: null, createdBy: null, updatedAt: null, updatedBy: null,
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("ImageDownload choices and transport", () => {
  it("names the original without a format when an older summary has none", () => {
    render(<ImageDownload asset={{ ...asset, originalFormat: undefined }} />);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(screen.getByRole("menuitem", { name: /^Original \(full quality\)/ })).toBeEnabled();
  });
  it.each(["original", "web"] as const)("sends the shared header's chosen %s variant and saves only its signed attachment", async variant => {
    const fileName = variant === "original" ? "Boardwalk.jpg" : "Boardwalk.webp";
    const url = `https://r2.example.test/${fileName}?signed=fixture`;
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ success: true, url, fileName, expiresAt: "2026-10-06T12:05:00Z" }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<ImageViewerHeaderActions asset={asset} getIdToken={async () => "fixture-token"} />);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
    expect(screen.getByRole("menuitem", { name: /Original \(JPG, full quality\)/ })).toBeEnabled();
    fireEvent.click(screen.getByRole("menuitem", { name: variant === "original" ? /Original/ : /Web copy \(WebP\)/ }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({ assetId: "photo-1", variant });
    const link = click.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(link.href).toBe(url);
    expect(link.download).toBe(fileName);
    expect(document.querySelector(`iframe[hidden][name="${link.target}"]`)).not.toBeNull();
  });

  it("keeps a failed original visible and allows an explicit web retry without a silent fallback", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: "Media asset is unavailable" }), { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, url: "https://r2.example.test/web", fileName: "Boardwalk.webp" }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<ImageDownload asset={asset} getIdToken={async () => "fixture-token"} />);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Original/ }));
    expect(await screen.findByText("The file could not be downloaded")).toBeVisible();
    expect(fetch).toHaveBeenCalledOnce();
    expect(click).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Web copy/ }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ assetId: "photo-1", variant: "web" });
  });

  it("shows a storage error in the open item view, and reports it to the list once that view has closed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, url: "https://r2.example.test/photo", fileName: "Boardwalk.jpg" })));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const report = vi.fn();
    const view = render(<ImageViewerHeaderActions asset={{ ...asset, originalAvailable: undefined }} getIdToken={async () => "fixture-token"} onDownloadFailure={report} />);
    const storageError = (save: number) => {
      const link = click.mock.instances[save] as unknown as HTMLAnchorElement;
      const frame = document.querySelector<HTMLIFrameElement>(`iframe[name="${link.target}"]`)!;
      Object.defineProperty(frame, "contentDocument", { value: null });
      fireEvent.load(frame);
    };
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    storageError(0);
    expect(await screen.findByText("The file could not be downloaded")).toBeVisible();
    expect(report).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(2));
    view.unmount();
    storageError(1);
    expect(report.mock.calls).toEqual([[{ name: "Boardwalk", message: "Storage did not send the file. Try again." }]]);
  });

  it("shows one choice without a retained original", () => {
    render(<ImageDownload asset={{ ...asset, originalAvailable: undefined }} />);
    // One choice needs no menu: the button is the download.
    expect(screen.getByRole("button", { name: "Download" })).not.toHaveAttribute("aria-haspopup");
  });

  it("keeps site images on one direct download even if a stale availability flag arrives", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<ImageDownload asset={{ ...asset, source: "site_seed" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(click).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("saves a mixed set in its order, each file in its own frame, after one prompt for the video credit", async () => {
    const video = {
      id: "clip", sourceId: "archive", name: "Archive clip", originalName: "clip.mp4", credit: "Example credit",
    } as SourceMediaAssetSummary;
    const items: MediaDownloadItem[] = [{ surface: "video", asset: video }, { asset }, { asset: { ...asset, id: "photo-2" } }];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: RequestInit) => {
      const { assetId, action } = JSON.parse(init.body as string) as { assetId: string; action?: string };
      const url = `https://files.example.test/${assetId}`;
      return Response.json(action
        ? { success: true, access: { action, url, credit: "Example credit" } }
        : { success: true, url, fileName: `${assetId}.jpg` });
    }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    const start = vi.fn(async () => {});
    const report = vi.fn();
    expect(await downloadMediaSet(items, async () => "fixture-token", start, report)).toEqual([]);
    expect(click).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(await downloadMediaSet(items, async () => "fixture-token", start, report)).toEqual([]);
    expect(confirm).toHaveBeenCalledTimes(2);
    const links = click.mock.instances as unknown as HTMLAnchorElement[];
    expect(links.map(link => link.href)).toEqual(["clip", "photo-1", "photo-2"].map(id => `https://files.example.test/${id}`));
    expect(new Set(links.map(link => link.target)).size).toBe(3);

    // Only an error page from storage loads in a frame, and the page cannot read it.
    const frames = links.map(link => document.querySelector<HTMLIFrameElement>(`iframe[name="${link.target}"]`)!);
    frames.forEach(frame => fireEvent.load(frame));
    expect(report).not.toHaveBeenCalled();
    for (const frame of frames.slice(0, 2)) {
      Object.defineProperty(frame, "contentDocument", { value: null });
      fireEvent.load(frame);
    }
    expect(report.mock.calls).toEqual([
      [{ name: "Archive clip", message: "Storage did not send the file. Try again." }],
      [{ name: "Boardwalk", message: "Storage did not send the file. Try again." }],
    ]);
    expect(frames.map(frame => frame.isConnected)).toEqual([false, false, true]);
  });
});

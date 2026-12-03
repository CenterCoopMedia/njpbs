import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import { resetUploadBatches } from "../src/lib/upload-batch-store";
import { cancelVideoUpload, transferVideo, startVideoUpload } from "../src/lib/source-media-upload";
import { installTestLockManager } from "./helpers/web-locks";

// A release replaced the build, so neither request for the shell's video rows succeeds.
vi.mock("../src/components/media/ShellVideoTransfers", () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});
vi.mock("../src/lib/source-media-upload", () => ({
  startVideoUpload: vi.fn(),
  findVideoUploadSession: vi.fn(),
  transferVideo: vi.fn(),
  cancelVideoUpload: vi.fn(),
  UploadFileMismatchError: class extends Error {},
  VideoUploadValidationError: class extends Error {},
}));

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { act(() => resetUploadBatches()); });

describe("shell video rows that cannot load", () => {
  it("says what the hidden videos are doing and opens their library, only while there is a video to show", async () => {
    installTestLockManager();
    vi.mocked(startVideoUpload).mockResolvedValue({ success: true, upload: { sessionId: "s", assetId: "a", partSize: 4, totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } });
    vi.mocked(transferVideo).mockImplementation(({ signal, onPhase }) => {
      onPhase("uploading");
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError"))));
    });
    const router = createMemoryRouter([{ path: "*", element: <><p>Editor with unsaved work</p><ShellUploadTray /></> }], { initialEntries: ["/content"] });
    render(<RouterProvider router={router} />);
    const { videoTransferQueue } = await import("../src/lib/video-transfer-store");
    const queue = videoTransferQueue("staff", "video-library");
    const view = { current: { getIdToken: async () => "token", presentation: "sheet" as const } };
    const close = queue.attach(view);
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    act(() => queue.addFiles([
      new File(["data"], "clip.mp4", { type: "video/mp4", lastModified: 42 }),
      new File(["data"], "second.mp4", { type: "video/mp4", lastModified: 43 }),
    ]));
    act(() => { queue.startPreparedBatch(); });
    await waitFor(() => expect(transferVideo).toHaveBeenCalledTimes(2));
    // While the panel shows the queue, the shell has nothing to show, so it says nothing.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByText("Video uploads not shown here")).not.toBeInTheDocument();

    act(close);
    expect(await screen.findByText("Video uploads not shown here")).toBeInTheDocument();
    expect(screen.getByText(/They are still uploading\. Open Videos to see and control them\./)).toBeInTheDocument();
    expect(screen.getByText("Editor with unsaved work")).toBeInTheDocument();
    expect(vi.mocked(transferVideo).mock.calls[0][0].signal.aborted).toBe(false);

    // One paused, one running: the notice says both.
    const [first, second] = queue.getSnapshot().transfers;
    act(() => queue.pause(first.id));
    expect(await screen.findByText(/Some are still uploading, and some need you to resume or check them\./)).toBeInTheDocument();
    act(() => queue.pause(second.id));
    expect(await screen.findByText(/this page cannot show your video uploads\. They need you to resume or check them\./)).toBeInTheDocument();

    // Open Videos opens the library that owns the transfer.
    fireEvent.click(screen.getByRole("button", { name: "Open Videos" }));
    expect(router.state.location.pathname).toBe("/media/videos/video-library");

    // A second library gets its own button, named by a file even when the name holds a tab.
    const archive = videoTransferQueue("staff", "archive-working");
    const closeArchive = archive.attach(view);
    await waitFor(() => expect(archive.getSnapshot().ownsQueue).toBe(true));
    act(() => archive.addFiles([new File(["data"], "tab\there.mp4", { type: "video/mp4", lastModified: 44 })]));
    act(closeArchive);
    fireEvent.click(await screen.findByRole("button", { name: /^Open Videos for tab\s+here\.mp4$/ }));
    expect(router.state.location.pathname).toBe("/media/videos/archive-working");
    expect(screen.getByRole("button", { name: "Open Videos for clip.mp4" })).toBeEnabled();

    // Two libraries whose first files share a name get buttons that say which library is which.
    const third = videoTransferQueue("staff", "video-archive");
    const closeThird = third.attach(view);
    await waitFor(() => expect(third.getSnapshot().ownsQueue).toBe(true));
    act(() => third.addFiles([new File(["data"], "clip.mp4", { type: "video/mp4", lastModified: 45 })]));
    act(closeThird);
    expect(await screen.findByRole("button", { name: "Open Videos for clip.mp4 (library 1 of 3)" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Open Videos for clip.mp4 (library 3 of 3)" }));
    expect(router.state.location.pathname).toBe("/media/videos/video-archive");
  });

  it("does not call a video that is being canceled an upload", async () => {
    installTestLockManager();
    vi.mocked(startVideoUpload).mockResolvedValue({ success: true, upload: { sessionId: "s", assetId: "a", partSize: 4, totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } });
    vi.mocked(transferVideo).mockImplementation(({ signal, onPhase }) => {
      onPhase("uploading");
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError"))));
    });
    vi.mocked(cancelVideoUpload).mockReturnValue(new Promise(() => {}));
    render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ShellUploadTray /> }], { initialEntries: ["/content"] })} />);
    const { videoTransferQueue } = await import("../src/lib/video-transfer-store");
    const queue = videoTransferQueue("staff", "video-library");
    const close = queue.attach({ current: { getIdToken: async () => "token", presentation: "sheet" } });
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    act(() => queue.addFiles([new File(["data"], "clip.mp4", { type: "video/mp4", lastModified: 42 })]));
    act(() => { queue.resume(queue.getSnapshot().transfers[0]); });
    await waitFor(() => expect(transferVideo).toHaveBeenCalled());
    act(() => queue.startCancel(queue.getSnapshot().transfers[0]));
    await waitFor(() => expect(cancelVideoUpload).toHaveBeenCalled());
    act(close);
    expect(await screen.findByText(/this page cannot show your video uploads\. Open Videos to see and control them\./)).toBeInTheDocument();
    expect(screen.queryByText(/still uploading/)).not.toBeInTheDocument();
  });

  it("counts a video paused before its upload session arrived as waiting", async () => {
    installTestLockManager();
    vi.mocked(startVideoUpload).mockImplementation((_token, _source, file, _metadata, options) => file.name === "slow.mp4"
      ? new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError"))))
      : Promise.resolve({ success: true, upload: { sessionId: "s", assetId: "a", partSize: 4, totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } }));
    vi.mocked(transferVideo).mockImplementation(({ signal, onPhase }) => {
      onPhase("uploading");
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError"))));
    });
    render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ShellUploadTray /> }], { initialEntries: ["/content"] })} />);
    const { videoTransferQueue } = await import("../src/lib/video-transfer-store");
    const queue = videoTransferQueue("staff", "video-library");
    const close = queue.attach({ current: { getIdToken: async () => "token", presentation: "sheet" } });
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    act(() => queue.addFiles([
      new File(["data"], "clip.mp4", { type: "video/mp4", lastModified: 42 }),
      new File(["data"], "slow.mp4", { type: "video/mp4", lastModified: 43 }),
    ]));
    act(() => { queue.startPreparedBatch(); });
    await waitFor(() => expect(startVideoUpload).toHaveBeenCalledTimes(2));
    act(close);
    expect(await screen.findByText(/They are still uploading\./)).toBeInTheDocument();
    act(() => queue.pause(queue.getSnapshot().transfers[1].id));
    expect(await screen.findByText(/Some are still uploading, and some need you to resume or check them\./)).toBeInTheDocument();
  });
});

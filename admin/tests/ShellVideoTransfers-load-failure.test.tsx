import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import { resetUploadBatches } from "../src/lib/upload-batch-store";
import { transferVideo, startVideoUpload } from "../src/lib/source-media-upload";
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

afterEach(() => { act(() => resetUploadBatches()); });

describe("shell video rows that cannot load", () => {
  it("says the videos are still uploading and opens Videos, only while there is a video to show", async () => {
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
    act(() => queue.addFiles([new File(["data"], "clip.mp4", { type: "video/mp4", lastModified: 42 })]));
    act(() => { queue.resume(queue.getSnapshot().transfers[0]); });
    await waitFor(() => expect(transferVideo).toHaveBeenCalled());
    // While the panel shows the queue, the shell has nothing to show, so it says nothing.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByText("Video uploads not shown here")).not.toBeInTheDocument();

    act(close);
    expect(await screen.findByText("Video uploads not shown here")).toBeInTheDocument();
    expect(screen.getByText(/They are still uploading\. Open Videos to see and control them\./)).toBeInTheDocument();
    expect(screen.getByText("Editor with unsaved work")).toBeInTheDocument();
    expect(vi.mocked(transferVideo).mock.calls[0][0].signal.aborted).toBe(false);

    // A paused video is not uploading, so the notice stops saying so.
    act(() => queue.pause(queue.getSnapshot().transfers[0].id));
    await waitFor(() => expect(screen.queryByText(/They are still uploading/)).not.toBeInTheDocument());
    expect(screen.getByText(/this page cannot show your video uploads\. Open Videos to see and control them\./)).toBeInTheDocument();

    // Open Videos opens the library that owns the transfer.
    fireEvent.click(screen.getByRole("button", { name: "Open Videos" }));
    expect(router.state.location.pathname).toBe("/media/videos/video-library");
  });
});

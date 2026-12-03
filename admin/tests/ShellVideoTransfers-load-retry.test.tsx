import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import { resetUploadBatches } from "../src/lib/upload-batch-store";
import { transferVideo, startVideoUpload } from "../src/lib/source-media-upload";
import { installTestLockManager } from "./helpers/web-locks";

// The first request for the shell's video rows fails, as a dropped connection would.
const load = vi.hoisted(() => ({ failures: 1 }));
vi.mock("../src/components/media/ShellVideoTransfers", async (original) => {
  if (load.failures-- > 0) throw new TypeError("Failed to fetch dynamically imported module");
  return original();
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

describe("shell video rows after a failed first load", () => {
  it("loads them on a quiet second try and shows no notice", async () => {
    installTestLockManager();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }),
    });
    vi.mocked(startVideoUpload).mockResolvedValue({ success: true, upload: { sessionId: "s", assetId: "a", partSize: 4, totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } });
    vi.mocked(transferVideo).mockImplementation(({ signal, onPhase }) => {
      onPhase("uploading");
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError"))));
    });
    const router = createMemoryRouter([{ path: "*", element: <ShellUploadTray /> }], { initialEntries: ["/content"] });
    render(<RouterProvider router={router} />);
    const { videoTransferQueue } = await import("../src/lib/video-transfer-store");
    const queue = videoTransferQueue("staff", "video-library");
    const close = queue.attach({ current: { getIdToken: async () => "token", presentation: "sheet" } });
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    act(() => queue.addFiles([new File(["data"], "clip.mp4", { type: "video/mp4", lastModified: 42 })]));
    act(() => { queue.resume(queue.getSnapshot().transfers[0]); });
    act(close);

    expect(await screen.findByRole("button", { name: "Pause clip.mp4" })).toBeEnabled();
    expect(screen.queryByText("Video uploads not shown here")).not.toBeInTheDocument();
    expect(load.failures).toBeLessThan(0);
  });
});

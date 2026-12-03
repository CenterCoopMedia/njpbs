import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import { resetUploadBatches } from "../src/lib/upload-batch-store";
import { videoTransferQueue } from "../src/lib/video-transfer-store";
import { startVideoUpload, transferVideo } from "../src/lib/source-media-upload";
import { listSourceMedia } from "../src/lib/source-media";
import { installTestLockManager } from "./helpers/web-locks";

// The shell tray with the real receipt poll. The test runs the poll's scheduled tick itself, once
// the poll has scheduled it, so the check does not race the lazy rows module.
vi.mock("../src/lib/source-media-upload", () => ({
  startVideoUpload: vi.fn(),
  findVideoUploadSession: vi.fn(),
  transferVideo: vi.fn(),
  cancelVideoUpload: vi.fn(),
  UploadFileMismatchError: class extends Error {},
  VideoUploadValidationError: class extends Error {},
}));
// One mock function, even if the store's early load of the shell rows and this file's import
// each create the mocked module.
const listStatus = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/source-media", async (original) => ({
  ...await original<typeof import("../src/lib/source-media")>(),
  listSourceMedia: listStatus,
}));

afterEach(() => { act(() => resetUploadBatches()); vi.restoreAllMocks(); });

describe("shell receipt poll", () => {
  it("updates a closed panel's receipt through the real status poll", async () => {
    installTestLockManager();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }),
    });
    vi.mocked(startVideoUpload).mockResolvedValue({ success: true, upload: { sessionId: "s", assetId: "video-new", partSize: 4, totalParts: 1, expiresAt: "2099-01-01T00:00:00Z", version: 1 } });
    let finish!: (asset: Awaited<ReturnType<typeof transferVideo>>) => void;
    vi.mocked(transferVideo).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    vi.mocked(listSourceMedia).mockResolvedValue({ success: true, records: [{ id: "video-new", viewingCopy: { state: "ready" } }] } as unknown as Awaited<ReturnType<typeof listSourceMedia>>);
    const timers = vi.spyOn(window, "setTimeout");
    render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <ShellUploadTray /> }], { initialEntries: ["/content"] })} />);

    const queue = videoTransferQueue("staff", "video-library");
    const close = queue.attach({ current: { getIdToken: async () => "token", presentation: "sheet" } });
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    act(() => queue.addFiles([new File(["data"], "clip.mp4", { type: "video/mp4", lastModified: 42 })]));
    act(() => { queue.resume(queue.getSnapshot().transfers[0]); });
    await waitFor(() => expect(transferVideo).toHaveBeenCalled());
    act(close);
    await act(async () => {
      finish({ id: "video-new", sourceId: "video-library", name: "Clip", viewingCopy: { state: "processing" } } as Awaited<ReturnType<typeof transferVideo>>);
    });
    expect(await screen.findByText("Clip uploaded. Its viewing copy is processing.")).toBeInTheDocument();

    // The poll waits 10 seconds before it asks; run that tick now.
    await waitFor(() => expect(timers.mock.calls.some(([, delay]) => delay === 10_000)).toBe(true));
    const tick = timers.mock.calls.find(([, delay]) => delay === 10_000)![0] as () => void;
    await act(async () => { tick(); });
    expect(await screen.findByText("Clip is ready to view.")).toBeInTheDocument();
    expect(listSourceMedia).toHaveBeenCalledWith("token", { sourceId: "video-library", pendingIds: ["video-new"] });
  });
});

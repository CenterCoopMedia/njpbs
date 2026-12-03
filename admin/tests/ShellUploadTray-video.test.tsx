import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import { ExitGuardProvider, useExitGuard } from "../src/routes/ExitGuard";
import { hasActiveUploads, hasUnsavedUploadWork, resetUploadBatches } from "../src/lib/upload-batch-store";
import { videoTransferQueue, videoTransferQueues, videoTransferReceipts, type VideoTransferView } from "../src/lib/video-transfer-store";
import { cancelVideoUpload, startVideoUpload, transferVideo, UploadFileMismatchError } from "../src/lib/source-media-upload";
import { listSourceMedia, type SourceMediaStatusPage } from "../src/lib/source-media";
import { HttpError } from "../src/lib/functions";
import { installTestLockManager } from "./helpers/web-locks";

vi.mock("../src/lib/source-media-upload", () => ({
  startVideoUpload: vi.fn(),
  findVideoUploadSession: vi.fn(),
  transferVideo: vi.fn(),
  cancelVideoUpload: vi.fn(),
  UploadFileMismatchError: class extends Error {},
  VideoUploadValidationError: class extends Error {},
}));
// The poll's timing has its own tests (media-processing-poll.test.tsx). Here it asks once, at once,
// so these tests check what the shell tray does with the answer.
vi.mock("../src/lib/use-media-processing-poll", async () => {
  const { useEffect } = await import("react");
  return {
    useMediaProcessingPoll: (_scope: string, sourceId: string, ids: string[], getIdToken: () => Promise<string | null>,
      onResult: (page: SourceMediaStatusPage, requested: readonly string[]) => void) => {
      const key = ids.join(",");
      useEffect(() => {
        if (!key) return;
        let live = true;
        void (async () => {
          // The file's mocked listSourceMedia, read when the hook runs.
          const page = await listSourceMedia(await getIdToken(), { sourceId, pendingIds: key.split(",") }) as unknown as SourceMediaStatusPage;
          if (live) onResult(page, key.split(","));
        })();
        return () => { live = false; };
      }, [key, sourceId]);
    },
  };
});
// One mock function, even if the store's early load of the shell rows and this file's import
// each create the mocked module.
const listStatus = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/source-media", async (original) => ({
  ...await original<typeof import("../src/lib/source-media")>(),
  listSourceMedia: listStatus,
}));

const session = { sessionId: "session", assetId: "video-new", partSize: 4, totalParts: 1, expiresAt: "2026-12-03T00:00:00Z", version: 1 };
const view: VideoTransferView = { getIdToken: async () => "token", presentation: "sheet" };
const clip = () => new File(["data"], "clip.mp4", { type: "video/mp4", lastModified: 42 });

function SignOut({ onExit }: { onExit: () => void }) {
  const requestExit = useExitGuard();
  return <button onClick={() => requestExit(onExit)}>Sign out</button>;
}

function renderShell(onExit = vi.fn()) {
  const router = createMemoryRouter([
    { path: "*", element: <ExitGuardProvider><SignOut onExit={onExit} /><ShellUploadTray /></ExitGuardProvider> },
  ], { initialEntries: ["/content"] });
  render(<RouterProvider router={router} />);
  return router;
}

/** A Videos panel that took the file, then closed. Returns the queue it left behind. */
async function closedPanelQueue(start: boolean) {
  const queue = videoTransferQueue("staff", "video-library");
  const close = queue.attach({ current: view });
  await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
  act(() => queue.addFiles([clip()]));
  if (start) {
    act(() => { queue.resume(queue.getSnapshot().transfers[0]); });
    await waitFor(() => expect(transferVideo).toHaveBeenCalled());
  }
  act(close);
  return queue;
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  installTestLockManager();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  vi.mocked(startVideoUpload).mockResolvedValue({ success: true, upload: session });
  // A processing receipt is polled at once; it stays processing unless a test answers otherwise.
  vi.mocked(listSourceMedia).mockImplementation(async (_token, query) => ({ success: true,
    records: ((query as { pendingIds?: string[] }).pendingIds ?? []).map((id: string) => ({ id, viewingCopy: { state: "processing" } })) }) as unknown as Awaited<ReturnType<typeof listSourceMedia>>);
  vi.mocked(transferVideo).mockImplementation(({ signal, onPhase }) => {
    onPhase("uploading");
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError")), { once: true });
    });
  });
});
afterEach(() => { act(() => resetUploadBatches()); });

describe("video transfers in the shell upload tray", () => {
  it("keeps a running transfer controllable after its panel closes, and asks before sign-out ends it", async () => {
    const onExit = vi.fn();
    renderShell(onExit);
    await closedPanelQueue(true);

    expect(await screen.findByRole("button", { name: "Pause clip.mp4" })).toBeEnabled();
    expect(screen.getAllByText("Uploading 1 of 1").length).toBeGreaterThan(0);
    expect(vi.mocked(transferVideo).mock.calls[0][0].signal.aborted).toBe(false);
    expect(hasActiveUploads()).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onExit).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Leave with unsaved changes?" })).toBeVisible();
    expect(screen.getByText("An upload is still running. If you leave now, it stops.")).toBeVisible();
  });

  it("pauses and resumes a closed panel's transfer from the shell tray", async () => {
    renderShell();
    await closedPanelQueue(true);
    fireEvent.click(await screen.findByRole("button", { name: "Pause clip.mp4" }));
    const resume = await screen.findByRole("button", { name: "Resume clip.mp4" });
    expect(vi.mocked(transferVideo).mock.calls[0][0].signal.aborted).toBe(true);
    // The tab still holds the file, so a reload would lose it.
    expect(hasUnsavedUploadWork()).toBe(true);

    fireEvent.click(resume);
    await waitFor(() => expect(transferVideo).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "Pause clip.mp4" })).toBeEnabled();
  });

  it("opens Videos for a file whose details staff have not reviewed", async () => {
    const router = renderShell();
    await closedPanelQueue(false);
    fireEvent.click(await screen.findByRole("button", { name: "Review details for clip.mp4" }));
    expect(router.state.location.pathname).toBe("/media/videos/video-library");
    expect(startVideoUpload).not.toHaveBeenCalled();
  });

  it("shows a transfer that finished after its panel closed until staff clear it", async () => {
    let finish!: (asset: Awaited<ReturnType<typeof transferVideo>>) => void;
    vi.mocked(transferVideo).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const router = renderShell();
    await closedPanelQueue(true);
    await act(async () => {
      finish({ id: "video-new", sourceId: "video-library", name: "Clip", viewingCopy: { state: "processing" } } as Awaited<ReturnType<typeof transferVideo>>);
    });

    expect(await screen.findByText("Clip uploaded. Its viewing copy is processing.")).toBeInTheDocument();
    expect(hasActiveUploads()).toBe(false);
    expect(hasUnsavedUploadWork()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "View asset clip.mp4" }));
    expect(router.state.location.pathname).toBe("/media/videos/video-library");
    expect(router.state.location.search).toBe("?asset=video-new");

    // The receipt does not hold the transfer lock: the queue already ended, so another tab can upload.
    await waitFor(() => expect(videoTransferQueues()).toEqual([]));
    const otherTab = videoTransferQueue("staff", "video-library");
    otherTab.attach({ current: view });
    await waitFor(() => expect(otherTab.getSnapshot().ownsQueue).toBe(true));
    act(() => otherTab.stop());

    fireEvent.click(screen.getByRole("button", { name: "Dismiss clip.mp4" }));
    await waitFor(() => expect(screen.queryByText("clip.mp4")).not.toBeInTheDocument());
  });

  it("follows a processing viewing copy after its panel closed and shows its outcome", async () => {
    let answerStatus!: () => void;
    vi.mocked(listSourceMedia).mockReturnValue(new Promise(resolve => { answerStatus = () => resolve({ success: true, records: [{ id: "video-new", viewingCopy: { state: "failed" } }] } as unknown as Awaited<ReturnType<typeof listSourceMedia>>); }));
    let finish!: (asset: Awaited<ReturnType<typeof transferVideo>>) => void;
    vi.mocked(transferVideo).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    renderShell();
    await closedPanelQueue(true);
    await act(async () => {
      finish({ id: "video-new", sourceId: "video-library", name: "Clip", viewingCopy: { state: "processing" } } as Awaited<ReturnType<typeof transferVideo>>);
    });
    expect(await screen.findByText("Clip uploaded. Its viewing copy is processing.")).toBeInTheDocument();

    await waitFor(() => expect(listSourceMedia).toHaveBeenCalled());
    await act(async () => { answerStatus(); });
    expect(await screen.findByText("Clip uploaded. Its viewing copy could not be prepared. Check the video in Videos.")).toBeInTheDocument();
    expect(listSourceMedia).toHaveBeenCalledWith("token", { sourceId: "video-library", pendingIds: ["video-new"] });
  });

  it("says the viewing-copy status is unavailable when the file changed while it processed", async () => {
    let answerStatus!: () => void;
    vi.mocked(listSourceMedia).mockReturnValue(new Promise(resolve => { answerStatus = () => resolve({ success: true, records: [{ id: "video-new", fileVersion: 2, viewingCopy: { state: "ready" } }] } as unknown as Awaited<ReturnType<typeof listSourceMedia>>); }));
    let finish!: (asset: Awaited<ReturnType<typeof transferVideo>>) => void;
    vi.mocked(transferVideo).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    renderShell();
    await closedPanelQueue(true);
    await act(async () => {
      finish({ id: "video-new", sourceId: "video-library", name: "Clip", fileVersion: 1, viewingCopy: { state: "processing" } } as unknown as Awaited<ReturnType<typeof transferVideo>>);
    });
    await screen.findByText("Clip uploaded. Its viewing copy is processing.");

    await waitFor(() => expect(listSourceMedia).toHaveBeenCalled());
    await act(async () => { answerStatus(); });
    expect(await screen.findByText("Clip uploaded. Viewing copy status unavailable.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View asset clip.mp4" })).toBeEnabled();
  });

  it("keeps a problem listed after its queue ends", async () => {
    vi.mocked(transferVideo).mockRejectedValue(new UploadFileMismatchError("This file differs from the original upload."));
    const router = renderShell();
    await closedPanelQueue(true);
    // The tab dropped the file, so the queue has nothing to run and ends; the problem stays listed.
    await waitFor(() => expect(videoTransferQueues()).toEqual([]));
    expect(await screen.findByText("This file differs from the original upload.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Videos to check clip.mp4" }));
    expect(router.state.location.pathname).toBe("/media/videos/video-library");
    expect(screen.getByRole("button", { name: "Dismiss clip.mp4" })).toBeEnabled();

    // Videos opens the saved transfer again. Once staff cancel it there, the receipt goes too.
    vi.mocked(cancelVideoUpload).mockResolvedValue({ success: true, canceled: true });
    const reopened = videoTransferQueue("staff", "video-library");
    reopened.attach({ current: view });
    await waitFor(() => expect(reopened.getSnapshot().ownsQueue).toBe(true));
    act(() => reopened.startCancel(reopened.getSnapshot().transfers[0]));
    await waitFor(() => expect(screen.queryByText("clip.mp4")).not.toBeInTheDocument());
    expect(cancelVideoUpload).toHaveBeenCalledOnce();
  });

  it("says a video is in the library when a cancel from the shell loses the race with completion", async () => {
    vi.mocked(cancelVideoUpload).mockRejectedValue(new HttpError(409, "Upload completed", { code: "upload_completed" }));
    renderShell();
    await closedPanelQueue(true);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel clip.mp4" }));
    expect(await screen.findByText("clip.mp4 is already in the video library. Refresh the library to see it.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pause clip.mp4" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dismiss clip.mp4" })).toBeEnabled();
  });

  it("adds no receipt for the next account when a cancel pending at sign-out returns completed", async () => {
    let answerCancel!: (error: unknown) => void;
    vi.mocked(cancelVideoUpload).mockReturnValue(new Promise((_resolve, reject) => { answerCancel = reject; }));
    const queue = await closedPanelQueue(true);
    act(() => queue.startCancel(queue.getSnapshot().transfers[0]));
    await waitFor(() => expect(cancelVideoUpload).toHaveBeenCalledOnce());
    act(() => resetUploadBatches());
    await act(async () => { answerCancel(new HttpError(409, "Upload completed", { code: "upload_completed" })); });
    expect(videoTransferReceipts()).toEqual([]);
  });

  it("announces a video result while the tray is collapsed", async () => {
    vi.mocked(cancelVideoUpload).mockRejectedValue(new HttpError(409, "Upload completed", { code: "upload_completed" }));
    renderShell();
    const queue = await closedPanelQueue(true);
    fireEvent.click(await screen.findByRole("button", { name: "Collapse upload tray" }));
    expect(screen.queryByRole("button", { name: "Cancel clip.mp4" })).not.toBeInTheDocument();
    act(() => queue.startCancel(queue.getSnapshot().transfers[0]));
    await waitFor(() => expect(screen.getAllByRole("status").some((region) =>
      region.textContent?.includes("clip.mp4 is already in the video library. Refresh the library to see it."))).toBe(true));
  });

  it("announces an earlier receipt when its viewing copy is ready first", async () => {
    const finishers = new Map<string, (asset: Awaited<ReturnType<typeof transferVideo>>) => void>();
    vi.mocked(transferVideo).mockImplementation(({ file }) => new Promise(resolve => { finishers.set(file.name, resolve); }));
    const ready = new Set<string>();
    vi.mocked(listSourceMedia).mockImplementation(async (_token, query) => ({ success: true,
      records: ((query as { pendingIds?: string[] }).pendingIds ?? []).map((id: string) => ({ id, viewingCopy: { state: ready.has(id) ? "ready" : "processing" } })) }) as unknown as Awaited<ReturnType<typeof listSourceMedia>>);
    renderShell();
    const queue = videoTransferQueue("staff", "video-library");
    const close = queue.attach({ current: view });
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    act(() => queue.addFiles([clip(), new File(["data"], "storm.mp4", { type: "video/mp4", lastModified: 43 })]));
    act(() => { queue.startPreparedBatch(); });
    await waitFor(() => expect(finishers.size).toBe(2));
    act(close);
    const asset = (id: string, name: string) => ({ id, sourceId: "video-library", name, viewingCopy: { state: "processing" } }) as Awaited<ReturnType<typeof transferVideo>>;
    await act(async () => { finishers.get("clip.mp4")!(asset("video-1", "Clip")); });
    await screen.findByText("Clip uploaded. Its viewing copy is processing.");
    // The earlier upload's viewing copy is ready when the poll asks about both.
    ready.add("video-1");
    await act(async () => { finishers.get("storm.mp4")!(asset("video-2", "Storm")); });
    await waitFor(() => expect(screen.getAllByRole("status").some((region) => region.textContent?.includes("Clip is ready to view."))).toBe(true));
  });

  it("hands a paused transfer back to Videos when staff reopen it", async () => {
    renderShell();
    const queue = await closedPanelQueue(true);
    fireEvent.click(await screen.findByRole("button", { name: "Pause clip.mp4" }));
    await screen.findByRole("button", { name: "Resume clip.mp4" });
    act(() => { queue.attach({ current: view }); });
    await waitFor(() => expect(screen.queryByText("clip.mp4")).not.toBeInTheDocument());
  });

  it("leaves a queue to its open panel", async () => {
    renderShell();
    const queue = videoTransferQueue("staff", "video-library");
    queue.attach({ current: view });
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    act(() => queue.addFiles([clip()]));
    act(() => { queue.resume(queue.getSnapshot().transfers[0]); });
    await waitFor(() => expect(transferVideo).toHaveBeenCalled());
    expect(screen.queryByText("clip.mp4")).not.toBeInTheDocument();
  });
});

describe("video transfer queue lifetime", () => {
  it("ends a closed panel's queue that has no work and frees the lock", async () => {
    const queue = videoTransferQueue("staff", "video-library");
    const close = queue.attach({ current: view });
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    act(() => queue.updateAssignment({ ...queue.currentAssignment(), name: "Assignment" }));
    act(close);
    await waitFor(() => expect(videoTransferQueues()).toEqual([]));

    const next = videoTransferQueue("staff", "video-library");
    expect(next).not.toBe(queue);
    // A closed form's batch defaults are not carried into the next one.
    expect(next.currentAssignment().name).toBe("");
    next.attach({ current: view });
    await waitFor(() => expect(next.getSnapshot().ownsQueue).toBe(true));
  });

  it("gives a reopened panel the same running queue", async () => {
    const queue = await closedPanelQueue(true);
    expect(videoTransferQueue("staff", "video-library")).toBe(queue);
    queue.attach({ current: view });
    expect(queue.getSnapshot().active).toHaveLength(1);
    expect(vi.mocked(transferVideo).mock.calls[0][0].signal.aborted).toBe(false);
  });

  it("stops every transfer at sign-out", async () => {
    await closedPanelQueue(true);
    act(() => resetUploadBatches());
    expect(vi.mocked(transferVideo).mock.calls[0][0].signal.aborted).toBe(true);
    expect(videoTransferQueues()).toEqual([]);
    expect(hasUnsavedUploadWork()).toBe(false);
  });
});

import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetUploadBatches } from "../src/lib/upload-batch-store";
import { VideoTransferQueue } from "../src/lib/video-transfer-store";
import {
  cancelVideoUpload,
  findVideoUploadSession,
  startVideoUpload,
  transferVideo,
} from "../src/lib/source-media-upload";
import { installTestLockManager } from "./helpers/web-locks";

// Ported from the deleted VideoUploadPanel suite (#1490): a tab that stops while a start or a
// server cancellation is pending keeps the browser lock until both settle, so another tab cannot
// take the queue and overwrite the saved transfer state in the meantime.
vi.mock("../src/lib/source-media-upload", () => ({
  UploadFileMismatchError: class extends Error {},
  VideoUploadValidationError: class extends Error {},
  startVideoUpload: vi.fn(),
  findVideoUploadSession: vi.fn(),
  transferVideo: vi.fn(),
  cancelVideoUpload: vi.fn(),
}));

const STORAGE_KEY = "boardwalk-video-transfers:staff:video-library";
const session = {
  sessionId: "session",
  assetId: "asset",
  partSize: 4,
  totalParts: 1,
  expiresAt: "2026-09-15T00:00:00Z",
  version: 1,
};
const getIdToken = async () => "token";
const pausedOnAbort = (signal?: AbortSignal) =>
  new Promise<never>((_resolve, reject) =>
    signal?.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError")), { once: true }),
  );

// Each tab runs the same queue code in its own page, so a test models a tab as its own queue.
function tabQueue() {
  const queue = new VideoTransferQueue("staff", "video-library");
  queue.attach({ current: { getIdToken, presentation: "sheet" } });
  return queue;
}
async function owningTab() {
  const queue = tabQueue();
  await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
  return queue;
}
const tabs: VideoTransferQueue[] = [];

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  installTestLockManager();
  vi.mocked(startVideoUpload).mockImplementation(async (_token, _source, file) => ({
    success: true,
    upload: { ...session, sessionId: file.name },
  }));
  vi.mocked(findVideoUploadSession).mockImplementation(async (_token, _source, file) => ({
    success: true,
    upload: { ...session, sessionId: file.name },
  }));
  vi.mocked(transferVideo).mockImplementation(({ signal }) => pausedOnAbort(signal));
  vi.mocked(cancelVideoUpload).mockResolvedValue({ success: true, canceled: true });
});

afterEach(() => {
  for (const tab of tabs.splice(0)) tab.stop();
  resetUploadBatches();
});

describe("video transfer queue lock handoff", () => {
  it("releases ownership after canceling a start that was waiting for a response", async () => {
    vi.mocked(startVideoUpload).mockImplementationOnce((_token, _source, _file, _metadata, options) =>
      pausedOnAbort(options?.signal),
    );
    const first = await owningTab();
    first.addFiles([new File(["data"], "uncertain.mp4", { type: "video/mp4", lastModified: 42 })]);
    first.resume(first.getSnapshot().transfers[0]!);
    await waitFor(() => expect(startVideoUpload).toHaveBeenCalledOnce());
    first.startCancel(first.getSnapshot().transfers[0]!);
    await waitFor(() => expect(findVideoUploadSession).toHaveBeenCalledOnce());
    expect(startVideoUpload).toHaveBeenCalledOnce();
    // The recovery asks for the same start request, so the server finds the session it began.
    expect(vi.mocked(startVideoUpload).mock.calls[0]![4]?.requestId).toBe(
      vi.mocked(findVideoUploadSession).mock.calls[0]![4]?.requestId,
    );
    await waitFor(() => expect(first.getSnapshot().transfers).toEqual([]));
    first.stop();

    const second = tabQueue();
    tabs.push(second);
    await waitFor(() => expect(second.getSnapshot().ownsQueue).toBe(true));
  });

  it("keeps the old tab lock until an aborted start is recovered and canceled", async () => {
    vi.mocked(startVideoUpload).mockImplementationOnce((_token, _source, _file, _metadata, options) =>
      pausedOnAbort(options?.signal),
    );
    let resolveCancel!: (value: Awaited<ReturnType<typeof cancelVideoUpload>>) => void;
    vi.mocked(cancelVideoUpload).mockReturnValue(new Promise((resolve) => (resolveCancel = resolve)));
    const oldTab = await owningTab();
    oldTab.addFiles([new File(["data"], "stalled.mp4", { type: "video/mp4", lastModified: 42 })]);
    oldTab.resume(oldTab.getSnapshot().transfers[0]!);
    await waitFor(() => expect(startVideoUpload).toHaveBeenCalledOnce());
    oldTab.startCancel(oldTab.getSnapshot().transfers[0]!);
    oldTab.stop();

    const second = tabQueue();
    tabs.push(second);
    await waitFor(() => expect(cancelVideoUpload).toHaveBeenCalledOnce());
    expect(second.getSnapshot().ownsQueue).toBe(false);
    expect(vi.mocked(startVideoUpload).mock.calls[0]![4]?.requestId).toBe(
      vi.mocked(findVideoUploadSession).mock.calls[0]![4]?.requestId,
    );
    resolveCancel({ success: true, canceled: true });
    await waitFor(() => expect(second.getSnapshot().ownsQueue).toBe(true));
    expect(second.getSnapshot().transfers).toEqual([]);
  });

  it("keeps ownership until a delayed start and cancellation drain after the old tab closes", async () => {
    let resolveStart!: (value: Awaited<ReturnType<typeof startVideoUpload>>) => void;
    let resolveCancel!: (value: Awaited<ReturnType<typeof cancelVideoUpload>>) => void;
    vi.mocked(startVideoUpload).mockReturnValue(new Promise((resolve) => (resolveStart = resolve)));
    vi.mocked(transferVideo).mockImplementation(({ signal }) =>
      signal.aborted ? Promise.reject(new DOMException("Paused", "AbortError")) : pausedOnAbort(signal),
    );
    vi.mocked(cancelVideoUpload).mockReturnValue(new Promise((resolve) => (resolveCancel = resolve)));

    const oldTab = await owningTab();
    oldTab.addFiles([new File(["data"], "delayed.mp4", { type: "video/mp4", lastModified: 42 })]);
    oldTab.resume(oldTab.getSnapshot().transfers[0]!);
    await waitFor(() => expect(startVideoUpload).toHaveBeenCalledOnce());
    oldTab.startCancel(oldTab.getSnapshot().transfers[0]!);
    oldTab.stop();

    const second = tabQueue();
    tabs.push(second);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(second.getSnapshot().ownsQueue).toBe(false);
    resolveStart({ success: true, upload: session });
    await waitFor(() => expect(cancelVideoUpload).toHaveBeenCalledOnce());
    expect(second.getSnapshot().ownsQueue).toBe(false);

    resolveCancel({ success: true, canceled: true });
    await waitFor(() => expect(second.getSnapshot().ownsQueue).toBe(true));
    expect(second.getSnapshot().transfers).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEY)).toBe("[]");
  });
});

describe("video transfer queue batch", () => {
  it("starts a reviewed batch and advances approved files as slots open", async () => {
    let rejectFirst!: (reason: Error) => void;
    vi.mocked(transferVideo).mockImplementation(({ file, signal, onPhase }) => {
      onPhase("uploading");
      if (file.name === "one.mp4") return new Promise((_resolve, reject) => (rejectFirst = reject));
      return pausedOnAbort(signal);
    });
    const onTransferStarted = vi.fn();
    const queue = new VideoTransferQueue("staff", "video-library");
    queue.attach({ current: { getIdToken, presentation: "sheet", onTransferStarted } });
    tabs.push(queue);
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    queue.addFiles(
      ["one.mp4", "two.mp4", "three.mp4"].map(
        (name) => new File(["data"], name, { type: "video/mp4", lastModified: 42 }),
      ),
    );

    queue.startPreparedBatch();

    // Two transfers run at once; the third waits for a slot.
    await waitFor(() => expect(transferVideo).toHaveBeenCalledTimes(2));
    expect(onTransferStarted).toHaveBeenCalledOnce();
    expect(vi.mocked(startVideoUpload).mock.calls.map((call) => call[2].name)).toEqual(["one.mp4", "two.mp4"]);
    await act(async () => rejectFirst(new Error("First transfer stopped")));
    await waitFor(() => expect(transferVideo).toHaveBeenCalledTimes(3));
    expect(onTransferStarted).toHaveBeenCalledOnce();
    expect(vi.mocked(startVideoUpload).mock.calls.map((call) => call[2].name)).toEqual([
      "one.mp4",
      "two.mp4",
      "three.mp4",
    ]);
    expect(queue.getSnapshot().active).toHaveLength(2);
  });
});

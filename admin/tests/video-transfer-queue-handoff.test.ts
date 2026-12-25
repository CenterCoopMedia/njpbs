import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError, RequestNotDispatchedError } from "../src/lib/functions";
import { resetUploadBatches } from "../src/lib/upload-batch-store";
import { VideoTransferQueue } from "../src/lib/video-transfer-store";
import {
  cancelVideoUpload,
  reportVideoUploadStopped,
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
  reportVideoUploadStopped: vi.fn(),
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

// Ported from the deleted VideoUploadPanel suite: a start that never reached the server can start
// again as new, while a start whose result is unknown keeps its request so a retry or a cancel
// recovers the session it may have made.
describe("video transfer queue uncertain starts", () => {
  const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as Record<string, unknown>[];
  const file = (name: string) => new File(["data"], name, { type: "video/mp4", lastModified: 42 });
  const row = (queue: VideoTransferQueue, name: string) =>
    queue.getSnapshot().transfers.find((transfer) => transfer.name === name)!;

  it("clears a prior start failure when the reviewed row waits for a slot", async () => {
    vi.mocked(startVideoUpload).mockRejectedValueOnce(
      new RequestNotDispatchedError(new Error("Account-request protection is not configured")),
    );
    const queue = await owningTab();
    tabs.push(queue);
    queue.addFiles(["failed.mp4", "one.mp4", "two.mp4"].map(file));
    queue.resume(row(queue, "failed.mp4"));
    await waitFor(() =>
      expect(queue.getSnapshot().states[row(queue, "failed.mp4").id]?.error).toBe(
        "Account-request protection is not configured",
      ),
    );
    // The request never left, so the row is a new start again.
    expect(saved().find((item) => item.name === "failed.mp4")).toEqual(
      expect.objectContaining({ startRequested: false }),
    );
    queue.resume(row(queue, "one.mp4"));
    queue.resume(row(queue, "two.mp4"));
    await waitFor(() => expect(transferVideo).toHaveBeenCalledTimes(2));

    queue.resume(row(queue, "failed.mp4"));

    await waitFor(() => expect(row(queue, "failed.mp4").queued).toBe(true));
    expect(queue.getSnapshot().states[row(queue, "failed.mp4").id]?.error).toBeUndefined();
    expect(startVideoUpload).toHaveBeenCalledTimes(3);
  });

  it("keeps an uncertain start when a later try of the same run is refused", async () => {
    vi.mocked(startVideoUpload).mockImplementationOnce(async (_token, _source, _file, _metadata, options) => {
      options!.onWait!("The connection failed. Trying again.", new TypeError("The first answer was lost"));
      throw new HttpError(403, "You cannot upload videos.");
    });
    const queue = await owningTab();
    tabs.push(queue);
    queue.addFiles([file("uncertain.mp4")]);
    const id = row(queue, "uncertain.mp4").id;
    queue.updateDraft(id, { name: "Uncertain interview" });
    queue.resume(row(queue, "uncertain.mp4"));
    await waitFor(() => expect(queue.getSnapshot().states[id]?.error).toBe("You cannot upload videos."));
    expect(saved()).toEqual([expect.objectContaining({ name: "uncertain.mp4", startRequested: true })]);
  });

  it("keeps an uncertain start when a retry fails before request dispatch", async () => {
    vi.mocked(startVideoUpload)
      .mockRejectedValueOnce(new Error("The first start result is unknown"))
      .mockRejectedValueOnce(new RequestNotDispatchedError(new Error("App Check retry failed")));
    const queue = await owningTab();
    tabs.push(queue);
    queue.addFiles([file("uncertain.mp4")]);
    const id = row(queue, "uncertain.mp4").id;
    queue.updateDraft(id, { name: "Uncertain interview" });
    queue.resume(row(queue, "uncertain.mp4"));
    await waitFor(() => expect(queue.getSnapshot().states[id]?.error).toBe("The first start result is unknown"));
    queue.resume(row(queue, "uncertain.mp4"));
    await waitFor(() => expect(queue.getSnapshot().states[id]?.error).toBe("App Check retry failed"));
    // The first request may have made a session, so the saved row keeps its start.
    expect(saved()).toEqual([expect.objectContaining({ name: "uncertain.mp4", startRequested: true })]);

    queue.startCancel(row(queue, "uncertain.mp4"));
    await waitFor(() => expect(queue.getSnapshot().transfers).toEqual([]));
    // The cancel looks the session up; it is not another start.
    expect(startVideoUpload).toHaveBeenCalledTimes(2);
    expect(vi.mocked(startVideoUpload).mock.calls.map((call) => call[3])).toEqual(
      Array.from({ length: 2 }, () => ({ name: "Uncertain interview", rightsStatus: "pending" })),
    );
    expect(findVideoUploadSession).toHaveBeenCalledWith(
      expect.any(Function),
      "video-library",
      expect.anything(),
      { name: "Uncertain interview", rightsStatus: "pending" },
      expect.anything(),
    );
    expect(cancelVideoUpload).toHaveBeenCalledOnce();
  });
});

describe("a stopped transfer", () => {
  it("is reported when it fails, and not when the person pauses it", async () => {
    const queue = await owningTab();
    tabs.push(queue);
    queue.addFiles([new File(["data"], "harbor.mp4", { type: "video/mp4", lastModified: 42 })]);
    queue.resume(queue.getSnapshot().transfers[0]!);
    await waitFor(() => expect(transferVideo).toHaveBeenCalledOnce());
    queue.pause(queue.getSnapshot().transfers[0]!.id);
    await waitFor(() => expect(queue.hasRunningTransfer()).toBe(false));
    expect(reportVideoUploadStopped).not.toHaveBeenCalled();

    // The report carries the newest version that this transfer saw.
    vi.mocked(transferVideo).mockImplementationOnce(async ({ onSession }) => {
      onSession?.({ ...session, sessionId: "harbor.mp4", version: 7 } as never);
      throw new Error("The network connection was lost");
    });
    queue.resume(queue.getSnapshot().transfers[0]!);
    await waitFor(() => expect(reportVideoUploadStopped).toHaveBeenCalledOnce());
    expect(vi.mocked(reportVideoUploadStopped).mock.calls[0]).toEqual([
      expect.any(Function),
      "video-library",
      expect.objectContaining({ sessionId: "harbor.mp4", version: 7 }),
    ]);
  });
});

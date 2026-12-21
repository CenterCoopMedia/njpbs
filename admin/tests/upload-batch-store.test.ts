import { describe, expect, it, vi } from "vitest";
import {
  attachUploadOwner,
  cancelQueuedUpload,
  clearUploadRow,
  closeRoutedLibrary,
  closedUploadFinished,
  closedUploadsWaiting,
  hasActiveUploads,
  hasUnsavedUploadWork,
  keepFailedUpload,
  markClosedUploadHandled,
  markClosedUploadsHandled,
  newUploadOwner,
  publishUploadQueue,
  resetUploadBatches,
  routedLibraryDraftStore,
  routedLibraryFiles,
  sendKeptUploadAgain,
  setRoutedLibraryFiles,
  setUploadBatchRunning,
  setUploadController,
  stopUploadOwner,
  updateUploadRow,
  uploadBatchRows,
  uploadOwnerMounted,
} from "../src/lib/upload-batch-store";
import { routeChosenFiles, uploadRouterSnapshot } from "../src/lib/upload-router";

function queue(...statuses: ("pending" | "uploading" | "succeeded" | "failed")[]) {
  return statuses.map((status, index) => ({ id: `item-${index}`, name: `file-${index}.jpg`, status, asset: null }));
}

describe("upload batch store", () => {
  it("keeps a file whose add to its collection failed after the form replaced its files", () => {
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    publishUploadQueue(owner, queue("succeeded"));
    const { id } = uploadBatchRows()[0];
    const failed = { collection: { id: "c", name: "Election night" }, state: "failed", error: "Offline.", retry: () => {} } as const;
    updateUploadRow(owner, id, { placement: failed });
    publishUploadQueue(owner, []);
    detach();
    expect(uploadBatchRows()).toEqual([expect.objectContaining({ id, placement: failed })]);
    expect(hasUnsavedUploadWork()).toBe(true);
  });

  it("keeps a running batch after its form closes and cancels what the batch never reached", () => {
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    publishUploadQueue(owner, queue("succeeded", "uploading", "pending"));
    setUploadBatchRunning(owner, true);
    detach();

    expect(uploadOwnerMounted(owner)).toBe(false);
    expect(uploadBatchRows().map((row) => row.status)).toEqual(["succeeded", "uploading", "pending"]);
    expect(hasActiveUploads()).toBe(true);

    updateUploadRow(owner, "item-1", { status: "failed", message: "The upload was canceled." });
    setUploadBatchRunning(owner, false);
    expect(uploadBatchRows().map((row) => row.status)).toEqual(["succeeded", "failed", "cancelled"]);
    expect(hasActiveUploads()).toBe(false);
  });

  it("drops a closed form's rows when nothing is in flight", () => {
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    publishUploadQueue(owner, queue("succeeded", "pending"));
    detach();
    expect(uploadBatchRows()).toEqual([]);
  });

  it("keeps a single upload in flight but drops files that were never started", () => {
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    publishUploadQueue(owner, queue("uploading", "pending"));
    detach();
    expect(uploadBatchRows().map((row) => row.id)).toEqual(["item-0"]);
    expect(hasActiveUploads()).toBe(true);
  });

  it("stops the owner's current upload and clears only finished rows", () => {
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    publishUploadQueue(owner, queue("succeeded", "uploading"));
    const controller = new AbortController();
    setUploadController(owner, controller);
    detach();

    clearUploadRow(owner, "item-1");
    expect(uploadBatchRows()).toHaveLength(2);
    stopUploadOwner(owner);
    expect(controller.signal.aborted).toBe(true);
    clearUploadRow(owner, "item-0");
    expect(uploadBatchRows().map((row) => row.id)).toEqual(["item-1"]);
  });

  it("aborts every upload when the account changes", () => {
    const owner = newUploadOwner();
    attachUploadOwner(owner);
    publishUploadQueue(owner, queue("uploading"));
    const controller = new AbortController();
    setUploadController(owner, controller);
    resetUploadBatches();
    expect(controller.signal.aborted).toBe(true);
    expect(uploadBatchRows()).toEqual([]);
    expect(hasActiveUploads()).toBe(false);
  });

  it("holds routed files and the form's draft until staff close the routed form", () => {
    const files = [new File(["image"], "routed.png", { type: "image/png" })];
    setRoutedLibraryFiles(files);
    expect(hasUnsavedUploadWork()).toBe(true);

    routedLibraryDraftStore.claim();
    expect(hasUnsavedUploadWork()).toBe(false);
    routedLibraryDraftStore.release({ license: "Owned" });
    expect(hasUnsavedUploadWork()).toBe(true);
    expect(routedLibraryDraftStore.peek()).toEqual({ license: "Owned" });

    routedLibraryDraftStore.claim();
    expect(routedLibraryDraftStore.peek()).toBeUndefined();
    expect(routedLibraryFiles()).toEqual(files);
    closeRoutedLibrary();
    expect(routedLibraryFiles()).toBeNull();
    expect(hasUnsavedUploadWork()).toBe(false);
  });

  it("adds routed files to earlier ones no form has taken yet", () => {
    const first = new File(["a"], "first.png", { type: "image/png" });
    const second = new File(["b"], "second.png", { type: "image/png" });
    setRoutedLibraryFiles([first]);
    setRoutedLibraryFiles([second]);
    expect(routedLibraryFiles()).toEqual([first, second]);

    routedLibraryDraftStore.claim();
    const third = new File(["c"], "third.png", { type: "image/png" });
    setRoutedLibraryFiles([third]);
    expect(routedLibraryFiles()).toEqual([third]);
    // The open form applied the third file, so the next group does not send it again.
    const fourth = new File(["d"], "fourth.png", { type: "image/png" });
    setRoutedLibraryFiles([fourth]);
    expect(routedLibraryFiles()).toEqual([fourth]);
    expect(hasUnsavedUploadWork()).toBe(false);
  });

  it("records an upload that finishes after its form closed until a list handles it", () => {
    const owner = newUploadOwner();
    const detach = attachUploadOwner(owner);
    publishUploadQueue(owner, queue("uploading", "uploading"));
    updateUploadRow(owner, "item-0", { status: "succeeded" });
    expect(closedUploadsWaiting()).toBe(false);
    detach();
    updateUploadRow(owner, "item-1", { status: "succeeded" });
    expect(closedUploadsWaiting()).toBe(true);
    markClosedUploadsHandled();
    expect(closedUploadsWaiting()).toBe(false);
    // A host that follows its own forms sees only its owners, until it handles them.
    expect(closedUploadFinished([owner])).toBe(true);
    expect(closedUploadFinished([newUploadOwner()])).toBe(false);
    markClosedUploadHandled(owner);
    expect(closedUploadFinished([owner])).toBe(false);
  });

  it("ends a routed session when its form closes clean, unless the form opens again at once", async () => {
    routeChosenFiles([new File(["image"], "routed.png", { type: "image/png" })]);
    expect(uploadRouterSnapshot().library.map((file) => file.name)).toEqual(["routed.png"]);
    setRoutedLibraryFiles(uploadRouterSnapshot().library);
    routedLibraryDraftStore.claim();

    routedLibraryDraftStore.release(null);
    routedLibraryDraftStore.claim();
    await Promise.resolve();
    expect(routedLibraryFiles()).not.toBeNull();

    routedLibraryDraftStore.release(null);
    await Promise.resolve();
    expect(routedLibraryFiles()).toBeNull();
    expect(uploadRouterSnapshot().library).toEqual([]);
  });

  it("sends another batch's file when a canceled retry was waiting for its own batch", async () => {
    const closedBatch = (statuses: Parameters<typeof queue>[0][], running: boolean) => {
      const owner = newUploadOwner();
      const detach = attachUploadOwner(owner);
      publishUploadQueue(owner, queue(...statuses));
      setUploadBatchRunning(owner, running);
      detach();
      return owner;
    };
    const send = vi.fn(async () => undefined);
    const file = new File(["image"], "file.jpg", { type: "image/jpeg" });
    const running = closedBatch(["failed", "uploading"], true);
    keepFailedUpload(running, "item-0", file, {}, send);
    const ended = closedBatch(["failed", "uploading"], false);
    updateUploadRow(ended, "item-1", { status: "succeeded" });
    const other = vi.fn(async () => undefined);
    keepFailedUpload(ended, "item-0", file, {}, other);

    sendKeptUploadAgain(running, "item-0");
    sendKeptUploadAgain(ended, "item-0");
    await Promise.resolve();
    expect(other).not.toHaveBeenCalled();
    cancelQueuedUpload(running, "item-0");
    await vi.waitFor(() => expect(other).toHaveBeenCalledOnce());
    expect(send).not.toHaveBeenCalled();
  });
});

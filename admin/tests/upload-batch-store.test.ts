import { describe, expect, it } from "vitest";
import {
  attachUploadOwner,
  clearUploadRow,
  hasActiveUploads,
  newUploadOwner,
  publishUploadQueue,
  resetUploadBatches,
  setUploadBatchRunning,
  setUploadController,
  stopUploadOwner,
  updateUploadRow,
  uploadBatchRows,
  uploadOwnerMounted,
} from "../src/lib/upload-batch-store";

function queue(...statuses: ("pending" | "uploading" | "succeeded" | "failed")[]) {
  return statuses.map((status, index) => ({ id: `item-${index}`, name: `file-${index}.jpg`, status, asset: null }));
}

describe("upload batch store", () => {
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
});

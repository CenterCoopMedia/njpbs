import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../src/lib/functions";
import { binnedDuplicate, uploadMediaReusingDuplicates } from "../src/lib/media-upload";

const mocks = vi.hoisted(() => ({
  cmsUploadMedia: vi.fn(),
  cmsListMedia: vi.fn(),
}));

vi.mock("../src/lib/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/functions")>()),
  cmsUploadMedia: mocks.cmsUploadMedia,
  cmsListMedia: mocks.cmsListMedia,
}));

afterEach(() => vi.resetAllMocks());

describe("uploadMediaReusingDuplicates", () => {
  it("names the recycle bin when the matching file is absent from the active library", async () => {
    const refusal = new HttpError(409, "This file is already in the media library", { duplicateAssetId: "binned" });
    const send = (name: string, type: string) =>
      uploadMediaReusingDuplicates("token", new File(["same"], name, { type }), { category: "news" }, new AbortController().signal).catch((error: unknown) => error);
    mocks.cmsUploadMedia.mockRejectedValue(refusal);
    mocks.cmsListMedia.mockResolvedValue({ records: [] });
    const image = await send("copy.png", "image/png");
    expect(image).toMatchObject({ status: 409, message: expect.stringContaining("may be in the recycle bin") });
    expect(binnedDuplicate(image)).toEqual({ show: "images", asset: "binned" });
    expect(binnedDuplicate(await send("copy.wav", "audio/wav"))).toEqual({ show: "audio", asset: "binned" });
    // The recycle bin does not list documents.
    const document = await send("copy.pdf", "application/pdf");
    expect(document).toMatchObject({ message: expect.stringContaining("A deleted PDF cannot be restored.") });
    expect(binnedDuplicate(document)).toBeUndefined();
    // A failed lookup proves nothing, so the server's own answer stays.
    mocks.cmsListMedia.mockRejectedValue(new Error("offline"));
    expect(await send("copy.png", "image/png")).toBe(refusal);
  });
  it("reports a file the server saved before its answer was lost as uploaded, not reused", async () => {
    const file = new File(["same"], "dock.png", { type: "image/png" });
    const asset = { id: "saved", name: "Dock", category: "news", categories: ["news"], tags: ["shore"], credit: "Staff" };
    const send = (credit: string, more = {}) =>
      uploadMediaReusingDuplicates("token", file, { name: "Dock", category: "news", credit, tags: ["shore"], ...more }, new AbortController().signal);
    mocks.cmsUploadMedia.mockRejectedValueOnce(new HttpError(500, "The server could not finish."));
    await expect(send("Staff")).rejects.toThrow("The server could not finish.");
    mocks.cmsUploadMedia.mockRejectedValue(new HttpError(409, "Duplicate media", { duplicateAssetId: "saved" }));
    mocks.cmsListMedia.mockResolvedValue({ records: [asset] });
    expect(await send("Staff")).toEqual({ success: true, asset });
    // Different details were not saved, so staff still hear about it.
    for (const details of [send("Wire"), send("Staff", { categories: ["news", "weather"] }), send("Staff", { metadataUpdateRequested: true })])
      expect(await details).toEqual({ success: true, asset, reusedDuplicate: true });
  });

  it("reports a cancel during the duplicate lookup as a cancel", async () => {
    const controller = new AbortController();
    mocks.cmsUploadMedia.mockRejectedValue(
      new HttpError(409, "Duplicate media", { duplicateAssetId: "existing" }),
    );
    mocks.cmsListMedia.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });

    await expect(
      uploadMediaReusingDuplicates(
        "id-token",
        new File(["same"], "copy.png", { type: "image/png" }),
        { category: "news", license: "NJ PBS owned" },
        controller.signal,
      ),
    ).rejects.toThrow("The upload was canceled.");
  });
});

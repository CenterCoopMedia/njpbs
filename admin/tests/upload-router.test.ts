import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelJpegCopies,
  clearRejectedUploads,
  finishLibraryUpload,
  registerLibraryUpload,
  registerVideoUpload,
  resetUploadRouter,
  routeChosenFiles,
  uploadRouterSnapshot,
} from "../src/lib/upload-router";
import { closeUploadDialog, uploadDialogRequest } from "../src/lib/upload-dialog-store";
import { authorizedMediaUploadCategory } from "../src/lib/media-upload";
import { uploadableSharedVideoSource } from "../src/lib/source-media";
import type { Principal } from "../../packages/content-core/src/rbac";

function file(name: string, type: string) {
  return new File(["x"], name, { type });
}

describe("upload router", () => {
  it("opens the upload dialog and holds library files until the dialog takes them", () => {
    resetUploadRouter();
    closeUploadDialog();
    const seen: string[][] = [];
    routeChosenFiles([file("shore.jpg", "image/jpeg")], { videoSourceId: "spotlight" });
    expect(uploadDialogRequest()).toEqual({ videoSourceId: "spotlight" });
    expect(uploadRouterSnapshot().library.map((item) => item.name)).toEqual(["shore.jpg"]);
    const stop = registerLibraryUpload((files) => {
      seen.push(files.map((item) => item.name));
    });
    expect(seen).toEqual([["shore.jpg"]]);
    expect(uploadRouterSnapshot().library).toEqual([]);
    stop();
    routeChosenFiles([file("later.jpg", "image/jpeg")]);
    expect(uploadRouterSnapshot().library.map((item) => item.name)).toEqual(["later.jpg"]);
    finishLibraryUpload();
    expect(uploadRouterSnapshot().library).toEqual([]);
    closeUploadDialog();
  });

  it("routes a mixed batch and keeps an unsupported file from stopping the others", () => {
    resetUploadRouter();
    const library: string[] = [];
    const video: string[] = [];
    const stopLibrary = registerLibraryUpload((files) => {
      library.push(...files.map((item) => item.name));
    });
    const stopVideo = registerVideoUpload((files) => {
      video.push(...files.map((item) => item.name));
    });
    routeChosenFiles([
      file("shore.jpg", "image/jpeg"),
      file("notes.txt", "text/plain"),
      file("clip.mp4", "video/mp4"),
      file("brief.pdf", "application/pdf"),
    ]);
    expect(library).toEqual(["shore.jpg", "brief.pdf"]);
    expect(video).toEqual(["clip.mp4"]);
    expect(uploadRouterSnapshot().rejected).toEqual(["notes.txt"]);
    expect(uploadRouterSnapshot().library).toEqual([]);
    expect(uploadRouterSnapshot().video).toEqual([]);
    stopLibrary();
    stopVideo();
  });

  it("clears held files and rejection names when the account boundary resets", () => {
    resetUploadRouter();
    routeChosenFiles([file("notes.txt", "text/plain"), file("clip.mp4", "video/mp4")]);
    expect(uploadRouterSnapshot().rejected).toEqual(["notes.txt"]);
    expect(uploadRouterSnapshot().video.map((item) => item.name)).toEqual(["clip.mp4"]);
    clearRejectedUploads();
    expect(uploadRouterSnapshot().rejected).toEqual([]);
    routeChosenFiles([file("other.txt", "text/plain")]);
    resetUploadRouter();
    expect(uploadRouterSnapshot()).toEqual({
      converting: 0,
      library: [],
      video: [],
      rejected: [],
    });
  });
});

describe("routed upload admission", () => {
  const sectionEditor = {
    id: "sam",
    grants: [{ role: "editor", sections: ["news"], registeredMediaSections: ["news"] }],
  } as unknown as Principal;

  it("defaults to General for an area-scoped uploader and skips inactive categories", () => {
    expect(authorizedMediaUploadCategory(sectionEditor, [
      { id: "general", active: true, canUpload: true },
      { id: "news", active: true, canUpload: true },
    ])).toBe("general");
    expect(authorizedMediaUploadCategory(sectionEditor, [
      { id: "general", active: true, canUpload: true },
    ])).toBe("general");
    expect(authorizedMediaUploadCategory(sectionEditor, [
      { id: "general", active: false, canUpload: true },
      { id: "staff-profile", active: true, canUpload: true },
    ])).toBe("staff-profile");
    expect(authorizedMediaUploadCategory({ grants: [{ role: "staff" }] }, [
      { id: "general", active: true, canUpload: true },
    ])).toBe("");
  });

  it("routes video only to an uploadable shared library", () => {
    expect(uploadableSharedVideoSource([
      { id: "archive-originals", canUpload: false },
      { id: "video-library", canUpload: true },
    ])?.id).toBe("video-library");
    expect(uploadableSharedVideoSource([
      { id: "video-library", canUpload: false },
    ])).toBeNull();
    expect(uploadableSharedVideoSource([])).toBeNull();
  });
});

describe("HEIC photos", () => {
  const batch = () => [file("A shore.HEIC", ""), file("pier.jpg", "image/jpeg")];
  const decode = (result: () => Promise<void>) => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:photo", revokeObjectURL: () => {} }));
    HTMLImageElement.prototype.decode = result;
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(30);
    vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(40);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
      done(new Blob(["jpeg"], { type: "image/jpeg" })),
    );
  };
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetUploadRouter();
    closeUploadDialog();
  });

  it("become JPEG copies in their place in the batch when the browser can read them", async () => {
    decode(() => Promise.resolve());
    routeChosenFiles(batch());
    expect(uploadDialogRequest()).not.toBeNull();
    expect(uploadRouterSnapshot().converting).toBe(2);
    await vi.waitFor(() => expect(uploadRouterSnapshot().library).toHaveLength(2));
    expect(uploadRouterSnapshot().library.map(({ name, type }) => [name, type])).toEqual([
      ["A shore.jpg", "image/jpeg"],
      ["pier.jpg", "image/jpeg"],
    ]);
    expect(uploadRouterSnapshot().converting).toBe(0);
  });

  it("are refused by name when the browser cannot read them, and the other files stay", async () => {
    decode(() => Promise.reject(new Error("cannot decode")));
    routeChosenFiles(batch());
    await vi.waitFor(() => expect(uploadRouterSnapshot().rejected).toEqual(["A shore.HEIC"]));
    expect(uploadRouterSnapshot().library.map(({ name }) => name)).toEqual(["pier.jpg"]);
  });

  it("do not come back after staff close the dialog", async () => {
    let finish = () => {};
    decode(() => new Promise((resolve) => (finish = resolve)));
    routeChosenFiles(batch());
    cancelJpegCopies();
    closeUploadDialog();
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(uploadRouterSnapshot()).toMatchObject({ library: [], converting: 0 });
    expect(uploadDialogRequest()).toBeNull();
  });
});

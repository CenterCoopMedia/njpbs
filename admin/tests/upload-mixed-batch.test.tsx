import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import UploadDialog from "../src/components/media/UploadDialog";
import type { MediaCategoryDefinition } from "../src/lib/functions";
import { uploadMediaReusingDuplicates } from "../src/lib/media-upload";
import { startVideoUpload, transferVideo } from "../src/lib/source-media-upload";
import { openUploadDialog, uploadDialogRequest } from "../src/lib/upload-dialog-store";
import { routeChosenFiles } from "../src/lib/upload-router";
import { videoTransferQueue } from "../src/lib/video-transfer-store";
import { installTestLockManager } from "./helpers/web-locks";

const categories = [{ id: "news", label: "News", description: "", order: 1, active: true, reserved: false, canUpload: true }] as MediaCategoryDefinition[];

vi.mock("../src/routes/ShellContext", () => ({
  useShell: () => ({ user: { uid: "staff" }, principal: { uid: "staff", roles: ["admin"] } }),
}));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => ({ getIdToken: async () => "token" }) }));
vi.mock("../src/lib/use-media-categories", () => ({ useMediaCategories: () => ({ state: { status: "ready", categories } }) }));
vi.mock("../src/lib/access", () => ({ canUploadMedia: () => true }));
vi.mock("../src/lib/media-collections", async (original) => ({
  ...(await original<typeof import("../src/lib/media-collections")>()),
  listMediaCollections: vi.fn(async () => ({ success: true, collections: [], nextCursor: null, hasMore: false })),
}));
vi.mock("../src/lib/media-upload", async (original) => ({
  ...(await original<typeof import("../src/lib/media-upload")>()),
  authorizedMediaUploadCategory: () => "news",
  uploadMediaReusingDuplicates: vi.fn(),
}));
vi.mock("../src/lib/source-media-upload", () => ({
  UploadFileMismatchError: class extends Error {}, VideoUploadValidationError: class extends Error {},
  startVideoUpload: vi.fn(), findVideoUploadSession: vi.fn(), transferVideo: vi.fn(), cancelVideoUpload: vi.fn(),
}));

it("runs photos and a video from one batch side by side, and one failing or pausing leaves the other running", async () => {
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  localStorage.clear();
  installTestLockManager();
  vi.mocked(startVideoUpload).mockResolvedValue({ success: true,
    upload: { sessionId: "session", assetId: "asset", partSize: 4, totalParts: 1, expiresAt: "2026-12-04T00:00:00Z", version: 1 } });
  let videoSignal: AbortSignal | undefined;
  vi.mocked(transferVideo).mockImplementation(({ signal, onPhase }) => {
    videoSignal = signal;
    onPhase("uploading");
    return new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError"))); });
  });
  const photos: { signal: AbortSignal; fail: (error: Error) => void }[] = [];
  vi.mocked(uploadMediaReusingDuplicates).mockImplementation((_token, _file, _metadata, signal) =>
    new Promise((_resolve, reject) => { photos.push({ signal: signal!, fail: reject }); }));
  openUploadDialog({ videoSourceId: "video-library" });
  render(<MemoryRouter><UploadDialog request={uploadDialogRequest()!} /></MemoryRouter>);

  act(() => routeChosenFiles([
    new File(["shore"], "shore.png", { type: "image/png" }),
    new File(["harbor"], "harbor.png", { type: "image/png" }),
    new File(["clip"], "clip.mp4", { type: "video/mp4", lastModified: 42 }),
  ]));
  fireEvent.click(await screen.findByRole("button", { name: /Start upload \(3 files\)/ }));
  await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
  await waitFor(() => expect(transferVideo).toHaveBeenCalledOnce());
  expect(vi.mocked(uploadMediaReusingDuplicates).mock.calls[0][1].name).toBe("shore.png");

  await act(async () => { photos[0].fail(new Error("The network dropped.")); });
  expect(videoSignal!.aborted).toBe(false);
  await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledTimes(2));

  const queue = videoTransferQueue("staff", "video-library");
  act(() => queue.pause(queue.getSnapshot().transfers[0].id));
  expect(videoSignal!.aborted).toBe(true);
  expect(photos[1].signal.aborted).toBe(false);
});

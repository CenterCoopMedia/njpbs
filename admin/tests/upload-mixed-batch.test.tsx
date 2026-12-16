import { useEffect, useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { MediaUploadForm } from "../src/components/MediaUploadForm";
import { type MediaUploader } from "../src/components/media/useMediaUploadQueue";
import { VideoUploadPanel } from "../src/components/VideoUploadPanel";
import type { MediaCategoryDefinition } from "../src/lib/functions";
import { startVideoUpload, transferVideo } from "../src/lib/source-media-upload";
import { registerLibraryUpload, routeChosenFiles } from "../src/lib/upload-router";
import { installTestLockManager } from "./helpers/web-locks";

vi.mock("../src/lib/source-media-upload", () => ({
  UploadFileMismatchError: class extends Error {}, VideoUploadValidationError: class extends Error {},
  startVideoUpload: vi.fn(), findVideoUploadSession: vi.fn(), transferVideo: vi.fn(), cancelVideoUpload: vi.fn(),
}));

const categories = [{ id: "news", label: "News", description: "", order: 1, active: true, reserved: false, canUpload: true }] as MediaCategoryDefinition[];
const getIdToken = async () => "token";

function Library({ uploadMedia }: { uploadMedia: MediaUploader }) {
  const [files, setFiles] = useState<readonly File[] | null>(null);
  useEffect(() => registerLibraryUpload(setFiles), []);
  return files ? <MediaUploadForm categories={categories} defaultCategory="news" canUploadCategory={() => true} incomingFiles={files}
    onBatchComplete={() => {}} onCancel={() => {}} onDirtyChange={() => {}} onUploaded={() => {}} uploadMedia={uploadMedia} /> : null;
}

it("runs a photo and a video from one batch side by side, and one failing or pausing leaves the other running", async () => {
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
  const photo: { signal?: AbortSignal; fail?: (error: Error) => void } = {};
  const uploadMedia = vi.fn<MediaUploader>((_file, _metadata, signal) => {
    photo.signal = signal;
    return new Promise((_resolve, reject) => { photo.fail = reject; });
  });
  render(<MemoryRouter>
    <Library uploadMedia={uploadMedia} />
    <VideoUploadPanel sourceId="video-library" userId="staff" getIdToken={getIdToken} onUploaded={() => {}} />
  </MemoryRouter>);
  await waitFor(() => expect(screen.getByRole("button", { name: "Upload media" })).toBeEnabled());

  act(() => routeChosenFiles([
    new File(["shore"], "shore.png", { type: "image/png" }),
    new File(["clip"], "clip.mp4", { type: "video/mp4", lastModified: 42 }),
  ]));
  fireEvent.click(await screen.findByRole("button", { name: "Start upload clip.mp4" }));
  fireEvent.change(screen.getAllByRole("textbox", { name: "License" })[0], { target: { value: "NJ PBS owned" } });
  fireEvent.click(screen.getByRole("button", { name: "Upload" }));
  await waitFor(() => expect(uploadMedia).toHaveBeenCalledOnce());
  await waitFor(() => expect(transferVideo).toHaveBeenCalledOnce());
  expect(uploadMedia.mock.calls[0][0].name).toBe("shore.png");

  await act(async () => { photo.fail!(new Error("The network dropped.")); });
  expect(videoSignal!.aborted).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Retry upload" }));
  await waitFor(() => expect(uploadMedia).toHaveBeenCalledTimes(2));

  fireEvent.click(screen.getByRole("button", { name: "Pause clip.mp4" }));
  await screen.findByRole("button", { name: "Resume clip.mp4" });
  expect(videoSignal!.aborted).toBe(true);
  expect(photo.signal!.aborted).toBe(false);
});

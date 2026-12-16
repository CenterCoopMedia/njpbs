import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import UploadDialog from "../src/components/media/UploadDialog";
import type { MediaCategoryDefinition } from "../src/lib/functions";
import { uploadMediaReusingDuplicates } from "../src/lib/media-upload";
import { startVideoUpload, transferVideo } from "../src/lib/source-media-upload";
import { resetUploadBatches, uploadBatchRows } from "../src/lib/upload-batch-store";
import { closeUploadDialog, openUploadDialog, uploadDialogRequest } from "../src/lib/upload-dialog-store";
import { resetUploadRouter, routeChosenFiles } from "../src/lib/upload-router";
import { installTestLockManager } from "./helpers/web-locks";

const categories = [
  { id: "news", label: "News", description: "", order: 1, active: true, reserved: false, canUpload: true },
] as MediaCategoryDefinition[];

vi.mock("../src/routes/ShellContext", () => ({
  useShell: () => ({ user: { uid: "staff" }, principal: { uid: "staff", roles: ["admin"] } }),
}));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => ({ getIdToken: async () => "token" }) }));
vi.mock("../src/lib/use-media-categories", () => ({
  useMediaCategories: () => ({ state: { status: "ready", categories } }),
}));
vi.mock("../src/lib/access", () => ({ canUploadMedia: () => true }));
vi.mock("../src/lib/media-collections", () => ({
  listMediaCollections: vi.fn(async () => ({ success: true, collections: [], nextCursor: null, hasMore: false })),
}));
vi.mock("../src/lib/media-upload", async (original) => ({
  ...(await original<typeof import("../src/lib/media-upload")>()),
  authorizedMediaUploadCategory: () => "news",
  uploadMediaReusingDuplicates: vi.fn(),
}));
vi.mock("../src/lib/source-media-upload", () => ({
  UploadFileMismatchError: class extends Error {},
  VideoUploadValidationError: class extends Error {},
  startVideoUpload: vi.fn(),
  findVideoUploadSession: vi.fn(),
  transferVideo: vi.fn(),
  cancelVideoUpload: vi.fn(async () => ({ success: true, canceled: true })),
}));

const image = () => new File(["shore"], "shore.png", { type: "image/png" });
const video = () => new File(["clip"], "clip.mp4", { type: "video/mp4", lastModified: 42 });
const emptyVideo = () => new File([], "empty-clip.mp4", { type: "video/mp4" });

function renderDialog() {
  openUploadDialog({ videoSourceId: "video-library" });
  render(
    <MemoryRouter>
      <UploadDialog request={uploadDialogRequest()!} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  installTestLockManager();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.mocked(startVideoUpload).mockResolvedValue({
    success: true,
    upload: { sessionId: "session", assetId: "asset", partSize: 4, totalParts: 1, expiresAt: "2026-12-30T00:00:00Z", version: 1 },
  });
  vi.mocked(transferVideo).mockImplementation(({ signal, onPhase }) => {
    onPhase("uploading");
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError")));
    });
  });
  vi.mocked(uploadMediaReusingDuplicates).mockImplementation(() => new Promise(() => {}));
});

afterEach(() => {
  cleanup();
  closeUploadDialog();
  resetUploadRouter();
  resetUploadBatches();
  vi.clearAllMocks();
});

describe("upload dialog", () => {
  it("lists an image and a video with where each goes, flags an empty file, and starts both once", async () => {
    renderDialog();
    act(() => routeChosenFiles([image(), video(), emptyVideo()]));
    const list = within(await screen.findByRole("list", { name: "Files to upload" }));
    expect(await list.findByText(/Video · .* · goes to Videos/)).toBeVisible();
    expect(list.getByText(/Image · .* · goes to Images/)).toBeVisible();
    expect(
      await list.findByText("This file is empty (0 bytes). Export it again from the source, then add it."),
    ).toBeVisible();
    expect(screen.getByText("2 files ready · 1 needs attention")).toBeVisible();
    // More than one file: the batch details fold away.
    expect(screen.getByText("Same details for every file", { selector: "summary" })).toBeVisible();

    const start = screen.getByRole("button", { name: /Start upload \(2 files\)/ });
    fireEvent.click(start);
    fireEvent.click(start);
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
    await waitFor(() => expect(transferVideo).toHaveBeenCalledOnce());
    // The dialog closes once the uploads run; progress moves to the shell tray.
    await waitFor(() => expect(uploadDialogRequest()).toBeNull());
    expect(uploadBatchRows()).toEqual([expect.objectContaining({ name: "shore.png", status: "uploading" })]);
  });

  it("shows the selected file's details and keeps them per file", async () => {
    renderDialog();
    act(() => routeChosenFiles([image(), video()]));
    fireEvent.click(await screen.findByRole("button", { name: /^shore\.png/ }));
    const titleOf = (name: string) =>
      within(screen.getByRole("group", { name: `Details for ${name}` })).getByRole("textbox", { name: "Title" });
    fireEvent.change(titleOf("shore.png"), { target: { value: "Shore at dawn" } });
    fireEvent.click(screen.getByRole("button", { name: /^clip\.mp4/ }));
    expect(screen.getByRole("heading", { name: "clip.mp4" })).toBeVisible();
    expect(titleOf("clip.mp4")).toHaveValue("clip");
    fireEvent.click(screen.getByRole("button", { name: /^shore\.png/ }));
    expect(titleOf("shore.png")).toHaveValue("Shore at dawn");
  });

  it("asks before Cancel discards files that are not uploaded", async () => {
    renderDialog();
    act(() => routeChosenFiles([image()]));
    await screen.findByRole("button", { name: /^shore\.png/ });
    // One file: no batch details.
    expect(screen.queryByText("Same details for every file", { selector: "summary" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(uploadDialogRequest()).not.toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Discard files" }));
    expect(uploadDialogRequest()).toBeNull();
    expect(uploadMediaReusingDuplicates).not.toHaveBeenCalled();
  });

  it("closes without a prompt when nothing was added", async () => {
    renderDialog();
    await screen.findByText("Choose files to add their details.");
    expect(screen.getByRole("button", { name: /Start upload/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(uploadDialogRequest()).toBeNull();
  });
});

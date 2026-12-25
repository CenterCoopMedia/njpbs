import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { useSyncExternalStore } from "react";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import UploadDialog, { UploadDialogFrame } from "../src/components/media/UploadDialog";
import { cmsStopUpload, cmsUpdateMediaMetadata, type MediaAssetSummary, type MediaCategoryDefinition } from "../src/lib/functions";
import { pruneKeptUploads } from "../src/lib/upload-file-store";
import { installTestIndexedDb } from "./helpers/indexed-db";
import { iptcJpeg } from "./helpers/jpeg-details";
import { uploadMediaReusingDuplicates } from "../src/lib/media-upload";
import { startVideoUpload, transferVideo } from "../src/lib/source-media-upload";
import {
  closedUploadsWaiting,
  hasUnsavedUploadWork,
  resetUploadBatches,
  subscribeUploadBatches,
  uploadBatchRows,
} from "../src/lib/upload-batch-store";
import {
  closeUploadDialog,
  openUploadDialog,
  subscribeUploadDialog,
  uploadDialogRequest,
} from "../src/lib/upload-dialog-store";
import { resetUploadRouter, routeChosenFiles, uploadRouterSnapshot } from "../src/lib/upload-router";
import { listMediaSources } from "../src/lib/source-media";
import { cancelVideoUpload } from "../src/lib/source-media-upload";
import { videoTransferQueue, videoTransferReceipts } from "../src/lib/video-transfer-store";
import { installTestLockManager } from "./helpers/web-locks";

const categories = [
  { id: "news", label: "News", description: "", order: 1, active: true, reserved: false, canUpload: true },
] as MediaCategoryDefinition[];

vi.mock("../src/routes/ShellContext", () => ({
  useShell: () => ({ user: { uid: "staff" }, principal: { uid: "staff", roles: ["admin"] } }),
}));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => ({ getIdToken: async () => "token" }) }));
const categoryLoad = vi.hoisted(() => ({ failed: false, reload: () => {} }));
vi.mock("../src/lib/use-media-categories", () => ({
  useMediaCategories: () => ({
    state: categoryLoad.failed ? { status: "error", categories: [] } : { status: "ready", categories },
    reload: categoryLoad.reload,
  }),
}));
vi.mock("../src/lib/access", () => ({ canUploadMedia: () => true }));
vi.mock("../src/lib/functions", async (original) => ({
  ...(await original<typeof import("../src/lib/functions")>()),
  cmsUpdateMediaMetadata: vi.fn(),
  cmsStopUpload: vi.fn(async () => ({ success: true, asset: null, canDelete: false })),
}));
vi.mock("../src/lib/source-media", async (original) => ({
  ...(await original<typeof import("../src/lib/source-media")>()),
  listMediaSources: vi.fn(),
}));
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
  UploadFileMismatchError: class extends Error {},
  VideoUploadValidationError: class extends Error {},
  startVideoUpload: vi.fn(),
  findVideoUploadSession: vi.fn(),
  reportVideoUploadStopped: vi.fn(async () => {}),
  transferVideo: vi.fn(),
  cancelVideoUpload: vi.fn(async () => ({ success: true, canceled: true })),
}));

const CALLER_VIDEO_MESSAGE = "Choose an image file. Videos upload from Videos.";
const image = () => new File(["shore"], "shore.png", { type: "image/png" });
const video = (name = "clip.mp4") => new File(["clip"], name, { type: "video/mp4", lastModified: 42 });
const emptyVideo = () => new File([], "empty-clip.mp4", { type: "video/mp4" });
const pdf = () => new File(["%PDF"], "agenda.pdf", { type: "application/pdf" });
const SAVED_TRANSFERS = "boardwalk-video-transfers:staff:video-library";
const savedSession = {
  sessionId: "saved",
  assetId: "asset",
  partSize: 4,
  totalParts: 1,
  expiresAt: "2026-12-30T00:00:00Z",
  version: 1,
};

function renderDialog(request: Parameters<typeof openUploadDialog>[0] = { videoSourceId: "video-library" }) {
  openUploadDialog(request);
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
    upload: {
      sessionId: "session",
      assetId: "asset",
      partSize: 4,
      totalParts: 1,
      expiresAt: "2026-12-30T00:00:00Z",
      version: 1,
    },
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
  categoryLoad.failed = false;
  cleanup();
  closeUploadDialog();
  resetUploadRouter();
  resetUploadBatches();
  vi.clearAllMocks();
});

describe("upload dialog", () => {
  it("takes 50 photos at once and uploads every one", async () => {
    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(async (_token, file) => ({
      success: true,
      asset: { id: file.name, name: file.name, kind: "image" } as MediaAssetSummary,
    }));
    renderDialog();
    act(() => routeChosenFiles(Array.from({ length: 50 }, (_, index) => new File(["x"], `meeting-${index + 1}.png`, { type: "image/png" }))));
    const list = within(await screen.findByRole("list", { name: "Files to upload" }));
    expect(await screen.findByText("50 files ready")).toBeVisible();
    expect(list.getAllByRole("listitem")).toHaveLength(50);

    fireEvent.click(screen.getByRole("button", { name: "Start upload (50 files)" }));
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledTimes(50));
    expect(new Set(vi.mocked(uploadMediaReusingDuplicates).mock.calls.map(([, file]) => file.name)).size).toBe(50);
  });

  it("sends a photo's own place before the shared one, and none for a PDF (#832)", async () => {
    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(async (_token, file) => ({
      success: true,
      asset: { id: file.name, name: file.name, kind: "image" } as MediaAssetSummary,
    }));
    renderDialog();
    act(() =>
      routeChosenFiles([
        image(),
        new File(["b"], "second.png", { type: "image/png" }),
        new File(["%PDF-1.7"], "agenda.pdf", { type: "application/pdf" }),
      ]),
    );
    const own = await screen.findByRole("combobox", { name: "Where it was shot" });
    fireEvent.change(screen.getByRole("combobox", { name: "Where the photos and videos were shot" }), {
      target: { value: "Essex County" },
    });
    expect(own).toHaveAttribute("placeholder", "Essex County");
    fireEvent.change(own, { target: { value: "Newark City, Essex County" } });
    fireEvent.click(screen.getByRole("button", { name: "Start upload (3 files)" }));
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledTimes(3));
    expect(
      vi.mocked(uploadMediaReusingDuplicates).mock.calls.map(([, file, metadata]) => [file.name, metadata.shootLocation]),
    ).toEqual([
      ["shore.png", "Newark City, Essex County"],
      ["second.png", "Essex County"],
      ["agenda.pdf", undefined],
    ]);
  });

  it("starts a photo with the city saved in it, until staff type a place (#832)", async () => {
    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(async (_token, file) => ({
      success: true,
      asset: { id: file.name, name: file.name, kind: "image" } as MediaAssetSummary,
    }));
    renderDialog();
    const newark = { 90: "Newark", 95: "New Jersey" };
    act(() =>
      routeChosenFiles([iptcJpeg(newark, "kept.jpg"), iptcJpeg(newark, "cleared.jpg"), iptcJpeg(newark, "typed.jpg")]),
    );
    const own = () => screen.getByRole("combobox", { name: /^Where it was shot/ });
    const shared = await screen.findByRole("combobox", { name: "Where the photos and videos were shot" });
    await waitFor(() => expect(own()).toHaveValue("Newark City, Essex County"));
    expect(own()).toHaveAccessibleName("Where it was shot (read from the photo)");

    // A place for every file wins over the one in the file, and the file's place returns without it.
    fireEvent.change(shared, { target: { value: "Ocean County" } });
    expect(own()).toHaveValue("");
    expect(own()).toHaveAttribute("placeholder", "Ocean County");
    fireEvent.change(shared, { target: { value: "" } });
    expect(own()).toHaveValue("Newark City, Essex County");

    const list = within(screen.getByRole("list", { name: "Files to upload" }));
    fireEvent.click(list.getByRole("button", { name: /^cleared\.jpg/ }));
    fireEvent.change(own(), { target: { value: "" } });
    fireEvent.click(list.getByRole("button", { name: /^typed\.jpg/ }));
    fireEvent.change(own(), { target: { value: "Cape May City, Cape May County" } });
    expect(own()).toHaveAccessibleName("Where it was shot");

    fireEvent.click(screen.getByRole("button", { name: "Start upload (3 files)" }));
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledTimes(3));
    expect(
      vi.mocked(uploadMediaReusingDuplicates).mock.calls.map(([, file, metadata]) => [file.name, metadata.shootLocation]),
    ).toEqual([
      ["kept.jpg", "Newark City, Essex County"],
      ["cleared.jpg", undefined],
      ["typed.jpg", "Cape May City, Cape May County"],
    ]);
  });

  it("uses a photo's place that arrives after the start, but never over a place that staff cleared (#832)", async () => {
    const slow = (name: string) => {
      const file = iptcJpeg({ 90: "Newark", 95: "New Jersey" }, name);
      const { slice } = file;
      let answer = () => undefined as void;
      const wait = new Promise<void>((resolve) => (answer = resolve));
      Object.defineProperty(file, "slice", {
        value: (...range: [number, number]) => ({ arrayBuffer: () => wait.then(() => slice(...range).arrayBuffer()) }),
      });
      return { file, answer: () => act(async () => answer()) };
    };
    let finishFirst: () => void = () => undefined;
    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(async (_token, file) => {
      if (file.name === "first.png") await new Promise<void>((resolve) => (finishFirst = resolve));
      return { success: true, asset: { id: file.name, name: file.name, kind: "image" } as MediaAssetSummary };
    });
    const late = slow("late.jpg");
    const cleared = slow("cleared.jpg");
    renderDialog();
    act(() => routeChosenFiles([new File(["f"], "first.png", { type: "image/png" }), late.file, cleared.file]));
    const list = within(await screen.findByRole("list", { name: "Files to upload" }));
    fireEvent.click(list.getByRole("button", { name: /^cleared\.jpg/ }));
    const own = screen.getByRole("combobox", { name: "Where it was shot" });
    fireEvent.change(own, { target: { value: "Trenton" } });
    fireEvent.change(own, { target: { value: "" } });
    await cleared.answer();
    expect(own).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "Start upload (3 files)" }));
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
    await late.answer();
    await act(async () => finishFirst());
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledTimes(3));
    expect(
      vi.mocked(uploadMediaReusingDuplicates).mock.calls.map(([, file, metadata]) => [file.name, metadata.shootLocation]),
    ).toEqual([
      ["first.png", undefined],
      ["late.jpg", "Newark City, Essex County"],
      ["cleared.jpg", undefined],
    ]);
  });

  it("lists a refused file in Uploads after the others start", async () => {
    renderDialog();
    act(() => routeChosenFiles([image(), new File([new Uint8Array(26 * 1024 * 1024)], "too-big.png", { type: "image/png" })]));
    fireEvent.click(await screen.findByRole("button", { name: "Start upload (1 file)" }));
    await waitFor(() => expect(uploadDialogRequest()).toBeNull());
    const refused = uploadBatchRows().find((row) => row.name === "too-big.png");
    expect(refused).toMatchObject({ status: "failed", message: expect.stringContaining("25 MB") });
    // The shell unmounts a closed dialog.
    cleanup();
    render(
      <MemoryRouter>
        <ShellUploadTray />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remove too-big.png" }));
    await waitFor(() => expect(uploadBatchRows().map((row) => row.name)).toEqual(["shore.png"]));
  });

  it("does not list a refused file when staff cancel", async () => {
    renderDialog();
    act(() => routeChosenFiles([new File(["x"], "notes.txt", { type: "text/plain" })]));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(uploadDialogRequest()).toBeNull());
    expect(uploadBatchRows()).toEqual([]);
  });

  it("says two refused files need attention", async () => {
    renderDialog();
    act(() => routeChosenFiles([image(), emptyVideo(), new File(["x"], "notes.txt", { type: "text/plain" })]));
    expect(await screen.findByText("1 file ready · 2 need attention")).toBeVisible();
  });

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
    expect(uploadBatchRows()).toEqual([
      expect.objectContaining({ name: "shore.png", status: "uploading" }),
      expect.objectContaining({ name: "empty-clip.mp4", status: "failed" }),
    ]);
  });

  describe("with browser storage", () => {
    let storage: ReturnType<typeof installTestIndexedDb>;
    const stored = () => storage.count("boardwalk-uploads-v1", "files");
    beforeEach(async () => {
      storage = installTestIndexedDb();
      await pruneKeptUploads("ana");
    });
    afterEach(async () => {
      await pruneKeptUploads(null);
      vi.unstubAllGlobals();
    });

    it("keeps a file in the browser while it uploads, and deletes it once it is in the library", async () => {
      let finish: (value: unknown) => void = () => {};
      vi.mocked(uploadMediaReusingDuplicates).mockImplementation(
        () => new Promise((resolve) => (finish = resolve as typeof finish)),
      );
      renderDialog();
      act(() => routeChosenFiles([image()]));
      expect(await screen.findByText(/Image · .* · goes to Images/)).toBeVisible();
      expect(stored()).toBe(0);
      fireEvent.click(screen.getByRole("button", { name: /Start upload \(1 file\)/ }));
      await waitFor(() => expect(stored()).toBe(1));
      await act(async () => finish({ success: true, asset: { id: "a", name: "Shore", kind: "image" } }));
      await waitFor(() => expect(stored()).toBe(0));
    });

    it("deletes a file that failed in the dialog when staff remove it there", async () => {
      vi.mocked(uploadMediaReusingDuplicates).mockRejectedValue(new Error("The upload was interrupted."));
      renderDialog({ caller: { scope: "image", onUploaded: vi.fn() } });
      act(() => routeChosenFiles([image()]));
      fireEvent.click(await screen.findByRole("button", { name: /Start upload \(1 file\)/ }));
      expect((await screen.findAllByText("The upload was interrupted."))[0]).toBeVisible();
      await waitFor(() => expect(stored()).toBe(1));
      fireEvent.click(screen.getByRole("button", { name: "Remove shore.png" }));
      await waitFor(() => expect(stored()).toBe(0));
    });
  });

  it("returns a caller's uploaded image once, closes, and refuses a video", async () => {
    const onUploaded = vi.fn();
    const uploaded = { id: "asset-shore", name: "Shore", kind: "image" };
    let finish: (value: unknown) => void = () => {};
    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve as (value: unknown) => void;
        }),
    );
    renderDialog({ caller: { scope: "image", onUploaded } });
    act(() => routeChosenFiles([image(), video()]));
    const list = within(await screen.findByRole("list", { name: "Files to upload" }));
    expect(await list.findByText(/clip\.mp4/)).toBeVisible();
    const refused = list.getByText(/clip\.mp4/).closest("li")!;
    expect(within(refused).getByText(CALLER_VIDEO_MESSAGE)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /Start upload \(1 file\)/ }));
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
    expect(transferVideo).not.toHaveBeenCalled();
    // A caller's dialog stays open until its batch ends, then hands the assets back once.
    expect(uploadDialogRequest()).not.toBeNull();
    await act(async () => {
      finish({ success: true, asset: uploaded });
    });
    await waitFor(() => expect(uploadDialogRequest()).toBeNull());
    await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    expect(onUploaded).toHaveBeenCalledWith([expect.objectContaining({ id: "asset-shore" })], { reused: [] });
    // The dialog closed by itself, so the Uploads list names the file it refused.
    expect(uploadBatchRows().filter((row) => row.status === "failed")).toEqual([
      expect.objectContaining({ name: "clip.mp4", message: CALLER_VIDEO_MESSAGE }),
    ]);
  });

  it("lists a file that a video picker refused after its video uploads", async () => {
    vi.mocked(transferVideo).mockResolvedValue({ id: "asset", name: "clip.mp4" } as never);
    const onUploaded = vi.fn();
    renderDialog({ videoSourceId: "video-library", caller: { scope: "video", onUploaded } });
    act(() => routeChosenFiles([video(), image()]));
    fireEvent.click(await screen.findByRole("button", { name: "Start upload (1 file)" }));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    expect(uploadDialogRequest()).toBeNull();
    expect(uploadBatchRows()).toEqual([
      expect.objectContaining({ name: "shore.png", status: "failed", message: "Choose a video file." }),
    ]);
  });

  it("shows a caller's video that stopped, and hands it over after Try again", async () => {
    vi.mocked(transferVideo)
      .mockRejectedValueOnce(new Error("The connection failed."))
      .mockResolvedValueOnce({ id: "clip", kind: "video", name: "clip" } as never);
    const onUploaded = vi.fn();
    renderDialog({ videoSourceId: "video-library", caller: { scope: "video", onUploaded } });
    act(() => routeChosenFiles([video()]));
    fireEvent.click(await screen.findByRole("button", { name: "Start upload (1 file)" }));
    const again = await screen.findByRole("button", { name: "Try again for clip.mp4" });
    expect(screen.queryByText(/This closes when the upload finishes/)).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel clip.mp4" })).toBeEnabled();
    await waitFor(() => expect(again).toBeEnabled());
    fireEvent.click(again);
    await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    expect(uploadDialogRequest()).toBeNull();
  });

  it("hands a caller its finished video when staff close the window while another video runs", async () => {
    vi.mocked(transferVideo)
      .mockResolvedValueOnce({ id: "clip", kind: "video", name: "clip" } as never)
      .mockReturnValueOnce(new Promise(() => {}));
    const onUploaded = vi.fn();
    renderDialog({ videoSourceId: "video-library", caller: { scope: "video", onUploaded } });
    act(() => routeChosenFiles([video("clip.mp4"), video("second.mp4")]));
    fireEvent.click(await screen.findByRole("button", { name: "Start upload (2 files)" }));
    await waitFor(() => expect(transferVideo).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("clip.mp4")).toBeNull());
    expect(onUploaded).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onUploaded).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ id: "clip" })], { reused: [] });
    expect(uploadDialogRequest()).toBeNull();
  });

  it("says why a caller's video waits, and takes no step from staff", async () => {
    vi.mocked(transferVideo).mockImplementationOnce(({ onWait }) => {
      onWait!("No internet connection. This upload continues when the connection returns.");
      return new Promise(() => {});
    });
    renderDialog({ videoSourceId: "video-library", caller: { scope: "video", onUploaded: vi.fn() } });
    act(() => routeChosenFiles([video()]));
    fireEvent.click(await screen.findByRole("button", { name: "Start upload (1 file)" }));
    expect(await screen.findByText(/No internet connection\. This upload continues/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Try again for clip.mp4" })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel clip.mp4" })).toBeEnabled();
  });

  it("says files are preparing and holds Start until their queue lists them", async () => {
    // The video queue is not this tab's yet, so the chosen video waits for it.
    const request = installTestLockManager();
    const grant = request.getMockImplementation()!;
    let own = () => {};
    const owned = new Promise<void>((resolve) => (own = resolve));
    request.mockImplementation((name, options, callback) =>
      grant(name, options, async (lock) => {
        await owned;
        return callback(lock);
      }),
    );
    renderDialog();
    act(() => routeChosenFiles([image(), video()]));
    const list = within(await screen.findByRole("list", { name: "Files to upload" }));
    expect(list.getByText("clip.mp4")).toBeVisible();
    expect(await screen.findByText("Preparing 1 file…")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Start upload/ })).toBeDisabled();

    await act(async () => own());
    expect(await screen.findByText("2 files ready")).toBeVisible();
    expect(screen.getByRole("button", { name: /Start upload \(2 files\)/ })).toBeEnabled();
  });

  it("says nothing about another tab while this tab's video lock request is only pending", async () => {
    const request = installTestLockManager();
    const grant = request.getMockImplementation()!;
    let own = () => {};
    const owned = new Promise<void>((resolve) => (own = resolve));
    request.mockImplementation((name, options, callback) =>
      grant(name, options, async (lock) => {
        await owned;
        return callback(lock);
      }),
    );
    renderDialog();
    act(() => routeChosenFiles([image(), video()]));
    expect(await screen.findByText("Preparing 1 file…")).toBeVisible();
    await act(async () => {});
    expect(screen.queryByText(/another Boardwalk tab/)).toBeNull();
    await act(async () => own());
    expect(await screen.findByText("2 files ready")).toBeVisible();
    expect(screen.queryByText(/another Boardwalk tab/)).toBeNull();
  });

  it("says video uploads are open in another tab when another tab holds the video queue", async () => {
    const request = installTestLockManager();
    const grant = request.getMockImplementation()!;
    // Another tab took the queue's lock first and keeps it.
    request.mockImplementationOnce((name, options, callback) => {
      void grant(name, {}, () => new Promise(() => {}));
      return grant(name, options, callback);
    });
    renderDialog();
    act(() => routeChosenFiles([image(), video()]));
    expect(
      await screen.findByText(
        "Video uploads are open in another Boardwalk tab. Videos can be added here when that tab finishes.",
      ),
    ).toBeVisible();
  });

  it("names a video without a title as what holds Start", async () => {
    renderDialog();
    act(() => routeChosenFiles([image(), video()]));
    fireEvent.click(await screen.findByRole("button", { name: /^clip\.mp4/ }));
    fireEvent.change(screen.getByDisplayValue("clip"), { target: { value: "" } });

    expect(await screen.findByText("1 file ready · 1 video needs a title")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Start upload/ })).toBeDisabled();
  });

  it("holds Start for a video whose place is coordinates, until staff correct it (#832)", async () => {
    renderDialog();
    act(() => routeChosenFiles([video()]));
    const place = await screen.findByRole("combobox", { name: "Where it was shot" });
    fireEvent.change(place, { target: { value: "40.7357, -74.1724" } });
    expect(await screen.findByText("0 files ready · 1 video needs a place name")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Start upload/ })).toBeDisabled();
    fireEvent.change(place, { target: { value: "Newark City, Essex County" } });
    const start = await screen.findByRole("button", { name: "Start upload (1 file)" });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(startVideoUpload).toHaveBeenCalledOnce());
    expect(vi.mocked(startVideoUpload).mock.calls[0][3]).toMatchObject({ shootLocation: "Newark City, Essex County" });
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

  it("asks before Cancel drops a batch whose HEIC photos are still being copied", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:photo", revokeObjectURL: () => {} }));
    HTMLImageElement.prototype.decode = () => new Promise(() => {});
    renderDialog();
    await screen.findByRole("button", { name: /Start upload/ });
    act(() => routeChosenFiles([new File(["x"], "pier.heic"), new File(["x"], "shore.jpg", { type: "image/jpeg" })]));
    expect(await screen.findByText("Preparing 2 files…")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard files" }));
    expect(uploadDialogRequest()).toBeNull();
    expect(uploadRouterSnapshot()).toMatchObject({ converting: 0, library: [] });
  });

  it("closes without a prompt when nothing was added", async () => {
    renderDialog();
    await screen.findByText("Choose files to add their details.");
    expect(screen.getByRole("button", { name: /Start upload/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(uploadDialogRequest()).toBeNull();
  });

  it("keeps the dialog open with the error when a file's details fail their check before it uploads", async () => {
    renderDialog();
    act(() => routeChosenFiles([pdf()]));
    const tags = await screen.findByRole("textbox", { name: "Tags" });
    fireEvent.change(tags, { target: { value: Array.from({ length: 21 }, (_, index) => `tag${index}`).join(", ") } });
    fireEvent.click(screen.getByRole("button", { name: /^Start upload \(1 file\)/ }));

    const list = within(screen.getByRole("list", { name: "Files to upload" }));
    expect(await list.findByText("Use 20 tags or fewer.")).toBeVisible();
    expect(uploadDialogRequest()).not.toBeNull();
    expect(uploadMediaReusingDuplicates).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Tags" })).toHaveValue(
      Array.from({ length: 21 }, (_, index) => `tag${index}`).join(", "),
    );

    // Fixing the details makes the file ready again.
    fireEvent.change(screen.getByRole("textbox", { name: "Tags" }), { target: { value: "budget, hearing" } });
    const start = screen.getByRole("button", { name: /^Start upload \(1 file\)/ });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
  });

  it("saves the shared place in a video that has not started, so a reload keeps it (#832)", async () => {
    renderDialog();
    act(() => routeChosenFiles([video(), new File(["b"], "second.mp4", { type: "video/mp4", lastModified: 43 })]));
    const own = await screen.findByRole("combobox", { name: "Where it was shot" });
    const shared = screen.getByRole("combobox", { name: "Where the photos and videos were shot" });
    const saved = () => JSON.parse(localStorage.getItem(SAVED_TRANSFERS) ?? "[]")[0].draft.shootLocation;
    await waitFor(() => expect(shared).toBeEnabled());
    fireEvent.change(shared, { target: { value: "Essex County" } });
    await waitFor(() => expect(saved()).toBe("Essex County"));
    // A place typed for the video itself stays when the shared one changes.
    fireEvent.change(own, { target: { value: "Newark City, Essex County" } });
    fireEvent.change(shared, { target: { value: "Hudson County" } });
    await waitFor(() => expect(own).toHaveValue("Newark City, Essex County"));
    expect(saved()).toBe("Newark City, Essex County");
  });

  it("offers a saved video transfer whose file a reload lost: choose the file again, or cancel it", async () => {
    localStorage.setItem(
      SAVED_TRANSFERS,
      JSON.stringify([
        { id: "kept", name: "kept.mp4", size: 4, lastModified: 42, session: { ...savedSession, sessionId: "kept" } },
        { id: "gone", name: "gone.mp4", size: 4, lastModified: 42, session: { ...savedSession, sessionId: "gone" } },
      ]),
    );
    renderDialog();
    const list = within(await screen.findByRole("list", { name: "Files to upload" }));
    expect(await list.findByText("kept.mp4")).toBeVisible();
    expect(list.getByText("gone.mp4")).toBeVisible();
    const choose = await screen.findByRole("button", { name: "Choose kept.mp4 again to resume" });
    await waitFor(() => expect(choose).toBeEnabled());

    const picked = new File(["data"], "kept.mp4", { type: "video/mp4", lastModified: 42 });
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
      Object.defineProperty(this, "files", { configurable: true, value: [picked] });
      this.dispatchEvent(new Event("change"));
    });
    fireEvent.click(choose);
    click.mockRestore();
    await waitFor(() => expect(transferVideo).toHaveBeenCalledOnce());
    expect(vi.mocked(transferVideo).mock.calls[0]![0].file).toBe(picked);

    fireEvent.click(screen.getByRole("button", { name: "Cancel gone.mp4" }));
    await waitFor(() => expect(list.queryByText("gone.mp4")).not.toBeInTheDocument());
    expect(cancelVideoUpload).toHaveBeenCalledOnce();
    expect(JSON.parse(localStorage.getItem(SAVED_TRANSFERS)!).map((row: { id: string }) => row.id)).toEqual(["kept"]);
  });

  it("leaves a shell receipt for a video that finishes while the dialog is open", async () => {
    const asset = { id: "asset", sourceId: "video-library", name: "clip", viewingCopy: { state: "processing" } };
    vi.mocked(transferVideo).mockResolvedValueOnce(asset as Awaited<ReturnType<typeof transferVideo>>);
    renderDialog();
    act(() => routeChosenFiles([video()]));
    fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));
    // The dialog view stays attached here, as when staff reopen Upload during a transfer.
    await waitFor(() =>
      expect(videoTransferReceipts()).toEqual([expect.objectContaining({ fileName: "clip.mp4", asset })]),
    );
  });

  it("keeps Stop upload working when one file failed its check and the next is uploading", async () => {
    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(
      (_token, _file, _metadata, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener(
            "abort",
            () => reject(new DOMException("The user aborted a request.", "AbortError")),
            { once: true },
          ),
        ),
    );
    renderDialog();
    act(() => routeChosenFiles([pdf(), image()]));
    const tooMany = Array.from({ length: 21 }, (_, index) => `tag${index}`).join(", ");
    fireEvent.click(await screen.findByRole("button", { name: /^agenda\.pdf/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Tags" }), { target: { value: tooMany } });
    fireEvent.click(screen.getByRole("button", { name: /^Start upload \(2 files\)/ }));

    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
    const list = within(screen.getByRole("list", { name: "Files to upload" }));
    expect(list.getByText("Use 20 tags or fewer.")).toBeVisible();
    const stop = screen.getByRole("button", { name: "Stop upload" });
    expect(stop).toBeEnabled();
    fireEvent.click(stop);

    // Both files stay, each with what stopped it, and the dialog can close again.
    await waitFor(() => expect(list.getByText("shore.png").closest("li")).toHaveClass("is-error"));
    expect(list.getByText("Use 20 tags or fewer.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    fireEvent.click(list.getByRole("button", { name: /^agenda\.pdf/ }));
    expect(screen.getByRole("textbox", { name: "Tags" })).toHaveValue(tooMany);
    expect(uploadDialogRequest()).not.toBeNull();
  });

  it("offers Close and Try again when the upload categories cannot load", async () => {
    categoryLoad.failed = true;
    const reload = vi.fn();
    categoryLoad.reload = reload;
    renderDialog();
    expect(await screen.findByText("Uploads could not open")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(uploadDialogRequest()).toBeNull();
  });

  it("reloads the library for an upload that lands while a failed file keeps the dialog open", async () => {
    const asset = { id: "asset-shore", name: "Shore", kind: "image" };
    vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({ success: true, asset } as never);
    renderDialog();
    act(() => routeChosenFiles([pdf(), image()]));
    fireEvent.click(await screen.findByRole("button", { name: /^agenda\.pdf/ }));
    const tooMany = Array.from({ length: 21 }, (_, index) => `tag${index}`).join(", ");
    fireEvent.change(await screen.findByRole("textbox", { name: "Tags" }), { target: { value: tooMany } });
    expect(closedUploadsWaiting()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /^Start upload \(2 files\)/ }));

    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
    // The library behind the dialog gets the same reload signal as after a closed form's upload.
    await waitFor(() => expect(closedUploadsWaiting()).toBe(true));
    expect(uploadDialogRequest()).not.toBeNull();
    const list = within(screen.getByRole("list", { name: "Files to upload" }));
    expect(list.getByText("Use 20 tags or fewer.")).toBeVisible();
  });

  it("returns focus to the Upload control when the control that opened the dialog is gone", () => {
    const upload = document.createElement("button");
    upload.setAttribute("aria-label", "Upload media");
    const review = document.createElement("button");
    review.textContent = "Review details";
    document.body.append(upload, review);
    review.focus();
    const view = render(
      <UploadDialogFrame onCancel={() => {}}>
        <p>Files</p>
      </UploadDialogFrame>,
    );
    // The tray row that opened the dialog leaves when its upload ends.
    review.remove();
    view.unmount();
    expect(upload).toHaveFocus();
    upload.remove();
  });

  it("lets a caller start again after its upload fails and the file is edited", async () => {
    const onUploaded = vi.fn();
    vi.mocked(uploadMediaReusingDuplicates).mockRejectedValueOnce(new Error("The connection dropped."));
    renderDialog({ caller: { scope: "image", onUploaded } });
    act(() => routeChosenFiles([image()]));
    fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));
    const list = within(screen.getByRole("list", { name: "Files to upload" }));
    expect(await list.findByText("The connection dropped.")).toBeVisible();
    expect(uploadDialogRequest()).not.toBeNull();

    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(() => new Promise(() => {}));
    fireEvent.click(list.getByRole("button", { name: /^shore\.png/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Shore at dawn" } });
    const start = screen.getByRole("button", { name: /^Start upload \(1 file\)/ });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledTimes(2));
  });

  it("sends a caller's file again from its row after the connection failed", async () => {
    vi.mocked(uploadMediaReusingDuplicates).mockRejectedValueOnce(new Error("The connection dropped."));
    renderDialog({ caller: { scope: "image", onUploaded: vi.fn() } });
    act(() => routeChosenFiles([image()]));
    fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));
    const again = await screen.findByRole("button", { name: "Try again for shore.png" });
    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(() => new Promise(() => {}));
    fireEvent.click(again);
    fireEvent.click(again);
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Stop upload" })).toBeEnabled();
  });

  it("returns focus to the shell's Uploads tray after Review details from a workspace without Upload", async () => {
    function ShellDialog() {
      const request = useSyncExternalStore(subscribeUploadDialog, uploadDialogRequest);
      return request ? <UploadDialog request={request} /> : null;
    }
    render(
      <MemoryRouter>
        <main tabIndex={-1}>Settings</main>
        <ShellUploadTray />
        <ShellDialog />
      </MemoryRouter>,
    );
    // A video whose details staff have not reviewed waits in the tray, on a workspace with no Upload.
    const queue = videoTransferQueue("staff", "video-library");
    const detach = queue.attach({ current: { getIdToken: async () => "token", presentation: "sheet" } });
    await waitFor(() => expect(queue.getSnapshot().ownsQueue).toBe(true));
    act(() => queue.addFiles([video()]));
    act(detach);
    const review = await screen.findByRole("button", { name: "Review details for clip.mp4" });
    review.focus();
    fireEvent.click(review);

    // The dialog takes the row from the tray; starting closes the dialog and the tray lists it again.
    const start = await screen.findByRole("button", { name: /^Start upload \(1 file\)/ });
    await waitFor(() => expect(start).toBeEnabled());
    expect(review).not.toBeInTheDocument();
    fireEvent.click(start);
    await waitFor(() => expect(uploadDialogRequest()).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Upload progress in the background" })).toHaveFocus(),
    );
  });

  it("lets a caller start again after a stopped batch that left a file pending", async () => {
    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(
      (_token, _file, _metadata, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true }),
        ),
    );
    renderDialog({ caller: { scope: "image", onUploaded: vi.fn() } });
    const dune = new File(["dune"], "dune.png", { type: "image/png" });
    act(() => routeChosenFiles([image(), dune]));
    fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(2 files\)/ }));
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Stop upload" }));

    // The stopped file fails; the batch never reached dune.png, which is still waiting.
    const list = within(screen.getByRole("list", { name: "Files to upload" }));
    await waitFor(() => expect(list.getByText("shore.png").closest("li")).toHaveClass("is-error"));
    fireEvent.click(list.getByRole("button", { name: /^shore\.png/ }));
    const details = screen.getByRole("group", { name: "Details for shore.png" });
    fireEvent.change(within(details).getByRole("textbox", { name: "Title" }), { target: { value: "Shore at dawn" } });
    const start = screen.getByRole("button", { name: /^Start upload \(2 files\)/ });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledTimes(2));
  });

  it("does not use a caller's file that staff stopped after it was saved, and says so", async () => {
    vi.mocked(uploadMediaReusingDuplicates).mockImplementation(
      (_token, _file, _metadata, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true }),
        ),
    );
    vi.mocked(cmsStopUpload).mockResolvedValueOnce({
      success: true,
      asset: { id: "asset-shore", name: "Shore", kind: "image" } as never,
      canDelete: true,
    });
    const onUploaded = vi.fn();
    renderDialog({ caller: { scope: "image", onUploaded } });
    act(() => routeChosenFiles([image()]));
    fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Stop upload" }));

    expect(await screen.findByText(/^Already saved\..*Close this window to open it or move it to the recycle bin\.$/)).toBeVisible();
    expect(uploadDialogRequest()).not.toBeNull();
    await waitFor(() => expect(screen.queryByText("Uploading. This closes when the upload finishes.")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(uploadDialogRequest()).toBeNull());
    // The upload list that stays after the dialog offers both.
    expect(uploadBatchRows().find((row) => row.name === "shore.png")).toMatchObject({
      status: "succeeded",
      asset: { id: "asset-shore" },
      savedBeforeStop: { recycle: expect.any(Function) },
    });
    expect(onUploaded).not.toHaveBeenCalled();
  });

  describe("when the video library lookup fails", () => {
    const LOOKUP_FAILED = "The video library could not be reached. Try again, or remove this video.";
    const videoLibrary = {
      success: true,
      sources: [
        { id: "video-library", label: "Videos", description: "", mediaKind: "video", canBrowse: true, canUpload: true },
      ],
    } as Awaited<ReturnType<typeof listMediaSources>>;

    it("keeps the chosen video, says the lookup failed, and finds the library on Try again", async () => {
      vi.mocked(listMediaSources)
        .mockRejectedValueOnce(new Error("Network unavailable"))
        .mockResolvedValueOnce(videoLibrary);
      renderDialog({});
      act(() => routeChosenFiles([image(), video()]));
      const list = within(await screen.findByRole("list", { name: "Files to upload" }));
      const row = (await list.findByText("clip.mp4")).closest("li")!;
      expect(within(row).getByText(LOOKUP_FAILED)).toBeVisible();
      expect(screen.queryByText("Video uploads are not available to your account.")).not.toBeInTheDocument();
      expect(uploadRouterSnapshot().video.map((file) => file.name)).toEqual(["clip.mp4"]);
      // The image does not wait for the video.
      await waitFor(() => expect(screen.getByRole("button", { name: /^Start upload \(1 file\)/ })).toBeEnabled());

      fireEvent.click(within(row).getByRole("button", { name: "Try again for clip.mp4" }));
      // The video joins the video queue as a file to review.
      await waitFor(() => expect(screen.getByRole("button", { name: /^Start upload \(2 files\)/ })).toBeEnabled());
      expect(list.getByRole("button", { name: /^clip\.mp4/ })).toBeVisible();
      expect(list.queryByText(LOOKUP_FAILED)).not.toBeInTheDocument();
      expect(listMediaSources).toHaveBeenCalledTimes(2);
    });

    function typeDetailsForEveryFile() {
      const panel = within(screen.getByRole("group", { name: "Same details for every file" }));
      fireEvent.change(panel.getByRole("textbox", { name: "Title" }), { target: { value: "Council meeting" } });
      fireEvent.change(panel.getByRole("textbox", { name: "Description" }), { target: { value: "Budget vote" } });
      fireEvent.change(panel.getByRole("combobox", { name: "Where the photos and videos were shot" }), {
        target: { value: "Trenton City, Mercer County" },
      });
      fireEvent.click(panel.getByRole("checkbox", { name: "Request a metadata update for every file" }));
    }

    it("gives the details typed for every file to a video that waited, after the image finished", async () => {
      vi.mocked(listMediaSources)
        .mockRejectedValueOnce(new Error("Network unavailable"))
        .mockResolvedValueOnce(videoLibrary);
      vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({
        success: true,
        asset: { id: "asset-shore", name: "Council meeting", kind: "image" },
        reusedDuplicate: false,
      } as never);
      renderDialog({});
      act(() => routeChosenFiles([image(), video()]));
      const list = within(await screen.findByRole("list", { name: "Files to upload" }));
      expect(await list.findByText(LOOKUP_FAILED)).toBeVisible();
      typeDetailsForEveryFile();
      fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));
      // The image finishes, so the panel leaves with it before Try again.
      await waitFor(() =>
        expect(screen.queryByText("Same details for every file", { selector: "summary" })).not.toBeInTheDocument(),
      );

      expect(vi.mocked(uploadMediaReusingDuplicates).mock.calls[0][2]).toMatchObject({
        shootLocation: "Trenton City, Mercer County",
      });

      fireEvent.click(screen.getByRole("button", { name: "Try again for clip.mp4" }));
      const start = await screen.findByRole("button", { name: /^Start upload \(1 file\)/ });
      await waitFor(() => expect(start).toBeEnabled());
      fireEvent.click(start);
      await waitFor(() => expect(startVideoUpload).toHaveBeenCalledOnce());
      expect(vi.mocked(startVideoUpload).mock.calls[0][3]).toEqual(
        expect.objectContaining({
          name: "Council meeting",
          description: "Budget vote",
          shootLocation: "Trenton City, Mercer County",
          metadataUpdateRequested: true,
        }),
      );
    });

    it("never writes to a video queue another tab owns, and gives the details over when this tab gets it", async () => {
      vi.mocked(listMediaSources)
        .mockRejectedValueOnce(new Error("Network unavailable"))
        .mockResolvedValueOnce(videoLibrary);
      const request = installTestLockManager();
      const grant = request.getMockImplementation()!;
      let finishOtherTab = () => {};
      // Another tab holds the video queue until it finishes.
      void grant(`${SAVED_TRANSFERS}:owner`, {}, () => new Promise<void>((resolve) => (finishOtherTab = resolve)));
      renderDialog({});
      act(() => routeChosenFiles([image(), video()]));
      const list = within(await screen.findByRole("list", { name: "Files to upload" }));
      expect(await list.findByText(LOOKUP_FAILED)).toBeVisible();
      typeDetailsForEveryFile();

      fireEvent.click(list.getByRole("button", { name: "Try again for clip.mp4" }));
      expect(
        await screen.findByText(
          "Video uploads are open in another Boardwalk tab. Videos can be added here when that tab finishes. The details for every file go to them then.",
        ),
      ).toBeVisible();
      const panel = within(screen.getByRole("group", { name: "Same details for every file" }));
      fireEvent.change(panel.getByRole("textbox", { name: "Title" }), { target: { value: "Council meeting, part 1" } });
      const queue = videoTransferQueue("staff", "video-library");
      expect(queue.currentAssignment().name).toBe("");
      expect(localStorage.getItem(SAVED_TRANSFERS)).toBeNull();

      await act(async () => finishOtherTab());
      await waitFor(() =>
        expect(queue.currentAssignment()).toEqual(
          expect.objectContaining({
            name: "Council meeting, part 1",
            description: "Budget vote",
            metadataUpdateRequested: true,
          }),
        ),
      );
    });

    it("lets staff remove the video and start the images without it", async () => {
      vi.mocked(listMediaSources).mockRejectedValueOnce(new Error("Network unavailable"));
      renderDialog({});
      act(() => routeChosenFiles([image(), video()]));
      const list = within(await screen.findByRole("list", { name: "Files to upload" }));
      expect(await list.findByText(LOOKUP_FAILED)).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Remove clip.mp4" }));
      expect(list.queryByText("clip.mp4")).not.toBeInTheDocument();
      expect(uploadRouterSnapshot().video).toEqual([]);
      fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));
      await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
      await waitFor(() => expect(uploadDialogRequest()).toBeNull());
    });

    it("keeps the dialog open after the images start while a video still waits for its library", async () => {
      vi.mocked(listMediaSources).mockRejectedValueOnce(new Error("Network unavailable"));
      renderDialog({});
      act(() => routeChosenFiles([image(), video()]));
      const list = within(await screen.findByRole("list", { name: "Files to upload" }));
      expect(await list.findByText(LOOKUP_FAILED)).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));
      await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
      expect(uploadDialogRequest()).not.toBeNull();
      expect(uploadRouterSnapshot().video.map((file) => file.name)).toEqual(["clip.mp4"]);
    });

    it("counts the kept video as unsaved work, so reload and sign-out warn until it is removed", async () => {
      vi.mocked(listMediaSources).mockRejectedValueOnce(new Error("Network unavailable"));
      const changed = vi.fn();
      const unsubscribe = subscribeUploadBatches(changed);
      renderDialog({});
      act(() => routeChosenFiles([video()]));
      const list = within(await screen.findByRole("list", { name: "Files to upload" }));
      expect(await list.findByText(LOOKUP_FAILED)).toBeVisible();
      expect(hasUnsavedUploadWork()).toBe(true);
      changed.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Remove clip.mp4" }));
      expect(changed).toHaveBeenCalled();
      expect(hasUnsavedUploadWork()).toBe(false);
      unsubscribe();
    });

    it("keeps a finished upload and its warning in the dialog, and in the shell tray after it closes", async () => {
      vi.mocked(listMediaSources).mockRejectedValueOnce(new Error("Network unavailable"));
      vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({
        success: true,
        asset: { id: "asset-shore", name: "Shore", kind: "image" },
        reusedDuplicate: true,
      } as never);
      const warning = 'shore.png is already in the media library as "Shore".';
      render(
        <MemoryRouter>
          <ShellUploadTray />
        </MemoryRouter>,
      );
      openUploadDialog({});
      const dialog = render(
        <MemoryRouter>
          <UploadDialog request={uploadDialogRequest()!} />
        </MemoryRouter>,
      );
      act(() => routeChosenFiles([image(), video()]));
      const list = within(await screen.findByRole("list", { name: "Files to upload" }));
      expect(await list.findByText(LOOKUP_FAILED)).toBeVisible();
      fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));

      // The video keeps the dialog open; the image that finished stays listed with its warning.
      const note = await list.findByText((text) => text.startsWith(warning));
      expect(within(note.closest("li")!).getByText("shore.png")).toBeVisible();
      expect(uploadDialogRequest()).not.toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Remove clip.mp4" }));
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(uploadDialogRequest()).toBeNull());
      dialog.unmount();
      expect(uploadBatchRows()).toEqual([
        expect.objectContaining({ name: "shore.png", status: "succeeded", message: expect.stringContaining(warning) }),
      ]);
      expect(await screen.findByText((text) => text.startsWith(warning))).toBeInTheDocument();
    });
  });

  it("refuses a video in plain words when the browser cannot hold the video queue, and starts the images", async () => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    renderDialog();
    act(() => routeChosenFiles([image(), video()]));
    const list = within(await screen.findByRole("list", { name: "Files to upload" }));
    const row = (await list.findByText("clip.mp4")).closest("li")!;
    expect(
      within(row).getByText(
        "Video uploads are unavailable in this browser. Remove this video, or upload it from another browser.",
      ),
    ).toBeVisible();
    // The ready image does not wait for the video.
    const start = screen.getByRole("button", { name: /^Start upload \(1 file\)/ });
    expect(start).toBeEnabled();
    fireEvent.click(within(row).getByRole("button", { name: "Remove clip.mp4" }));
    expect(list.queryByText("clip.mp4")).not.toBeInTheDocument();
    expect(uploadRouterSnapshot().video).toEqual([]);
    fireEvent.click(start);
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce());
  });

  describe("a caller's uploads", () => {
    const existing = {
      id: "asset-shore",
      name: "Shore",
      kind: "image",
      etag: '"shore.1"',
      credit: null,
      license: null,
      altText: null,
    };
    async function typeDetails() {
      fireEvent.change(await screen.findByRole("textbox", { name: "Credit" }), { target: { value: "Shore desk" } });
      fireEvent.change(screen.getByRole("textbox", { name: "License" }), { target: { value: "NJ PBS owned" } });
      fireEvent.change(screen.getByRole("textbox", { name: "Alt text" }), { target: { value: "Waves at dawn" } });
    }

    it("count as unsaved work, so leaving the page warns", async () => {
      renderDialog({ caller: { scope: "image", onUploaded: vi.fn() } });
      expect(hasUnsavedUploadWork()).toBe(false);
      act(() => routeChosenFiles([image()]));
      await screen.findByRole("button", { name: /^Start upload \(1 file\)/ });
      await waitFor(() => expect(hasUnsavedUploadWork()).toBe(true));
    });

    it("save the typed credit, license and alt text onto a reused asset and tell the caller", async () => {
      const updated = {
        ...existing,
        credit: "Shore desk",
        license: "NJ PBS owned",
        altText: "Waves at dawn",
        etag: '"shore.2"',
      };
      vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({
        success: true,
        asset: existing,
        reusedDuplicate: true,
      } as never);
      vi.mocked(cmsUpdateMediaMetadata).mockResolvedValue({ success: true, changed: true, asset: updated } as never);
      const onUploaded = vi.fn();
      renderDialog({ caller: { scope: "image", onUploaded } });
      act(() => routeChosenFiles([image()]));
      await typeDetails();
      fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));

      await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
      expect(cmsUpdateMediaMetadata).toHaveBeenCalledWith("token", existing, {
        credit: "Shore desk",
        license: "NJ PBS owned",
        altText: "Waves at dawn",
      });
      expect(onUploaded).toHaveBeenCalledWith([updated], {
        reused: [{ assetId: "asset-shore", fileName: "shore.png", savedDetails: true }],
      });
      expect(uploadBatchRows()).toEqual([
        expect.objectContaining({ name: "shore.png", message: expect.stringContaining("were saved to it") }),
      ]);
    });

    it("count a reused asset's details save as unsaved work until it settles", async () => {
      vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({
        success: true,
        asset: existing,
        reusedDuplicate: true,
      } as never);
      let finishSave: (value: unknown) => void = () => undefined;
      vi.mocked(cmsUpdateMediaMetadata).mockReturnValue(new Promise((resolve) => (finishSave = resolve)) as never);
      const onUploaded = vi.fn();
      renderDialog({ caller: { scope: "image", onUploaded } });
      act(() => routeChosenFiles([image()]));
      await typeDetails();
      fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));

      await waitFor(() => expect(cmsUpdateMediaMetadata).toHaveBeenCalledOnce());
      await waitFor(() => expect(uploadDialogRequest()).toBeNull());
      expect(hasUnsavedUploadWork()).toBe(true);
      await act(async () => finishSave({ success: true, changed: true, asset: existing }));
      await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
      expect(hasUnsavedUploadWork()).toBe(false);
    });

    it("say so when the typed details could not be saved onto a reused asset", async () => {
      vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({
        success: true,
        asset: existing,
        reusedDuplicate: true,
      } as never);
      vi.mocked(cmsUpdateMediaMetadata).mockRejectedValue(new Error("The file changed. Reload it."));
      const onUploaded = vi.fn();
      renderDialog({ caller: { scope: "image", onUploaded } });
      act(() => routeChosenFiles([image()]));
      await typeDetails();
      fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(1 file\)/ }));

      await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
      expect(onUploaded).toHaveBeenCalledWith([existing], {
        reused: [{ assetId: "asset-shore", fileName: "shore.png", savedDetails: false }],
      });
      expect(uploadBatchRows()).toEqual([
        expect.objectContaining({ name: "shore.png", message: expect.stringContaining("could not be saved to it") }),
      ]);
    });

    it("save the place typed for every file onto a reused photo that has none (#832)", async () => {
      const placed = { ...existing, id: "asset-placed", kind: "image", shootLocation: "Trenton City, Mercer County" };
      const bare = { ...existing, kind: "image" };
      vi.mocked(uploadMediaReusingDuplicates).mockImplementation(
        async (_token, file) =>
          ({ success: true, asset: file.name === "shore.png" ? bare : placed, reusedDuplicate: true }) as never,
      );
      vi.mocked(cmsUpdateMediaMetadata).mockImplementation(
        async (_token, asset, typed) => ({ success: true, changed: true, asset: { ...asset, ...typed } }) as never,
      );
      const onUploaded = vi.fn();
      renderDialog({ caller: { scope: "image", onUploaded } });
      act(() => routeChosenFiles([image(), new File(["dune"], "dune.png", { type: "image/png" })]));
      fireEvent.change(await screen.findByRole("combobox", { name: "Where the photos and videos were shot" }), {
        target: { value: "Ocean County" },
      });
      fireEvent.click(screen.getByRole("button", { name: /^Start upload \(2 files\)/ }));
      await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
      // A saved place is not replaced by the shared one.
      expect(vi.mocked(cmsUpdateMediaMetadata).mock.calls).toEqual([["token", bare, { shootLocation: "Ocean County" }]]);
    });

    it.each([
      ["keep the reused photo's own place over the one in the file", "Trenton City, Mercer County", "", null],
      ["save the place typed for every file, not the one in the file", null, "Ocean County", "Ocean County"],
      ["fill an empty place from the file", null, "", "Newark City, Essex County"],
    ])("%s (#832)", async (_name, savedPlace, shared, expected) => {
      const reused = { ...existing, kind: "image", shootLocation: savedPlace } as MediaAssetSummary;
      const added = { ...existing, id: "asset-new" };
      vi.mocked(uploadMediaReusingDuplicates).mockImplementation(
        async (_token, file) =>
          (file.name === "photo.jpg"
            ? { success: true, asset: reused, reusedDuplicate: true }
            : { success: true, asset: added }) as never,
      );
      vi.mocked(cmsUpdateMediaMetadata).mockResolvedValue({ success: true, changed: true, asset: reused } as never);
      const onUploaded = vi.fn();
      renderDialog({ caller: { scope: "image", onUploaded } });
      act(() => routeChosenFiles([iptcJpeg({ 90: "Newark", 95: "New Jersey" }), image()]));
      await waitFor(() =>
        expect(screen.getByRole("combobox", { name: /^Where it was shot/ })).toHaveValue("Newark City, Essex County"),
      );
      fireEvent.change(screen.getByRole("combobox", { name: "Where the photos and videos were shot" }), { target: { value: shared } });
      fireEvent.click(screen.getByRole("button", { name: /^Start upload \(2 files\)/ }));
      await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
      expect(vi.mocked(cmsUpdateMediaMetadata).mock.calls.map(([, , typed]) => typed)).toEqual(
        expected ? [{ shootLocation: expected }] : [],
      );
    });

    it("save once per reused asset when two files have the same bytes, the later file's details winning", async () => {
      const updated = { ...existing, credit: "Beach desk", etag: '"shore.2"' };
      vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({
        success: true,
        asset: existing,
        reusedDuplicate: true,
      } as never);
      vi.mocked(cmsUpdateMediaMetadata).mockResolvedValue({ success: true, changed: true, asset: updated } as never);
      const onUploaded = vi.fn();
      renderDialog({ caller: { scope: "image", onUploaded } });
      act(() => routeChosenFiles([image(), new File(["shore"], "shore-copy.png", { type: "image/png" })]));
      const first = within(await screen.findByRole("group", { name: "Details for shore.png" }));
      fireEvent.change(first.getByRole("textbox", { name: "Credit" }), { target: { value: "Shore desk" } });
      fireEvent.click(screen.getByRole("button", { name: /^shore-copy\.png/ }));
      const second = within(await screen.findByRole("group", { name: "Details for shore-copy.png" }));
      fireEvent.change(second.getByRole("textbox", { name: "Credit" }), { target: { value: "Beach desk" } });
      fireEvent.click(screen.getByRole("button", { name: /^Start upload \(2 files\)/ }));

      await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
      expect(cmsUpdateMediaMetadata).toHaveBeenCalledOnce();
      expect(cmsUpdateMediaMetadata).toHaveBeenCalledWith("token", existing, { credit: "Beach desk" });
      expect(onUploaded).toHaveBeenCalledWith([updated], {
        reused: [
          { assetId: "asset-shore", fileName: "shore.png", savedDetails: true },
          { assetId: "asset-shore", fileName: "shore-copy.png", savedDetails: true },
        ],
      });
      expect(uploadBatchRows()).toEqual([
        expect.objectContaining({
          name: "shore.png",
          message: expect.stringContaining(
            "The credit you entered for it was replaced by the one entered for shore-copy.png.",
          ),
        }),
        expect.objectContaining({ name: "shore-copy.png", message: expect.stringContaining("were saved to it") }),
      ]);
    });

    it("tells every file whose shared value was replaced, not only the last one", async () => {
      vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({
        success: true,
        asset: existing,
        reusedDuplicate: true,
      } as never);
      vi.mocked(cmsUpdateMediaMetadata).mockResolvedValue({
        success: true,
        changed: true,
        asset: { ...existing, credit: "Beach desk" },
      } as never);
      renderDialog({ caller: { scope: "image", onUploaded: vi.fn() } });
      const names = ["shore.png", "shore-copy.png", "shore-third.png"];
      act(() => routeChosenFiles(names.map((name) => new File(["shore"], name, { type: "image/png" }))));
      for (const [index, credit] of ["Shore desk", "Shore desk", "Beach desk"].entries()) {
        if (index > 0)
          fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${names[index].replace(".", "\\.")}`) }));
        const group = within(await screen.findByRole("group", { name: `Details for ${names[index]}` }));
        fireEvent.change(group.getByRole("textbox", { name: "Credit" }), { target: { value: credit } });
      }
      fireEvent.click(screen.getByRole("button", { name: /^Start upload \(3 files\)/ }));

      await waitFor(() => expect(cmsUpdateMediaMetadata).toHaveBeenCalledOnce());
      const note = "The credit you entered for it was replaced by the one entered for shore-third.png.";
      await waitFor(() =>
        expect(uploadBatchRows()).toEqual([
          expect.objectContaining({ name: "shore.png", message: expect.stringContaining(note) }),
          expect.objectContaining({ name: "shore-copy.png", message: expect.stringContaining(note) }),
          expect.objectContaining({ name: "shore-third.png", message: expect.not.stringContaining("replaced") }),
        ]),
      );
    });

    it("return every uploaded asset once when staff discard a failed file and close", async () => {
      const shore = { id: "asset-shore", name: "Shore", kind: "image" };
      vi.mocked(uploadMediaReusingDuplicates).mockImplementation(async (_token, file) => {
        if (file.name === "dune.png") throw new Error("The connection dropped.");
        return { success: true, asset: shore } as never;
      });
      const onUploaded = vi.fn();
      renderDialog({ caller: { scope: "image", onUploaded } });
      act(() => routeChosenFiles([image(), new File(["dune"], "dune.png", { type: "image/png" })]));
      fireEvent.click(await screen.findByRole("button", { name: /^Start upload \(2 files\)/ }));
      const list = within(screen.getByRole("list", { name: "Files to upload" }));
      expect(await list.findByText("The connection dropped.")).toBeVisible();
      expect(onUploaded).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(await screen.findByRole("button", { name: "Discard files" }));
      await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
      expect(onUploaded).toHaveBeenCalledWith([shore], { reused: [] });
      expect(uploadDialogRequest()).toBeNull();
    });
  });
});

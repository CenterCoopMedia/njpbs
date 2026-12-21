import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import UploadDialog from "../src/components/media/UploadDialog";
import { HttpError, type MediaCategoryDefinition } from "../src/lib/functions";
import { listMediaCollectionItems, setMediaCollectionItems } from "../src/lib/media-collections";
import { uploadMediaReusingDuplicates } from "../src/lib/media-upload";
import { startVideoUpload, transferVideo } from "../src/lib/source-media-upload";
import { hasUnsavedUploadWork, resetUploadBatches } from "../src/lib/upload-batch-store";
import {
  closeUploadDialog,
  openUploadDialog,
  setOpenUploadCollection,
  subscribeUploadDialog,
  uploadDialogRequest,
} from "../src/lib/upload-dialog-store";
import { resetUploadRouter, routeChosenFiles } from "../src/lib/upload-router";
import { installTestLockManager } from "./helpers/web-locks";

const categories = [
  { id: "news", label: "News", description: "", order: 1, active: true, reserved: false, canUpload: true },
] as MediaCategoryDefinition[];

vi.mock("../src/routes/ShellContext", () => ({
  useShell: () => ({ user: { uid: "staff" }, principal: { uid: "staff", roles: ["admin"] } }),
}));
const auth = vi.hoisted(() => ({ getIdToken: async () => "token" }));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("../src/lib/use-media-categories", () => ({
  useMediaCategories: () => ({ state: { status: "ready", categories }, reload: () => {} }),
}));
vi.mock("../src/lib/access", () => ({ canUploadMedia: () => true }));
vi.mock("../src/lib/source-media", async (original) => ({
  ...(await original<typeof import("../src/lib/source-media")>()),
  listMediaSources: vi.fn(async () => ({ success: true, sources: [{ id: "video-library", canUpload: true }] })),
}));
vi.mock("../src/lib/media-collections", async (original) => ({
  ...(await original<typeof import("../src/lib/media-collections")>()),
  listMediaCollections: vi.fn(async (_token: string, { scope }: { scope: string }) => ({
    success: true,
    collections: scope === "private" ? [{ id: "d".repeat(64), name: "Shore photos", scope: "private" }] : [],
    nextCursor: null,
    hasMore: false,
  })),
  listMediaCollectionItems: vi.fn(),
  setMediaCollectionItems: vi.fn(),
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

const election = { id: "c".repeat(64), name: "Election night" };
const photo = () => new File(["shore"], "shore.png", { type: "image/png" });
const pdf = () => new File(["%PDF"], "agenda.pdf", { type: "application/pdf" });
const audio = () => new File(["RIFF"], "voice.wav", { type: "audio/wav" });
const video = () => new File(["clip"], "clip.mp4", { type: "video/mp4", lastModified: 42 });

function openCollection(patch: Record<string, unknown> = {}) {
  vi.mocked(listMediaCollectionItems).mockResolvedValue({
    success: true,
    collection: { ...election, canEdit: true, lifecycle: "active", membershipVersion: 4, ...patch },
    items: [],
    nextCursor: null,
    hasMore: false,
  } as never);
}

function Shell() {
  const request = useSyncExternalStore(subscribeUploadDialog, uploadDialogRequest);
  return (
    <MemoryRouter>
      <ShellUploadTray />
      {request ? <UploadDialog request={request} /> : null}
    </MemoryRouter>
  );
}

async function upload(files: File[]) {
  act(() => routeChosenFiles(files));
  const start = await screen.findByRole("button", {
    name: new RegExp(`Start upload \\(${files.length} file`),
  });
  await waitFor(() => expect(start).toBeEnabled());
  return start;
}

const batchChoice = () => screen.findByRole("combobox", { name: "Collection for every file" });
const placedRefs = () => vi.mocked(setMediaCollectionItems).mock.calls.map(([, request]) => request.refs[0]);

beforeEach(() => {
  localStorage.clear();
  installTestLockManager();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  openCollection();
  setOpenUploadCollection(election.id);
  vi.mocked(setMediaCollectionItems).mockResolvedValue({} as never);
  vi.mocked(uploadMediaReusingDuplicates).mockImplementation(
    async (_token, file) =>
      ({
        success: true,
        asset: { id: `asset-${file.name}`, name: file.name, kind: file.type === "audio/wav" ? "audio" : "image" },
        reusedDuplicate: file.name === "agenda.pdf",
      }) as never,
  );
  vi.mocked(startVideoUpload).mockResolvedValue({ success: true, upload: { sessionId: "s", assetId: "v" } } as never);
});

afterEach(() => {
  cleanup();
  setOpenUploadCollection(null);
  closeUploadDialog();
  resetUploadRouter();
  resetUploadBatches();
  vi.clearAllMocks();
});

describe("uploads from an open collection", () => {
  it("puts every kind of file in the collection, a file already in the library too, after the window closes", async () => {
    vi.mocked(transferVideo).mockResolvedValue({ id: "v", name: "Clip", collectionPlacement: "added" } as never);
    render(<Shell />);
    const start = await upload([photo(), pdf(), audio(), video()]);
    expect(await batchChoice()).toHaveDisplayValue("Election night");
    expect(screen.getAllByText(/goes to .* and Election night/)).toHaveLength(4);

    fireEvent.click(start);
    await waitFor(() => expect(uploadDialogRequest()).toBeNull());
    await waitFor(() =>
      expect(placedRefs()).toEqual([
        { backend: "r2", id: "asset-shore.png" },
        { backend: "r2", id: "asset-agenda.pdf" },
        { backend: "r2", id: "asset-voice.wav" },
      ]),
    );
    expect(vi.mocked(setMediaCollectionItems).mock.calls[0][1]).toMatchObject({
      collectionId: election.id,
      present: true,
    });
    expect(vi.mocked(startVideoUpload).mock.calls[0][4]).toMatchObject({ collectionId: election.id });
    expect(await screen.findByText("4 of 4 done", { selector: "header span" })).toBeVisible();
    expect(hasUnsavedUploadWork()).toBe(false);
  });

  it("uses another collection or none when staff choose so, for every file or for one", async () => {
    render(<Shell />);
    const start = await upload([photo(), pdf()]);
    const choice = await batchChoice();
    await within(choice).findByRole("option", { name: "Shore photos" });
    fireEvent.change(choice, { target: { value: "d".repeat(64) } });
    // The open collection can be chosen again, also when the lists do not have it.
    expect(within(choice).getByRole("option", { name: "Election night" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Collection" }), { target: { value: "" } });
    expect(choice).toHaveDisplayValue("Different for each file");

    fireEvent.click(start);
    await waitFor(() => expect(setMediaCollectionItems).toHaveBeenCalledOnce());
    expect(vi.mocked(setMediaCollectionItems).mock.calls[0][1].collectionId).toBe("d".repeat(64));
  });

  it("starts with no collection on other pages", async () => {
    setOpenUploadCollection(null);
    render(<Shell />);
    const start = await upload([photo()]);
    expect(await batchChoice()).toHaveDisplayValue("None");
    fireEvent.click(start);
    expect(await screen.findByText("Uploaded to Images")).toBeVisible();
    expect(setMediaCollectionItems).not.toHaveBeenCalled();
  });

  it.each([
    ["a view-only share", { canEdit: false }, /You can view Election night but not add to it/],
    ["an archived collection", { lifecycle: "archived" }, /Election night is archived/],
  ])("does not promise %s", async (_label, patch, note) => {
    openCollection(patch);
    render(<Shell />);
    const start = await upload([photo()]);
    expect(await batchChoice()).toHaveDisplayValue("None");
    expect(screen.getByText(note)).toBeVisible();
    fireEvent.click(start);
    expect(await screen.findByText("Uploaded to Images")).toBeVisible();
    expect(setMediaCollectionItems).not.toHaveBeenCalled();
  });

  it("asks before it uploads without the collection when the collection cannot be read", async () => {
    vi.mocked(listMediaCollectionItems).mockRejectedValueOnce(new Error("offline"));
    render(<Shell />);
    act(() => openUploadDialog());
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await batchChoice()).toHaveDisplayValue("Election night");
  });
});

describe("placing an uploaded file", () => {
  it("adds again on the current version when someone else changed the collection", async () => {
    vi.mocked(setMediaCollectionItems).mockRejectedValueOnce(
      new HttpError(409, "Changed", { code: "media_collection_conflict", collection: { membershipVersion: 9 } }),
    );
    render(<Shell />);
    fireEvent.click(await upload([photo()]));
    expect(await screen.findByText("Added to Election night.")).toBeVisible();
    expect(vi.mocked(setMediaCollectionItems).mock.calls.map(([, request]) => request.baseMembershipVersion)).toEqual([
      4, 9,
    ]);
  });

  it("says in the tray that the file was not added, warns before leaving, and retries", async () => {
    vi.mocked(setMediaCollectionItems).mockRejectedValueOnce(new Error("The server did not answer."));
    render(<Shell />);
    fireEvent.click(await upload([photo()]));
    expect(
      await screen.findByText("Uploaded, but not added to Election night. The server did not answer."),
    ).toBeVisible();
    expect(screen.getByText("1 of 1 done, 1 not added to the collection", { selector: "header span" })).toBeVisible();
    expect(hasUnsavedUploadWork()).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Retry shore.png" }));
    expect(await screen.findByText("Added to Election night.")).toBeVisible();
    expect(uploadMediaReusingDuplicates).toHaveBeenCalledOnce();
    expect(hasUnsavedUploadWork()).toBe(false);
  });

  it("shows the failed add in the tray when a picker took the uploaded file back", async () => {
    vi.mocked(setMediaCollectionItems).mockRejectedValueOnce(new Error("The server did not answer."));
    render(<Shell />);
    act(() => routeChosenFiles([photo()], { collectionId: election.id, caller: { scope: "image", onUploaded: vi.fn() } }));
    const start = await screen.findByRole("button", { name: /Start upload \(1 file/ });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(uploadDialogRequest()).toBeNull());
    expect(await screen.findByRole("button", { name: "Retry shore.png" })).toBeVisible();
  });

  it("does not add a waiting file after its account signed out", async () => {
    let answer: (value: unknown) => void = () => {};
    vi.mocked(setMediaCollectionItems).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    render(<Shell />);
    fireEvent.click(await upload([photo(), audio()]));
    await waitFor(() => expect(setMediaCollectionItems).toHaveBeenCalledOnce());
    await waitFor(() => expect(uploadMediaReusingDuplicates).toHaveBeenCalledTimes(2));
    act(() => resetUploadBatches());
    const reads = vi.mocked(listMediaCollectionItems).mock.calls.length;
    await act(async () => answer({}));
    expect(listMediaCollectionItems).toHaveBeenCalledTimes(reads);
    expect(setMediaCollectionItems).toHaveBeenCalledOnce();
  });

  it("offers the same retry for a video the server could not place", async () => {
    vi.mocked(transferVideo).mockResolvedValue({ id: "v", name: "Clip", collectionPlacement: "unavailable" } as never);
    render(<Shell />);
    fireEvent.click(await upload([video()]));
    expect(await screen.findByText(/Uploaded, but not added to Election night/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Retry clip.mp4" }));
    expect(await screen.findByText(/Added to Election night\./)).toBeVisible();
    expect(placedRefs()).toEqual([{ backend: "s3", sourceId: "video-library", id: "v" }]);
  });

  it("keeps the collection for a failed file that is retried from another page", async () => {
    vi.mocked(uploadMediaReusingDuplicates).mockRejectedValueOnce(new Error("Connection lost."));
    render(<Shell />);
    fireEvent.click(await upload([photo()]));
    await screen.findByText("Connection lost.");
    setOpenUploadCollection(null);
    fireEvent.click(screen.getByRole("button", { name: "Retry shore.png" }));
    expect(await batchChoice()).toHaveDisplayValue("Election night");
    const start = await screen.findByRole("button", { name: /Start upload \(1 file\)/ });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(placedRefs()).toEqual([{ backend: "r2", id: "asset-shore.png" }]));
  });
});

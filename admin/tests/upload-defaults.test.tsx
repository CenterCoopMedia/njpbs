import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellUploadTray } from "../src/components/media/ShellUploadTray";
import UploadDialog from "../src/components/media/UploadDialog";
import { cmsUpdateMediaMetadata, HttpError, type MediaCategoryDefinition } from "../src/lib/functions";
import { listMediaCollectionItems } from "../src/lib/media-collections";
import { uploadMediaReusingDuplicates } from "../src/lib/media-upload";
import { startVideoUpload } from "../src/lib/source-media-upload";
import { resetUploadBatches } from "../src/lib/upload-batch-store";
import { NO_UPLOAD_DEFAULTS, readUploadDefaults } from "../src/lib/upload-defaults";
import {
  closeUploadDialog,
  openUploadDialog,
  subscribeUploadDialog,
  uploadDialogRequest,
} from "../src/lib/upload-dialog-store";
import { resetUploadRouter, routeChosenFiles } from "../src/lib/upload-router";
import { installTestLockManager } from "./helpers/web-locks";

const categories = [
  { id: "news", label: "News", description: "", order: 1, active: true, reserved: false, canUpload: true },
] as MediaCategoryDefinition[];

const account = vi.hoisted(() => ({ upload: undefined as unknown, save: vi.fn() }));
vi.mock("../src/lib/firebase", async (original) => ({ ...(await original<object>()), db: {} }));
vi.mock("firebase/firestore", async (original) => ({
  ...(await original<object>()),
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  updateDoc: account.save,
}));
vi.mock("../src/routes/ShellContext", () => ({
  useShell: () => ({
    user: { uid: "staff" },
    principal: { uid: "staff", roles: ["admin"] },
    userDoc: { preferences: { upload: account.upload } },
  }),
}));
const auth = vi.hoisted(() => ({ getIdToken: async () => "token" }));
vi.mock("../src/context/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("../src/lib/use-media-categories", () => ({
  useMediaCategories: () => ({ state: { status: "ready", categories }, reload: () => {} }),
}));
vi.mock("../src/lib/functions", async (original) => ({
  ...(await original<typeof import("../src/lib/functions")>()),
  cmsUpdateMediaMetadata: vi.fn(),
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
    collections: scope === "private" ? [{ id: "d".repeat(64), name: "Shore photos", scope: "private", canEdit: true }] : [],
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

const shore = { id: "c".repeat(64), name: "Shore photos" };
const saved = { credit: "Shore desk", license: "NJ PBS owned", collectionId: shore.id, optimizeToWebp: false };
const photo = (name = "shore.png") => new File([name], name, { type: "image/png" });
const video = () => new File(["clip"], "clip.mp4", { type: "video/mp4", lastModified: 42 });

function Shell() {
  const request = useSyncExternalStore(subscribeUploadDialog, uploadDialogRequest);
  return (
    <MemoryRouter>
      <ShellUploadTray />
      {request ? <UploadDialog request={request} /> : null}
    </MemoryRouter>
  );
}

async function start(count: number) {
  const button = await screen.findByRole("button", { name: new RegExp(`Start upload \\(${count} file`) });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}
const change = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "Change what every file starts with" }));
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
const sent = () => vi.mocked(uploadMediaReusingDuplicates).mock.calls.map(([, , metadata]) => metadata);

beforeEach(() => {
  localStorage.clear();
  installTestLockManager();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  account.upload = saved;
  account.save.mockResolvedValue(undefined);
  vi.mocked(listMediaCollectionItems).mockResolvedValue({
    success: true,
    collection: { ...shore, canEdit: true, lifecycle: "active", membershipVersion: 4 },
    items: [],
    nextCursor: null,
    hasMore: false,
  } as never);
  vi.mocked(uploadMediaReusingDuplicates).mockImplementation(
    async (_token, file) => ({ success: true, asset: { id: file.name, name: file.name, kind: "image" } }) as never,
  );
  vi.mocked(startVideoUpload).mockResolvedValue({ success: true, upload: { sessionId: "s", assetId: "v" } } as never);
});

afterEach(() => {
  cleanup();
  closeUploadDialog();
  resetUploadRouter();
  resetUploadBatches();
  vi.clearAllMocks();
});

describe("your own upload defaults", () => {
  it("shows them in one line and gives them to every photo and video", async () => {
    render(<Shell />);
    act(() => routeChosenFiles([photo(), video()]));
    const button = await start(2);
    expect(
      screen.getByText("Shore photos · Credit: Shore desk · License: NJ PBS owned · No WebP"),
    ).toBeVisible();
    // The fields stay away until staff ask for them.
    expect(screen.queryByRole("textbox", { name: "Credit for every file" })).not.toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => expect(startVideoUpload).toHaveBeenCalledOnce());
    expect(sent()).toEqual([expect.objectContaining({ credit: "Shore desk", license: "NJ PBS owned" })]);
    expect(sent()[0].imageProcessing).toBeUndefined();
    expect(vi.mocked(startVideoUpload).mock.calls[0]).toEqual(
      expect.arrayContaining([expect.objectContaining({ credit: "Shore desk", license: "NJ PBS owned" })]),
    );
  });

  it("changes them for one upload without a save, and keeps the credit staff gave one file", async () => {
    render(<Shell />);
    act(() => routeChosenFiles([photo("one.png"), photo("two.png")]));
    await start(2);
    type("Credit", "Beach desk");
    await change();
    type("Credit for every file", "Wire service");
    type("License for every file", "");
    fireEvent.click(screen.getByRole("checkbox", { name: "Make JPEG and PNG files smaller, as WebP" }));
    fireEvent.click(await start(2));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().map(({ credit }) => credit)).toEqual(["Beach desk", "Wire service"]);
    expect(sent().map(({ license }) => license)).toEqual([undefined, undefined]);
    expect(sent().map(({ imageProcessing }) => imageProcessing)).toEqual(["webp", "webp"]);
    expect(account.save).not.toHaveBeenCalled();
  });

  it("saves the values on screen to the account, and says when that failed", async () => {
    account.upload = undefined;
    account.save.mockRejectedValueOnce(new Error("offline"));
    render(<Shell />);
    act(() => openUploadDialog());
    expect(await screen.findByText("No collection, credit or license · WebP")).toBeVisible();
    await change();
    expect(screen.getByText(/These are your defaults/)).toBeVisible();
    type("Credit for every file", " Shore desk ");
    fireEvent.click(screen.getByRole("button", { name: "Save as my defaults" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be saved");
    fireEvent.click(screen.getByRole("button", { name: "Save as my defaults" }));
    expect(await screen.findByText(/These are your defaults/)).toBeVisible();
    expect(account.save).toHaveBeenLastCalledWith("users/staff", {
      "preferences.upload": { ...NO_UPLOAD_DEFAULTS, credit: "Shore desk" },
    });
    // No file was chosen, so there is nothing to lose and Cancel does not ask.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(uploadDialogRequest()).toBeNull());
  });

  it("uploads without a default collection the account can no longer open, and says so", async () => {
    vi.mocked(listMediaCollectionItems).mockRejectedValue(new HttpError(404, "Not found"));
    render(<Shell />);
    act(() => openUploadDialog());
    expect(await screen.findByText(/You cannot open your default collection/)).toBeVisible();
    expect(screen.getByText(/^Credit: Shore desk .* No collection/)).toBeVisible();
  });

  it("never replaces the credit of a photo that is already in the library with a default", async () => {
    const asset = { id: "old", name: "Old", kind: "image", credit: "First photographer", license: null, altText: null };
    vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({ success: true, asset, reusedDuplicate: true } as never);
    vi.mocked(cmsUpdateMediaMetadata).mockResolvedValue({ success: true, changed: true, asset } as never);
    const onUploaded = vi.fn();
    render(<Shell />);
    act(() => routeChosenFiles([photo()], { caller: { scope: "image", onUploaded } }));
    await start(1);
    await change();
    // A space after a default does not make it a typed value.
    type("Credit for every file", "Shore desk ");
    fireEvent.click(await start(1));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    // The empty license takes the default; the credit stays.
    expect(cmsUpdateMediaMetadata).toHaveBeenCalledWith("token", asset, { license: "NJ PBS owned" });
  });

  it("replaces the credit of a photo in the library when staff typed it, also when they then save it as their default", async () => {
    const asset = { id: "old", name: "Old", kind: "image", credit: "First photographer", license: "Free", altText: null };
    vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({ success: true, asset, reusedDuplicate: true } as never);
    vi.mocked(cmsUpdateMediaMetadata).mockResolvedValue({ success: true, changed: true, asset } as never);
    const onUploaded = vi.fn();
    render(<Shell />);
    act(() => routeChosenFiles([photo()], { caller: { scope: "image", onUploaded } }));
    await start(1);
    await change();
    type("Credit for every file", "Beach desk");
    fireEvent.click(screen.getByRole("button", { name: "Save as my defaults" }));
    expect(await screen.findByText(/These are your defaults/)).toBeVisible();
    fireEvent.click(await start(1));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    expect(cmsUpdateMediaMetadata).toHaveBeenCalledWith("token", asset, { credit: "Beach desk" });
  });

  it("keeps the credit staff typed for one of two files that are the same photo, whichever comes first", async () => {
    const asset = { id: "old", name: "Old", kind: "image", credit: null, license: "Free", altText: null };
    vi.mocked(uploadMediaReusingDuplicates).mockResolvedValue({ success: true, asset, reusedDuplicate: true } as never);
    vi.mocked(cmsUpdateMediaMetadata).mockResolvedValue({ success: true, changed: true, asset } as never);
    const onUploaded = vi.fn();
    render(<Shell />);
    act(() => routeChosenFiles([photo("one.png"), photo("two.png")], { caller: { scope: "image", onUploaded } }));
    await start(2);
    // The first file is open; the second file keeps the account default.
    type("Credit", "Beach desk");
    fireEvent.click(await start(2));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledOnce());
    expect(cmsUpdateMediaMetadata).toHaveBeenCalledWith("token", asset, { credit: "Beach desk" });
    expect(screen.queryByText(/was replaced by the one entered/)).not.toBeInTheDocument();
  });

  it("keeps the keyboard's place when the save button goes away", async () => {
    render(<Shell />);
    act(() => openUploadDialog());
    await change();
    type("Credit for every file", "Beach desk");
    const save = screen.getByRole("button", { name: "Save as my defaults" });
    save.focus();
    fireEvent.click(save);
    expect(save).toHaveFocus();
    const line = await screen.findByText(/These are your defaults/);
    await waitFor(() => expect(line).toHaveFocus());
  });

  it.each([
    ["photo", photo],
    ["video", video],
  ])("keeps the credit and license staff gave one %s when the value for every file passes through the same text", async (_kind, file) => {
    render(<Shell />);
    act(() => routeChosenFiles([file()]));
    await start(1);
    type("Credit", "Beach desk");
    type("License", "Wire license");
    await change();
    for (const credit of ["Beach desk", "Wire service"]) type("Credit for every file", credit);
    for (const license of ["Wire license", "Free"]) type("License for every file", license);
    expect(screen.getByRole("textbox", { name: "Credit" })).toHaveValue("Beach desk");
    expect(screen.getByRole("textbox", { name: "License" })).toHaveValue("Wire license");
  });

  it("reads only values the form can use", () => {
    expect(readUploadDefaults(null)).toEqual(NO_UPLOAD_DEFAULTS);
    expect(readUploadDefaults({ upload: { credit: 4, license: "x".repeat(121), collectionId: "../x" } })).toEqual(
      NO_UPLOAD_DEFAULTS,
    );
    expect(readUploadDefaults({ upload: saved })).toEqual(saved);
  });
});

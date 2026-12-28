import { ControlPresentationProvider } from "../src/context/ControlPresentationContext";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { HttpError } from "../src/lib/functions";
import { MediaCollectionsLibrary } from "../src/routes/MediaCollectionsLibrary";
import { SuccessNoticeProvider } from "../src/components/ui/SuccessNoticeRegion";
import { noteCollectionAddition } from "../src/lib/upload-collections";
import { resetUploadBatches } from "../src/lib/upload-batch-store";
import { resolveCollectionAssetOverrides } from "../src/routes/MediaCollectionItems";
import type { MediaAssetSummary } from "../src/lib/functions";
import type { SourceMediaAssetSummary } from "../src/lib/source-media";
import { listMediaSources } from "../src/lib/source-media";
import type {
  MediaCollectionItemPage, MediaCollectionListScope, MediaCollectionScope, MediaCollectionSummary, SharingPerson,
} from "../src/lib/media-collections";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  listItems: vi.fn(),
  openSubclip: vi.fn(),
  mutate: vi.fn(),
  remove: vi.fn(),
  readSharing: vi.fn(),
  setItems: vi.fn(),
  loadPins: vi.fn(),
  savePins: vi.fn(),
  loadViews: vi.fn(),
  mutateViews: vi.fn(),
  refreshAsset: vi.fn(),
}));

function setViewport(width: number) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: /max-width:\s*61\.99rem/.test(query) ? width < 992 : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
}
vi.mock("../src/lib/media-collections", async importOriginal => ({
  ...(await importOriginal<typeof import("../src/lib/media-collections")>()),
  listMediaCollections: (...args: unknown[]) => mocks.list(...args),
  listMediaCollectionItems: (...args: unknown[]) => mocks.listItems(...args),
  openMediaCollectionSubclip: (...args: unknown[]) => mocks.openSubclip(...args),
  readMediaCollectionSharing: (...args: unknown[]) => mocks.readSharing(...args),
  mutateMediaCollection: (...args: unknown[]) => mocks.mutate(...args),
  deleteMediaCollection: (...args: unknown[]) => mocks.remove(...args),
  setMediaCollectionItems: (...args: unknown[]) => mocks.setItems(...args),
}));
vi.mock("../src/lib/media-collection-pins-store", () => ({
  loadMediaCollectionPins: (...args: unknown[]) => mocks.loadPins(...args),
  saveMediaCollectionPin: (...args: unknown[]) => mocks.savePins(...args),
}));
vi.mock("../src/lib/saved-media-view-store", () => ({
  loadMediaLibraryViews: (...args: unknown[]) => mocks.loadViews(...args),
  mutateMediaLibraryViews: (...args: unknown[]) => mocks.mutateViews(...args),
}));
vi.mock("../src/lib/source-media", async importOriginal => ({
  ...(await importOriginal<typeof import("../src/lib/source-media")>()),
  listMediaSources: vi.fn().mockResolvedValue({ sources: [] }),
  listSourceMedia: (...args: unknown[]) => mocks.refreshAsset(...args),
}));
vi.mock("../src/routes/SourceMediaLibrary", async () => {
  const { useEffect } = await vi.importActual<typeof import("react")>("react");
  const { LeaveGuardDialog } = await vi.importActual<typeof import("../src/routes/LeaveGuardDialog")>("../src/routes/LeaveGuardDialog");
  return {
    VideoPoster: () => null,
    VideoViewerBody: ({ onDirtyChange, canReplace }: { onDirtyChange: (dirty: boolean) => void; canReplace?: boolean }) => {
      useEffect(() => { onDirtyChange(true); return () => onDirtyChange(false); }, [onDirtyChange]);
      return <section>Video body<output aria-label="Replacement capability">{String(canReplace === true)}</output></section>;
    },
    VideoPreview: ({ asset, onDirtyChange, navigationBlocked, onKeepNavigation, onDiscardNavigation }: import("../src/routes/SourceMediaLibrary").VideoPreviewProps) => {
      useEffect(() => { onDirtyChange(true); return () => onDirtyChange(false); }, [onDirtyChange]);
      return <section role="dialog" aria-label={asset.name}>{navigationBlocked ? <LeaveGuardDialog
        onCancel={onKeepNavigation} onConfirm={onDiscardNavigation} /> : null}</section>;
    },
    sharePosterRead: vi.fn(),
  };
});
vi.mock("../src/components/media/ImageViewer", () => ({
  ImageViewerBody: ({ onReload }: { onReload: () => void }) => <button type="button" onClick={onReload}>Reload asset</button>,
  ImageViewerHeaderActions: () => null,
  imageViewerFacts: () => "",
}));

const privateCollectionId = "a".repeat(64);
const collectionId = "b".repeat(64);
const getIdToken = async () => "token-a";
function summary(scope: MediaCollectionScope = "private", version = 1): MediaCollectionSummary {
  return {
    id: scope === "private" ? privateCollectionId : collectionId,
    scope,
    name: "Election package",
    description: "Current campaign files",
    lifecycle: "active",
    version,
    membershipVersion: 3,
    cover: null,
    canEdit: true,
    createdAt: null,
    updatedAt: null,
    itemCount: 1,
  };
}
function detail(version = 1): MediaCollectionItemPage {
  return {
    success: true,
    collection: { ...summary("all_staff", version), name: version === 1 ? "Election package" : "Election package from another editor" },
    items: [{ ref: { backend: "s3", sourceId: "video-library", id: "private-video" }, addedAt: "2026-09-22T12:00:00Z", available: false }],
    nextCursor: null,
    hasMore: false,
  };
}

function imageAsset(id: string, name: string): MediaAssetSummary {
  return { id, name, originalName: `${id}.png`, category: "news", categories: [], tags: [],
    description: null, altText: null, license: null, credit: null, mimeType: "image/png",
    kind: "image", sizeBytes: 1024, width: 100, height: 100, url: `https://example.test/${id}.png`,
    lifecycle: "active", version: 1, etag: `${id}-v1`, createdAt: null, createdBy: null,
    updatedAt: null, updatedBy: null };
}

function renderLibrary(path = "/media/collections", canBrowseImages = true, userId = "staff-a", presentation: "icons" | "text" = "icons") {
  function CollectionRoute() {
    const location = useLocation();
    const pathname = location.pathname;
    const id = pathname.split("/").at(-1) === "collections" ? null : pathname.split("/").at(-1)!;
    return <SuccessNoticeProvider routeKey={`${userId}:${location.key}`}>
      <MediaCollectionsLibrary collectionId={id} userId={userId} userDoc={null}
        principal={{ id: userId, grants: [{ role: "super_admin" }] }} categories={[]}
        canBrowseImages={canBrowseImages} getIdToken={getIdToken} />
    </SuccessNoticeProvider>;
  }
  const router = createMemoryRouter([{
    path: "/media/collections/*",
    element: <CollectionRoute />,
  }], { initialEntries: [path] });
  return { router, ...render(<ControlPresentationProvider value={presentation}><RouterProvider router={router} /></ControlPresentationProvider>) };
}

/** Opens the details form from the page header and answers its name field. */
async function openDetails() {
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  return within(screen.getByRole("form", { name: /^Edit / })).getByLabelText("Name");
}

/** Chooses Archive collection in the More menu and answers the confirm dialog. */
async function openArchive() {
  fireEvent.click(await screen.findByRole("button", { name: "More collection actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Archive collection" }));
  return screen.getByRole("dialog", { name: "Archive Election package?" });
}

beforeEach(() => {
  vi.resetAllMocks();
  setViewport(1280);
  mocks.list.mockImplementation(async (_token: string, query: { scope: MediaCollectionListScope }) => ({
    success: true,
    collections: query.scope === "shared" ? [] : [summary(query.scope)],
    nextCursor: null,
    hasMore: false,
  }));
  mocks.listItems.mockResolvedValue(detail());
  mocks.refreshAsset.mockResolvedValue({ success: true, records: [], nextCursor: null, hasMore: false, total: 0 });
  mocks.mutate.mockResolvedValue({ success: true, changed: true, replayed: false, collection: summary("all_staff") });
  mocks.setItems.mockResolvedValue({ success: true, collectionId, changed: true, replayed: false, version: 1, membershipVersion: 4 });
  mocks.loadPins.mockResolvedValue({ version: 1, ids: [] });
  mocks.savePins.mockImplementation(async (_userId: string, targetId: string, pinned: boolean) => ({
    version: 1,
    ids: pinned ? [targetId] : [],
  }));
  mocks.loadViews.mockResolvedValue([]);
  mocks.mutateViews.mockResolvedValue([]);
});

describe("MediaCollectionsLibrary", () => {
  it("creates the selected private or all-staff scope with a stable request", async () => {
    mocks.list.mockResolvedValue({ success: true, collections: [], nextCursor: null, hasMore: false });
    const { router } = renderLibrary();
    fireEvent.click(await screen.findByRole("button", { name: "New collection" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Weekly package" } });
    fireEvent.change(screen.getByLabelText("Who can see and organize it?"), { target: { value: "all_staff" } });
    fireEvent.click(screen.getByRole("button", { name: "Create collection" }));

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("token-a", expect.objectContaining({
      action: "create",
      scope: "all_staff",
      name: "Weekly package",
    })));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`));
    expect(screen.queryByRole("heading", { name: "New collection" })).toBeNull();
  });

  it("keeps a draft until the person confirms a route change", async () => {
    const { router } = renderLibrary();
    fireEvent.click(await screen.findByRole("button", { name: "New collection" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Morning package" } });
    await act(async () => { await router.navigate(`/media/collections/${collectionId}`); });

    expect(router.state.location.pathname).toBe("/media/collections");
    expect(screen.getByRole("dialog", { name: "Leave with unsaved changes?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Morning package");

    await act(async () => { await router.navigate(`/media/collections/${collectionId}`); });
    fireEvent.click(screen.getByRole("button", { name: "Discard and leave" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`));
  });

  it("holds navigation until a create request finishes", async () => {
    let finishCreate!: (value: unknown) => void;
    mocks.mutate.mockImplementationOnce(() => new Promise(resolve => { finishCreate = resolve; }));
    const { router } = renderLibrary();
    fireEvent.click(await screen.findByRole("button", { name: "New collection" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Morning package" } });
    fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(1));

    await act(async () => { await router.navigate(`/media/collections/${privateCollectionId}`); });
    expect(router.state.location.pathname).toBe("/media/collections");
    expect(screen.getByText("Wait for this change to finish before leaving the collection.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard and leave" })).toBeNull();

    await act(async () => { finishCreate({ success: true, changed: true, replayed: false, collection: summary("all_staff") }); });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/media/collections/${privateCollectionId}`));
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
  });

  it("keeps the create request identity after a failed response and blocked exit", async () => {
    let failCreate!: (reason: Error) => void;
    mocks.mutate.mockImplementationOnce(() => new Promise((_resolve, reject) => { failCreate = reject; }));
    const { router } = renderLibrary();
    fireEvent.click(await screen.findByRole("button", { name: "New collection" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Morning package" } });
    fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(1));
    await act(async () => { await router.navigate(`/media/collections/${privateCollectionId}`); });
    await act(async () => { failCreate(new Error("Connection lost")); });

    expect(router.state.location.pathname).toBe("/media/collections");
    expect(screen.getByText("Connection lost")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Leave with unsaved changes?" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(2));
    expect(mocks.mutate.mock.calls[1][1].requestId).toBe(mocks.mutate.mock.calls[0][1].requestId);
  });

  it("guards unsaved collection details before opening another route", async () => {
    const { router } = renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.change(await openDetails(), { target: { value: "Revised election package" } });
    await act(async () => { await router.navigate("/media/collections"); });
    expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`);
    expect(screen.getByRole("dialog", { name: "Leave with unsaved changes?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Revised election package");
  });

  it("keeps the typed text after a metadata conflict and says what saving replaces", async () => {
    mocks.listItems.mockResolvedValueOnce(detail(1)).mockResolvedValueOnce(detail(2));
    mocks.mutate.mockRejectedValueOnce(new HttpError(409, "Conflict"));
    renderLibrary(`/media/collections/${collectionId}`);
    const name = await openDetails();
    fireEvent.change(name, { target: { value: "My revision" } });
    fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));

    expect(await screen.findByText(/apply your edits over the saved details/)).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("My revision");
    fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenLastCalledWith("token-a", expect.objectContaining({ baseVersion: 2, name: "My revision" })));
  });

  it("takes a colleague's new name and keeps the typed description after a metadata conflict", async () => {
    mocks.listItems.mockResolvedValueOnce(detail(1)).mockResolvedValueOnce(detail(2));
    mocks.mutate.mockRejectedValueOnce(new HttpError(409, "Conflict"));
    renderLibrary(`/media/collections/${collectionId}`);
    const name = await openDetails();
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "My description" } });
    fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));

    await waitFor(() => expect(name).toHaveValue("Election package from another editor"));
    expect(screen.getByLabelText("Description")).toHaveValue("My description");
    fireEvent.click(await screen.findByRole("button", { name: "Load the saved version" }));
    const question = screen.getByRole("dialog", { name: "Load the saved version?" });
    expect(within(question).getByLabelText("Your unsaved text")).toHaveValue("My description");
    fireEvent.click(within(question).getByRole("button", { name: "Keep editing" }));
    expect(screen.getByLabelText("Description")).toHaveValue("My description");
    fireEvent.click(screen.getByRole("button", { name: "Load the saved version" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Load the saved version?" }))
      .getByRole("button", { name: "Load the saved version" }));
    expect(screen.getByLabelText("Description")).toHaveValue(detail(2).collection.description);
    expect(screen.getByRole("button", { name: "Save collection details" })).toBeDisabled();
  });

  it("stays on a collection when an in-flight edit conflicts after navigation", async () => {
    let failEdit!: (reason: Error) => void;
    mocks.mutate.mockImplementationOnce(() => new Promise((_resolve, reject) => { failEdit = reject; }));
    mocks.listItems.mockResolvedValueOnce(detail(1)).mockResolvedValueOnce(detail(2));
    const { router } = renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.change(await openDetails(), { target: { value: "My revision" } });
    fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(1));
    await act(async () => { await router.navigate("/media/collections"); });
    await act(async () => { failEdit(new HttpError(409, "Conflict")); });

    expect(await screen.findByText(/apply your edits over the saved details/)).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("My revision");
    expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`);
  });

  it("keeps the draft and returns focus to the name after retrying a failed conflict reload", async () => {
    mocks.listItems.mockResolvedValueOnce(detail(1))
      .mockRejectedValueOnce(new Error("Connection lost"))
      .mockResolvedValueOnce(detail(2));
    mocks.mutate.mockRejectedValueOnce(new HttpError(409, "Conflict"));
    renderLibrary(`/media/collections/${collectionId}`);
    const name = await openDetails();
    fireEvent.change(name, { target: { value: "My revision" } });
    fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));

    const reload = await screen.findByRole("button", { name: "Load current details" });
    await waitFor(() => expect(reload).toBeEnabled());
    expect(name).toHaveValue("My revision");
    expect(screen.getByRole("button", { name: "Save collection details" })).toBeDisabled();
    reload.focus();
    fireEvent.click(reload);
    expect(await screen.findByRole("button", { name: "Load the saved version" })).toBeEnabled();
    await waitFor(() => expect(name).toHaveFocus());
    expect(name).toHaveValue("My revision");
    expect(mocks.listItems).toHaveBeenCalledTimes(3);
    expect(mocks.mutate).toHaveBeenCalledOnce();
  });

  it("keeps unsaved details when loading another item page", async () => {
    mocks.listItems.mockResolvedValueOnce({ ...detail(), nextCursor: "page-two", hasMore: true })
      .mockResolvedValueOnce({ ...detail(), items: [], nextCursor: null, hasMore: false });
    renderLibrary(`/media/collections/${collectionId}`);
    const name = await openDetails();
    fireEvent.change(name, { target: { value: "My unsaved name" } });
    fireEvent.click(screen.getByRole("button", { name: "Load more items" }));

    await waitFor(() => expect(mocks.listItems).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Load more items" })).toBeNull());
    expect(screen.getByLabelText("Name")).toHaveValue("My unsaved name");
  });

  it("keeps unsaved details when a remove conflict reloads the same version", async () => {
    mocks.setItems.mockRejectedValueOnce(new HttpError(409, "Conflict"));
    renderLibrary(`/media/collections/${collectionId}`);
    const name = await openDetails();
    fireEvent.change(name, { target: { value: "My unsaved name" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove unavailable item from collection" }));

    await waitFor(() => expect(mocks.listItems).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("Name")).toHaveValue("My unsaved name");
    expect(screen.getByText(/Collection items changed/)).toBeInTheDocument();
  });

  it("waits for an edit before leaving a collection", async () => {
    let finishEdit!: (value: unknown) => void;
    mocks.mutate.mockImplementationOnce(() => new Promise(resolve => { finishEdit = resolve; }));
    mocks.listItems.mockImplementation(async (_token: string, query: { collectionId: string }) => ({
      ...detail(),
      collection: { ...detail().collection, id: query.collectionId, name: query.collectionId === privateCollectionId ? "First collection" : "Second collection" },
    }));
    const { router } = renderLibrary(`/media/collections/${privateCollectionId}`);
    fireEvent.change(await openDetails(), { target: { value: "Unsaved first edit" } });
    fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(1));
    await act(async () => { await router.navigate(`/media/collections/${collectionId}`); });
    expect(router.state.location.pathname).toBe(`/media/collections/${privateCollectionId}`);
    expect(screen.queryByRole("button", { name: "Discard and leave" })).toBeNull();

    await act(async () => { finishEdit({ success: true, changed: true, replayed: false, collection: { ...summary(), name: "Saved first collection" } }); });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`));
    expect(await screen.findByRole("heading", { name: "Second collection" })).toBeVisible();
    expect(screen.queryByRole("form")).toBeNull();
    expect(await openDetails()).toHaveValue("Second collection");
  });

  it("shows the details in the header and puts the files before any form", async () => {
    renderLibrary(`/media/collections/${collectionId}`);
    expect(await screen.findByText("Current campaign files", { selector: "p" })).toBeVisible();
    expect(screen.getByText("1", { selector: ".media-collection-items-heading span" })).toBeVisible();
    expect(screen.queryByRole("form")).toBeNull();
    const name = await openDetails();
    expect(name).toHaveFocus();
    fireEvent.change(name, { target: { value: "Dropped name" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus());
    expect(await openDetails()).toHaveValue("Election package");
  });

  it("closes the form after saving and keeps it open when saving fails", async () => {
    renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.change(await openDetails(), { target: { value: "Primary package" } });
    mocks.mutate.mockRejectedValueOnce(new Error("Connection lost"));
    fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));
    expect(await screen.findByText("Connection lost")).toBeVisible();
    mocks.mutate.mockResolvedValueOnce({ success: true, changed: true, replayed: false,
      collection: { ...detail(2).collection, name: "Primary package" } });
    // On a busy page the next frame can come before React renders the reply. Edit is still disabled then.
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(run => {
      run(0);
      return 0;
    });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));
      expect(await screen.findByRole("heading", { name: "Primary package" })).toBeVisible();
      expect(screen.queryByRole("form")).toBeNull();
      await waitFor(() => expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus());
    } finally {
      frame.mockRestore();
    }
  });

  it("offers only Restore on an archived collection", async () => {
    mocks.listItems.mockResolvedValue({ ...detail(), collection: { ...detail().collection, lifecycle: "archived" } });
    renderLibrary(`/media/collections/${collectionId}?show=archived`);
    fireEvent.click(await screen.findByRole("button", { name: "Restore collection" }));
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More collection actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete collection" })).toBeNull();
    const dialog = screen.getByRole("dialog", { name: "Restore Election package?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Restore collection" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("token-a", expect.objectContaining({ action: "restore" })));
  });

  describe("deleting a collection", () => {
    const withDeletion = (itemCount: number, lifecycle: "active" | "archived" = "active") => ({
      ...detail(), collection: { ...detail().collection, lifecycle, deletion: { itemCount } } });

    it("deletes an archived collection, says how many items stay and restores it with Undo", async () => {
      mocks.listItems.mockResolvedValue(withDeletion(4, "archived"));
      mocks.list.mockResolvedValue({ success: true, collections: [], nextCursor: null, hasMore: false });
      mocks.remove.mockResolvedValue({ success: true, changed: true, replayed: false, version: 2 });
      const { router } = renderLibrary(`/media/collections/${collectionId}?show=archived&scope=all_staff`);
      fireEvent.click(await screen.findByRole("button", { name: "Delete collection" }));
      const dialog = screen.getByRole("dialog", { name: "Delete Election package?" });
      expect(within(dialog).getByText("This collection has 4 items. All of them stay in the media library.")).toBeVisible();
      expect(within(dialog).getByText(/nobody can open it, and its link says that it was deleted/)).toBeVisible();
      expect(mocks.remove).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete collection" }));

      const undo = await screen.findByRole("button", { name: "Undo" });
      expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("token-a", {
        requestId: expect.any(String), collectionId, baseVersion: 1 });
      expect(router.state.location.pathname).toBe("/media/collections");
      expect(router.state.location.search).toBe("?show=archived&scope=all_staff");
      expect(screen.getByRole("button", { name: "Open recycle bin" })).toBeVisible();
      expect(screen.queryByRole("button", { name: /^Election package/ })).toBeNull();

      const restored = { ...withDeletion(4, "archived").collection, version: 3 };
      mocks.mutate.mockImplementation(async () => {
        mocks.list.mockImplementation(async (_token: string, { scope }: { scope: string }) => ({
          success: true, collections: scope === "all_staff" ? [restored] : [], nextCursor: null, hasMore: false }));
        return { success: true, changed: true, replayed: false, collection: restored };
      });
      fireEvent.click(undo);
      expect(await screen.findByRole("button", { name: /^Election package/ })).toBeVisible();
      expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith("token-a",
        expect.objectContaining({ action: "restore", collectionId, baseVersion: 2 }));
      expect(screen.getAllByText("Election package restored.").length).toBeGreaterThan(0);
    });

    it("never draws a deleted collection in the list it was opened from", async () => {
      const page = withDeletion(0);
      let deleted = false;
      mocks.listItems.mockResolvedValue(page);
      mocks.list.mockImplementation(async (_token: string, query: { scope: string; parentId?: string }) => ({ success: true,
        collections: !deleted && !query.parentId && query.scope === "all_staff" ? [page.collection] : [], nextCursor: null, hasMore: false }));
      mocks.remove.mockImplementation(async () => {
        deleted = true;
        return { success: true, changed: true, replayed: false, version: 2 };
      });
      renderLibrary();
      fireEvent.click(await screen.findByRole("button", { name: /^Election package/ }));
      await waitFor(() => expect(document.getElementById("media-collection-title")).toBeInTheDocument());
      fireEvent.click(await screen.findByRole("button", { name: "More collection actions" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete collection" }));
      const listDraws: number[] = [];
      const observer = new MutationObserver(() => {
        if (!document.getElementById("media-collection-title"))
          listDraws.push(screen.queryAllByRole("button", { name: /^Election package/ }).length);
      });
      observer.observe(document.body, { subtree: true, childList: true });
      // React draws each state on its own here, as it does in a browser.
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
      try {
        within(screen.getByRole("dialog")).getByRole("button", { name: "Delete collection" }).click();
        await vi.waitFor(() => expect(mocks.list.mock.calls.filter(([, query]) => !query.parentId)).toHaveLength(6));
        await new Promise((resolve) => setTimeout(resolve));
      } finally {
        vi.unstubAllGlobals();
        observer.disconnect();
      }
      expect(listDraws.length).toBeGreaterThan(0);
      expect(Math.max(...listDraws)).toBe(0);
    });

    it("keeps an archived collection out of the active list after Undo", async () => {
      mocks.listItems.mockResolvedValue(withDeletion(4, "archived"));
      mocks.remove.mockResolvedValue({ success: true, changed: true, replayed: false, version: 2 });
      mocks.list.mockResolvedValue({ success: true, collections: [], nextCursor: null, hasMore: false });
      mocks.mutate.mockResolvedValue({ success: true, changed: true, replayed: false,
        collection: { ...withDeletion(4, "archived").collection, version: 3 } });
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: "Delete collection" }));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete collection" }));
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      expect((await screen.findAllByText("Election package restored.")).length).toBeGreaterThan(0);
      await act(async () => {});
      expect(screen.queryByRole("button", { name: /^Election package/ })).toBeNull();
    });

    it("shows a nested collection again when its parent was still loading at Undo", async () => {
      const parentId = "c".repeat(64);
      const nested = { ...withDeletion(0).collection, parentId };
      mocks.listItems.mockImplementation(async (_token: string, query: { collectionId: string }) =>
        query.collectionId === parentId
          ? { ...detail(), collection: { ...detail().collection, id: parentId, name: "Parent" }, path: [] }
          : { ...detail(), collection: nested, path: [{ id: parentId, name: "Parent" }] });
      const listPage = (collections: unknown[]) => ({ success: true, collections, nextCursor: null, hasMore: false });
      let answerOldRead!: (page: unknown) => void;
      let reads = 0;
      mocks.list.mockImplementation((_token: string, query: { parentId?: string }) => {
        if (query.parentId !== parentId) return Promise.resolve(listPage([]));
        reads += 1;
        return reads === 1 ? new Promise((resolve) => { answerOldRead = resolve; }) : Promise.resolve(listPage([nested]));
      });
      mocks.remove.mockResolvedValue({ success: true, changed: true, replayed: false, version: 2 });
      mocks.mutate.mockResolvedValue({ success: true, changed: true, replayed: false, collection: nested });
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: "More collection actions" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete collection" }));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete collection" }));
      await waitFor(() => expect(reads).toBe(1));
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      expect(await screen.findByRole("button", { name: /^Election package/ })).toBeVisible();
      await act(async () => { answerOldRead(listPage([])); });
      expect(screen.getByRole("button", { name: /^Election package/ })).toBeVisible();
    });

    it("waits with Load more while Undo reads the list again", async () => {
      const listPage = (collections: unknown[], nextCursor: string | null = null) => ({
        success: true, collections, nextCursor, hasMore: Boolean(nextCursor) });
      const restored = { ...withDeletion(4, "archived").collection, version: 3 };
      const other = { ...restored, id: "d".repeat(64), name: "Other package" };
      let restoring = false;
      let answerRefresh!: () => void;
      mocks.list.mockImplementation((_token: string, { scope, cursor }: { scope: string; cursor?: string }) => {
        if (scope !== "all_staff") return Promise.resolve(listPage([]));
        if (cursor === "new-cursor") return Promise.resolve(listPage([{ ...other, id: "e".repeat(64), name: "Last package" }]));
        if (!restoring) return Promise.resolve(listPage([other], "old-cursor"));
        return new Promise((resolve) => { answerRefresh = () => resolve(listPage([restored, other], "new-cursor")); });
      });
      mocks.listItems.mockResolvedValue(withDeletion(4, "archived"));
      mocks.remove.mockResolvedValue({ success: true, changed: true, replayed: false, version: 2 });
      mocks.mutate.mockImplementation(async () => {
        restoring = true;
        return { success: true, changed: true, replayed: false, collection: restored };
      });
      renderLibrary(`/media/collections/${collectionId}?show=archived&scope=all_staff`);
      fireEvent.click(await screen.findByRole("button", { name: "Delete collection" }));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete collection" }));
      const more = await screen.findByRole("button", { name: "Load more all-staff collections" });
      expect(more).toBeEnabled();
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      await waitFor(() => expect(more).toBeDisabled());
      expect(screen.getByRole("button", { name: /^Other package/ })).toBeVisible();
      await act(async () => answerRefresh());
      expect(await screen.findByRole("button", { name: /^Election package/ })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Load more all-staff collections" }));
      expect(await screen.findByRole("button", { name: /^Last package/ })).toBeVisible();
      const cursors = mocks.list.mock.calls.map(([, query]) => (query as { cursor?: string }).cursor).filter(Boolean);
      expect(cursors).toEqual(["new-cursor"]);
    });

    it("offers a delete once the last item is removed, and takes it back with Undo", async () => {
      const ref = { backend: "r2" as const, id: "last-image" };
      mocks.listItems.mockResolvedValue({ ...withDeletion(1), items: [
        { ref, addedAt: "2026-09-22T12:00:00Z", available: true, asset: imageAsset(ref.id, "Last image") } ] });
      const change = { success: true, collectionId, changed: true, replayed: false, version: 1, changedRefs: [ref] };
      mocks.setItems
        .mockResolvedValueOnce({ ...change, membershipVersion: 4 })
        .mockResolvedValueOnce({ ...change, membershipVersion: 5 });
      renderLibrary(`/media/collections/${collectionId}`);
      const deleteItem = async () => {
        fireEvent.click(await screen.findByRole("button", { name: "More collection actions" }));
        return screen.getByRole("menuitem", { name: /^Delete collection/ });
      };
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Last image" }));
      fireEvent.click(screen.getByRole("button", { name: "Remove from collection" }));
      const undo = await screen.findByRole("button", { name: "Undo" });
      fireEvent.click(await deleteItem());
      const dialog = screen.getByRole("dialog", { name: "Delete Election package?" });
      expect(within(dialog).getByText("This collection has no items.")).toBeVisible();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      fireEvent.click(undo);
      expect(await screen.findByRole("checkbox", { name: "Select Last image" })).toBeInTheDocument();
      expect(await deleteItem()).toHaveTextContent("This collection has 1 item. Archive it first, then delete it.");
    });

    it("points to the recycle bin when Undo cannot confirm the restore", async () => {
      mocks.listItems.mockResolvedValue(withDeletion(0));
      mocks.remove.mockResolvedValue({ success: true, changed: true, replayed: false, version: 2 });
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: "More collection actions" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete collection" }));
      const dialog = screen.getByRole("dialog", { name: "Delete Election package?" });
      expect(within(dialog).getByText("This collection has no items.")).toBeVisible();
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete collection" }));
      mocks.mutate.mockRejectedValue(new HttpError(409, "This collection changed"));
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      expect((await screen.findAllByText(/This collection changed in the recycle bin/)).length).toBeGreaterThan(0);
      expect(screen.getByRole("button", { name: "Open recycle bin" })).toBeVisible();
    });

    it("asks to archive a collection with items first", async () => {
      mocks.listItems.mockResolvedValue(withDeletion(1));
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: "More collection actions" }));
      const item = screen.getByRole("menuitem", { name: /Delete collection/ });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveTextContent("This collection has 1 item. Archive it first, then delete it.");
      fireEvent.click(item);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("keeps the dialog open with the reason when the server refuses", async () => {
      mocks.listItems.mockResolvedValue(withDeletion(2, "archived"));
      mocks.remove.mockRejectedValue(new HttpError(409,
        "Move or delete the collections inside this one first, archived ones too", { code: "media_collection_not_empty" }));
      const { router } = renderLibrary(`/media/collections/${collectionId}?show=archived`);
      fireEvent.click(await screen.findByRole("button", { name: "Delete collection" }));
      const dialog = screen.getByRole("dialog", { name: "Delete Election package?" });
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete collection" }));
      expect(await within(dialog).findByText(/Move or delete the collections inside this one first/)).toBeVisible();
      expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`);
    });

    it.each([[true, 1], [false, 0]])("says that a linked collection was deleted (can restore: %s)", async (canRestore, buttons) => {
      mocks.listItems.mockRejectedValue(new HttpError(404, "This collection was deleted", {
        code: "media_collection_deleted", canRestore }));
      renderLibrary(`/media/collections/${collectionId}`);
      expect(await screen.findByText("This collection was deleted")).toBeVisible();
      expect(screen.getByText(/Its files are still in the media library/)).toBeVisible();
      expect(screen.queryAllByRole("button", { name: "Open recycle bin" })).toHaveLength(buttons);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    });
  });

  it("clears an archive confirmation when another collection opens", async () => {
    mocks.listItems.mockImplementation(async (_token: string, query: { collectionId: string }) => ({
      ...detail(),
      collection: { ...detail().collection, id: query.collectionId },
    }));
    const { router } = renderLibrary(`/media/collections/${privateCollectionId}`);
    expect(within(await openArchive()).getByText(/does not archive or delete any file/)).toBeInTheDocument();
    await act(async () => { await router.navigate(`/media/collections/${collectionId}`); });

    await waitFor(() => expect(mocks.listItems).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByRole("button", { name: "More collection actions" })).toBeEnabled();
  });

  it("removes an unavailable reference without an asset delete or upload", async () => {
    renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Remove unavailable item from collection" }));
    await waitFor(() => expect(mocks.setItems).toHaveBeenCalledWith("token-a", expect.objectContaining({
      collectionId,
      baseMembershipVersion: 3,
      present: false,
      refs: [{ backend: "s3", sourceId: "video-library", id: "private-video" }],
    })));
    expect(screen.getByText(/does not delete or change the file/)).toBeInTheDocument();
    expect(screen.queryByText("Unavailable item")).toBeNull();
    expect(mocks.listItems).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Files" })).toHaveFocus());
  });

  it("removes selected full references in one bounded membership request", async () => {
    const r2 = { backend: "r2" as const, id: "private-video" };
    const s3 = { backend: "s3" as const, sourceId: "video-library", id: "private-video" };
    mocks.listItems.mockResolvedValue({ ...detail(), collection: { ...detail().collection, itemCount: 2 }, items: [
      { ref: r2, addedAt: "2026-09-22T12:00:00Z", available: false },
      { ref: s3, addedAt: "2026-09-22T12:00:00Z", available: false },
    ] });
    renderLibrary(`/media/collections/${collectionId}`);
    const marks = await screen.findAllByRole("checkbox", { name: "Select unavailable collection item" });
    expect(marks[1]).toHaveAttribute("tabindex", "-1");
    // A card's "..." would only repeat its checkbox and Remove button, so one unavailable card has none.
    expect(screen.queryAllByRole("button", { name: "More actions: Unavailable item" })).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: "Remove unavailable item from collection" })[1]).toHaveAttribute("tabindex", "-1");
    fireEvent.click(screen.getByRole("button", { name: "Display" }));
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Display" }), { key: "Escape" });
    const listMenus = screen.getAllByRole("button", { name: "More actions: Unavailable item" });
    expect(listMenus[1]).toHaveAttribute("tabindex", "-1");
    screen.getAllByRole("checkbox", { name: "Select unavailable collection item" }).forEach(mark => fireEvent.click(mark));
    fireEvent.click(screen.getByRole("button", { name: "Remove from collection" }));
    await waitFor(() => expect(mocks.setItems).toHaveBeenCalledWith("token-a", expect.objectContaining({
      collectionId, present: false, baseMembershipVersion: 3, refs: [r2, s3],
    })));
    expect(mocks.setItems).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryAllByText("Unavailable item")).toHaveLength(0));
  });

  describe("while other files come into the open collection or leave it", () => {
    let ids: string[];
    let version: number;
    beforeEach(() => {
      ids = ["one", "two", "three"];
      version = 3;
      mocks.listItems.mockImplementation(async () => ({
        ...detail(),
        collection: { ...summary("all_staff"), membershipVersion: version, itemCount: ids.length },
        items: ids.map(id => ({ ref: { backend: "r2", id }, addedAt: "2026-09-22T12:00:00Z", available: true, asset: imageAsset(id, `Photo ${id}`) })),
      }));
      mocks.setItems.mockImplementation(async (_token: string, request: { baseMembershipVersion: number; refs: { id: string }[] }) => {
        if (request.baseMembershipVersion !== version) {
          throw new HttpError(409, "This collection changed.", {
            code: "media_collection_conflict", collection: { ...summary("all_staff"), membershipVersion: version },
          });
        }
        const changedRefs = request.refs.filter(ref => ids.includes(ref.id));
        ids = ids.filter(id => !request.refs.some(ref => ref.id === id));
        if (changedRefs.length) version += 1;
        return { success: true, collectionId, changed: changedRefs.length > 0, replayed: false, version: 1, membershipVersion: version, changedRefs };
      });
    });

    it("removes the chosen files and shows the upload that came in between", async () => {
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Photo one" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select Photo two" }));
      ids = ["upload", ...ids];
      version += 1;
      fireEvent.click(screen.getByRole("button", { name: "Remove from collection" }));

      expect(await screen.findByRole("checkbox", { name: "Select Photo upload" })).toBeInTheDocument();
      expect(ids).toEqual(["upload", "three"]);
      expect(screen.queryByRole("checkbox", { name: "Select Photo one" })).toBeNull();
      expect(screen.queryByText(/Collection items changed/)).toBeNull();
      expect(new Set(mocks.setItems.mock.calls.map(([, request]) => request.requestId)).size).toBe(2);
    });

    it.each([[["two"]], [["one", "two"]]])("drops the files that a colleague removed in between (%s)", async removed => {
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Photo one" }));
      ids = ids.filter(id => !removed.includes(id));
      version += 1;
      fireEvent.click(screen.getByRole("button", { name: "Remove from collection" }));

      await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Select Photo two" })).toBeNull());
      expect(screen.queryByRole("checkbox", { name: "Select Photo one" })).toBeNull();
      expect(screen.getByRole("checkbox", { name: "Select Photo three" })).toBeInTheDocument();
    });

    it("keeps the ticks when an upload lands", async () => {
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Photo one" }));
      ids = ["upload", ...ids];
      version += 1;
      act(() => noteCollectionAddition(collectionId));
      expect(await screen.findByRole("checkbox", { name: "Select Photo upload" })).not.toBeChecked();
      expect(screen.getByRole("checkbox", { name: "Select Photo one" })).toBeChecked();
    });
  });

  it("restores only confirmed removed references with one version-bound Undo", async () => {
    const r2 = { backend: "r2" as const, id: "private-video" };
    const s3 = { backend: "s3" as const, sourceId: "video-library", id: "private-video" };
    mocks.listItems.mockResolvedValue({ ...detail(), collection: { ...summary("private"), itemCount: 2 }, items: [
      { ref: r2, addedAt: "2026-09-22T12:00:00Z", available: true, asset: imageAsset(r2.id, "Package image") },
      { ref: s3, addedAt: "2026-09-22T12:00:00Z", available: false },
    ] });
    mocks.setItems
      .mockResolvedValueOnce({
        success: true, collectionId: privateCollectionId, changed: true, replayed: false,
        version: 1, membershipVersion: 4, changedRefs: [r2], hiddenChangedCount: 1,
      })
      .mockResolvedValueOnce({
        success: true, collectionId: privateCollectionId, changed: true, replayed: false,
        version: 1, membershipVersion: 5, changedRefs: [r2],
      });
    renderLibrary(`/media/collections/${privateCollectionId}`);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Package image" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select unavailable collection item" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove from collection" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(screen.getByRole("region", { name: "Notifications" })).toHaveTextContent("1 item could not be restored with Undo.");
    fireEvent.click(undo);
    fireEvent.click(undo);

    await waitFor(() => expect(mocks.setItems).toHaveBeenCalledTimes(2));
    const first = mocks.setItems.mock.calls[0][1] as { requestId: string };
    expect(mocks.setItems.mock.calls[1][1]).toEqual(expect.objectContaining({
      collectionId: privateCollectionId,
      baseMembershipVersion: 4,
      present: true,
      refs: [r2],
    }));
    expect(mocks.setItems.mock.calls[1][1].requestId).not.toBe(first.requestId);
    await waitFor(() => expect(screen.getAllByText("1 item restored to Election package.")).toHaveLength(2));
    expect(screen.getByRole("checkbox", { name: "Select Package image" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Select unavailable collection item" })).toBeNull();
    expect(mocks.listItems).toHaveBeenCalledOnce();
  });

  it("reloads once and consumes a conflicting remove Undo", async () => {
    const ref = { backend: "r2" as const, id: "private-video" };
    mocks.listItems.mockResolvedValue({ ...detail(), collection: summary("private"), items: [
      { ref, addedAt: "2026-09-22T12:00:00Z", available: true, asset: imageAsset(ref.id, "Package image") },
    ] });
    mocks.setItems
      .mockResolvedValueOnce({
        success: true, collectionId: privateCollectionId, changed: true, replayed: false,
        version: 1, membershipVersion: 4, changedRefs: [ref],
      })
      .mockRejectedValueOnce(new HttpError(409, "Conflict"));
    renderLibrary(`/media/collections/${privateCollectionId}`);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Package image" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove from collection" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

    expect(await screen.findByText(/changed before Undo/)).toBeInTheDocument();
    await waitFor(() => expect(mocks.listItems).toHaveBeenCalledTimes(2));
    expect(mocks.setItems).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("announces and clears collection selection with focus on the last card", async () => {
    renderLibrary(`/media/collections/${collectionId}`);
    const mark = await screen.findByRole("checkbox", { name: "Select unavailable collection item" });
    fireEvent.click(mark);
    // The page has a second status region, for downloads.
    const statuses = () => screen.getAllByRole("status").map(region => region.textContent);
    expect(statuses()).toContain("1 selected");
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(statuses()).toContain("No items selected");
    await waitFor(() => expect(screen.getByRole("button", { name: "Unavailable item" })).toHaveFocus());
  });

  it("keeps a failed item removal visible after a blocked exit", async () => {
    let failRemoval!: (reason: Error) => void;
    mocks.setItems.mockImplementationOnce(() => new Promise((_resolve, reject) => { failRemoval = reject; }));
    const { router } = renderLibrary(`/media/collections/${collectionId}`);
    await screen.findByRole("button", { name: "Unavailable item" });
    fireEvent.click(screen.getByRole("button", { name: "Display" }));
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Display" }), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "More actions: Unavailable item" }));
    // The row's checkbox selects it, so its menu offers only what the row lacks.
    expect(screen.queryByRole("menuitem", { name: /^(Select|Deselect)$/ })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove from collection" }));
    await waitFor(() => expect(mocks.setItems).toHaveBeenCalledTimes(1));
    await act(async () => { await router.navigate("/media/collections"); });
    await act(async () => { failRemoval(new Error("Connection lost")); });

    expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`);
    expect(screen.getByText("Connection lost")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More actions: Unavailable item" }));
    const retry = await screen.findByRole("menuitem", { name: "Remove from collection" });
    expect(retry).toBeEnabled();
    expect(retry).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.setItems).toHaveBeenCalledTimes(2));
  });

  it("keeps a failed archive visible after a blocked exit", async () => {
    let failArchive!: (reason: Error) => void;
    mocks.mutate.mockImplementationOnce(() => new Promise((_resolve, reject) => { failArchive = reject; }));
    const { router } = renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.click(within(await openArchive()).getByRole("button", { name: "Archive collection" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(1));
    await act(async () => { await router.navigate("/media/collections"); });
    await act(async () => { failArchive(new Error("Connection lost")); });

    expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`);
    expect(screen.getByText("Connection lost")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Archive collection" })).toBeEnabled();
  });

  it("saves personal pins only for the active account", async () => {
    const { router } = renderLibrary();
    const pins = await screen.findAllByRole("button", { name: /Pin Election package/ });
    expect(pins[0]).toHaveAttribute("aria-pressed", "false");
    expect(pins[0]).toHaveTextContent("");
    fireEvent.click(pins[0]);
    await waitFor(() => expect(mocks.savePins).toHaveBeenCalledWith("staff-a", privateCollectionId, true));
    expect(router.state.location.pathname).toBe("/media/collections");
    expect(await screen.findByRole("button", { name: `Unpin Election package` })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /Election packagePrivateCurrent campaign files/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/media/collections/${privateCollectionId}`));
  });

  it("names pins on keyboard focus and shows text when requested", async () => {
    const first = renderLibrary();
    const pin = (await screen.findAllByRole("button", { name: /Pin Election package/ }))[0];
    fireEvent.focus(pin);
    expect(await screen.findByRole("tooltip", { hidden: true })).toHaveTextContent("Pin Election package");
    first.unmount();
    renderLibrary("/media/collections", true, "staff-a", "text");
    expect((await screen.findAllByRole("button", { name: /Pin Election package/ }))[0]).toHaveTextContent("Pin");
  });

  it("opens a pinned collection ahead of its regular page and shows it only once when that page loads", async () => {
    const laterPin = { ...summary("all_staff"), id: "c".repeat(64), name: "Weekend package" };
    mocks.loadPins.mockResolvedValue({ version: 1, ids: [laterPin.id] });
    mocks.list.mockImplementation(async (_token: string, query: { scope: MediaCollectionListScope; cursor?: string; pinnedIds?: string[] }) => {
      if (query.scope === "shared") return { collections: [], nextCursor: null };
      if (query.cursor) return { collections: [laterPin], nextCursor: null };
      return {
        collections: [summary(query.scope)],
        pinnedCollections: query.pinnedIds?.includes(laterPin.id) ? [laterPin] : [],
        nextCursor: query.scope === "all_staff" ? "next-page" : null,
      };
    });
    const { router } = renderLibrary();
    const grid = await screen.findByRole("list");
    const openPin = within(grid).getByRole("button", { name: /^Weekend package/ });
    expect(within(grid).getAllByRole("listitem")[0]).toContainElement(openPin);
    fireEvent.click(openPin);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/media/collections/${laterPin.id}`));
    fireEvent.click(screen.getByRole("button", { name: "All collections" }));
    fireEvent.click(await screen.findByRole("button", { name: "Load more all-staff collections" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Load more all-staff collections" })).toBeNull());
    expect(screen.getAllByRole("button", { name: /^Weekend package/ })).toHaveLength(1);
  });

  it("does not offer the image library to a staff role that cannot open it", async () => {
    mocks.listItems.mockResolvedValue({ ...detail(), collection: summary("private"), items: [] });
    renderLibrary(`/media/collections/${privateCollectionId}`, false);
    expect(await screen.findByText("This collection is empty")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Browse images" })).toBeNull();
    expect(screen.getByRole("button", { name: "Browse videos" })).toBeEnabled();
  });

  it("does not call a shared collection empty when no items are accessible", async () => {
    mocks.listItems.mockResolvedValue({ ...detail(), collection: { ...summary("all_staff"), itemCount: undefined }, items: [] });
    renderLibrary(`/media/collections/${collectionId}`);
    expect(await screen.findByText("No accessible items to show")).toBeInTheDocument();
    expect(screen.queryByText("This collection is empty")).toBeNull();
  });

  it("tells a colleague whether a shared collection is empty or holds files that they cannot open", async () => {
    const shared = { ...detail(), collection: { ...summary("all_staff"), itemCount: undefined }, items: [] };
    const subclips = [{ ref: { backend: "subclip", id: "range" }, available: true, addedAt: "2026-09-29T00:00:00Z",
      subclip: { name: "Opening", fileVersion: "1", inMs: 1000, outMs: 4000, state: "current" } }];
    const hidden = "Some files here may need access that you do not have.";
    for (const [page, text] of [
      [{ ...shared, withheld: false }, "This collection is empty"],
      [{ ...shared, withheld: true }, hidden],
      [{ ...shared, subclips, withheld: false }, "Empty"],
      [{ ...shared, subclips, withheld: true }, hidden],
    ] as const) {
      mocks.listItems.mockResolvedValue(page);
      const { unmount } = renderLibrary(`/media/collections/${collectionId}`);
      expect(await screen.findByText((content) => content.startsWith(text))).toBeInTheDocument();
      if ("subclips" in page) expect(screen.getByText(/0:01 to 0:04/)).toBeInTheDocument();
      unmount();
    }
  });

  it("can load another shared page when the first has no accessible items", async () => {
    mocks.listItems.mockResolvedValueOnce({ ...detail(), collection: { ...summary("all_staff"), itemCount: undefined },
      items: [], nextCursor: "next-visible-page", hasMore: true })
      .mockResolvedValueOnce({ ...detail(), items: [], nextCursor: null, hasMore: false });
    renderLibrary(`/media/collections/${collectionId}`);
    expect(await screen.findByText("No accessible items to show")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load more items" }));
    await waitFor(() => expect(mocks.listItems).toHaveBeenCalledWith("token-a", {
      collectionId, cursor: "next-visible-page", limit: 30,
    }));
  });

  it("releases a stale load-more state when the list filter changes", async () => {
    let releaseStalePage!: (value: unknown) => void;
    const stalePage = new Promise(resolve => { releaseStalePage = resolve; });
    mocks.list.mockImplementation(async (_token: string, query: { scope: MediaCollectionListScope; lifecycle: string; cursor?: string }) => {
      if (query.scope === "shared") return { success: true, collections: [], nextCursor: null, hasMore: false };
      if (query.cursor === "active-private-page-2") return stalePage;
      return {
        success: true,
        collections: [summary(query.scope)],
        nextCursor: query.scope === "private" ? `${query.lifecycle}-private-page-2` : null,
        hasMore: query.scope === "private",
      };
    });
    renderLibrary();
    const loadMore = await screen.findByRole("button", { name: "Load more private collections" });
    fireEvent.click(loadMore);
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Filter" })).getByRole("button", { name: "Status" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Archived" }));

    expect(await screen.findByRole("button", { name: "Load more private collections" })).toBeEnabled();
    releaseStalePage({ success: true, collections: [], nextCursor: null, hasMore: false });
  });

  it("shows an access-change state instead of an empty library", async () => {
    mocks.list.mockRejectedValue(new HttpError(403, "Forbidden"));
    renderLibrary();
    expect(await screen.findByText(/Your collection access changed/)).toBeInTheDocument();
    expect(screen.queryByText("No active collections")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("filters the loaded scopes without a new list request", async () => {
    renderLibrary();
    expect(await screen.findAllByRole("button", { name: /Pin Election package/ })).toHaveLength(2);
    expect(mocks.list).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Filter" })).getByRole("button", { name: "Scope" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Private" }));
    expect(screen.getAllByRole("button", { name: /Pin Election package/ })).toHaveLength(1);
    expect(screen.getByText("on this page")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledTimes(3);
  });

  it("loads a personal collection view into the canonical URL", async () => {
    mocks.loadViews.mockResolvedValue([{
      id: "archived-shared",
      name: "Archived shared",
      surface: "collections",
      query: "show=archived&scope=all_staff",
    }]);
    const { router } = renderLibrary("/media/collections?scope=private", true, "saved-view-user");
    await screen.findByRole("button", { name: "Filter, 1 applied" });

    fireEvent.click(screen.getByRole("button", { name: "Filter, 1 applied" }));
    fireEvent.click(await within(screen.getByRole("dialog", { name: "Filter" }))
      .findByRole("button", { name: "Archived shared" }));

    await waitFor(() => expect(router.state.location.search)
      .toBe("?show=archived&scope=all_staff&view=archived-shared"));
    expect(mocks.loadViews).toHaveBeenCalledWith("saved-view-user");
    expect(mocks.mutateViews).not.toHaveBeenCalled();
  });

  it.each([1280, 390])("keeps saved-view request counts bounded at %ipx", async (width) => {
    setViewport(width);
    const savedView = {
      id: `archived-shared-${width}`,
      name: "Archived shared",
      surface: "collections" as const,
      query: "show=archived&scope=all_staff",
    };
    mocks.loadViews.mockResolvedValue([savedView]);
    mocks.mutateViews.mockImplementation(async (_userId, mutation) =>
      mutation.type === "add" ? [savedView, mutation.view] : [savedView]);
    const { router } = renderLibrary("/media/collections", true, `collections-count-${width}`);
    await screen.findAllByRole("button", { name: /Pin Election package/ });
    expect(mocks.list).toHaveBeenCalledTimes(3);
    expect(mocks.loadViews).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    await within(screen.getByRole("dialog", { name: "Filter" }))
      .findByRole("button", { name: "Archived shared" });
    expect(mocks.loadViews).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));

    fireEvent.click(screen.getByRole("button", { name: "Display" }));
    const display = screen.getByRole("dialog", { name: "Display" });
    expect(within(display).getByRole("button", { name: "Save as view" })).toBeEnabled();
    expect(mocks.loadViews).toHaveBeenCalledOnce();
    fireEvent.click(within(display).getByRole("button", { name: "Save as view" }));
    fireEvent.change(within(display).getByLabelText("Name"), { target: { value: `Active ${width}` } });
    fireEvent.click(within(display).getByRole("button", { name: "Save view" }));
    await waitFor(() => expect(mocks.mutateViews).toHaveBeenCalledOnce());
    fireEvent.keyDown(display, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    fireEvent.click(await within(screen.getByRole("dialog", { name: "Filter" }))
      .findByRole("button", { name: "Archived shared" }));
    await waitFor(() => expect(router.state.location.search)
      .toBe(`?show=archived&scope=all_staff&view=archived-shared-${width}`));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(6));

    expect(mocks.loadViews).toHaveBeenCalledOnce();
    expect(mocks.mutateViews).toHaveBeenCalledOnce();
  });

  it("keeps expanded collection filters and removes a missing view id", async () => {
    const { router } = renderLibrary(
      "/media/collections?show=archived&scope=all_staff&view=missing-view",
      true,
      "missing-view-user",
    );
    await screen.findByRole("button", { name: "Filter, 2 applied" });

    fireEvent.click(screen.getByRole("button", { name: "Filter, 2 applied" }));

    await waitFor(() => expect(router.state.location.search).toBe("?show=archived&scope=all_staff"));
    await waitFor(() => expect(screen.getByRole("region", { name: "Notifications" }))
      .toHaveTextContent("This saved view is no longer available. Current filters were kept."));
    expect(mocks.mutateViews).not.toHaveBeenCalled();
  });

  it("restores the canonical collection filters after Clear all without selection or a write", async () => {
    const { router } = renderLibrary("/media/collections?show=archived&scope=all_staff&asset=r2%3Aimage-a&cursor=stale&view=archived-shared");
    await screen.findByRole("button", { name: "Clear all" });

    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    const notice = await screen.findByRole("region", { name: "Notifications" });
    await within(notice).findByRole("button", { name: "Undo" });
    expect(notice).toHaveTextContent("Filters cleared.");
    fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(router.state.location.search).toBe("?show=archived&scope=all_staff"));
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(mocks.setItems).not.toHaveBeenCalled();
    expect(mocks.savePins).not.toHaveBeenCalled();
  });

  it("invalidates Clear all Undo after a later collection filter change", async () => {
    const { router } = renderLibrary("/media/collections?show=archived&scope=all_staff");
    fireEvent.click(await screen.findByRole("button", { name: "Clear all" }));
    const notice = await screen.findByRole("region", { name: "Notifications" });
    await within(notice).findByRole("button", { name: "Undo" });

    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Filter" })).getByRole("button", { name: "Status" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Archived" }));

    await waitFor(() => expect(router.state.location.search).toBe("?show=archived"));
    await waitFor(() => expect(within(notice).queryByRole("button", { name: "Undo" })).toBeNull());
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(mocks.setItems).not.toHaveBeenCalled();
    expect(mocks.savePins).not.toHaveBeenCalled();
  });

  it("clears a scope filter when only that scope is empty", async () => {
    mocks.list.mockImplementation(async (_token: string, query: { scope: MediaCollectionListScope }) => ({
      success: true, collections: query.scope === "all_staff" ? [summary("all_staff")] : [],
      nextCursor: null, hasMore: false,
    }));
    renderLibrary("/media/collections?scope=private");
    expect(await screen.findByText("No collections in this scope")).toBeInTheDocument();
    expect(screen.queryByText("No active collections")).toBeNull();
    expect(screen.queryByText("Create a private collection or one shared with all active staff.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear scope" }));
    expect(await screen.findByRole("button", { name: /Election packageAll staff/ })).toBeVisible();
    expect(mocks.list).toHaveBeenCalledTimes(3);
  });

  it("returns from detail to the same list filters", async () => {
    const { router } = renderLibrary(`/media/collections/${collectionId}?show=archived&scope=all_staff`);
    fireEvent.click(await screen.findByRole("button", { name: "All collections" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/media/collections"));
    expect(router.state.location.search).toBe("?show=archived&scope=all_staff");
  });

  it("refreshes a collection Quick Look binary after an external replacement", async () => {
    const ref = { backend: "s3" as const, sourceId: "video-library", id: "private-video" };
    const asset = { id: ref.id, sourceId: ref.sourceId, name: "News update", originalName: "news.mp4", mimeType: "video/mp4",
      kind: "video", sizeBytes: 1024, preview: "download_only", version: 1, fileVersion: "collection-v1",
      description: null, license: null, credit: null, tags: [], rightsStatus: "pending", createdAt: null, updatedAt: null } as SourceMediaAssetSummary;
    const fresh = { ...asset, name: "Corrected collection video", fileVersion: "collection-v2", version: 2 };
    mocks.listItems.mockResolvedValue({ ...detail(), items: [{ ref, asset, available: true, addedAt: "2026-09-29T00:00:00Z" }] });
    mocks.refreshAsset.mockResolvedValue({ success: true, records: [fresh], nextCursor: null, hasMore: false, total: 1 });
    renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.keyDown(await screen.findByRole("button", { name: /^News update, video/ }), { key: "y", ctrlKey: true });
    await screen.findByRole("dialog", { name: "Quick Look: News update" });
    fireEvent(window, new Event("focus"));
    expect(await screen.findByRole("dialog", { name: "Quick Look: Corrected collection video" })).toBeVisible();
    expect(mocks.refreshAsset).toHaveBeenCalledWith("token-a", { sourceId: ref.sourceId, assetId: ref.id });
  });

  it.each([false, true])("passes the source replacement capability to collection video viewers (%s)", async canReplace => {
    const ref = { backend: "s3" as const, sourceId: "video-library", id: "private-video" };
    const asset = { id: ref.id, sourceId: ref.sourceId, name: "News update", description: null,
      originalName: "news.mp4", mimeType: "video/mp4", kind: "video", sizeBytes: 1024,
      preview: "download_only", license: null, credit: null, tags: [], rightsStatus: "pending",
      version: 1, createdAt: null, updatedAt: null } as SourceMediaAssetSummary;
    mocks.listItems.mockResolvedValue({ ...detail(), items: [{ ref, asset, available: true, addedAt: "2026-09-29T00:00:00Z" }] });
    vi.mocked(listMediaSources).mockResolvedValue({ success: true, sources: [{ id: "video-library", label: "Videos", description: "Videos", mediaKind: "video",
      canBrowse: true, canUpload: false, canEditMetadata: true, canRequestProduction: false, canReplace }] });
    renderLibrary(`/media/collections/${collectionId}?asset=s3:video-library:private-video`);
    await waitFor(() => expect(screen.getByLabelText("Replacement capability")).toHaveTextContent(String(canReplace)));
  });

  it("lets a blocked collection viewer keep editing or discard once", async () => {
    const ref = { backend: "s3" as const, sourceId: "video-library", id: "private-video" };
    const asset = { id: ref.id, sourceId: ref.sourceId, name: "News update", description: null,
      originalName: "news.mp4", mimeType: "video/mp4", kind: "video", sizeBytes: 1024,
      preview: "download_only", license: null, credit: null, tags: [], rightsStatus: "pending",
      version: 1, createdAt: null, updatedAt: null } as SourceMediaAssetSummary;
    mocks.listItems.mockResolvedValue({ ...detail(), items: [{ ref, asset, available: true,
      addedAt: "2026-09-29T00:00:00Z" }] });
    const { router } = renderLibrary(`/media/collections/${collectionId}?asset=s3:video-library:private-video`);
    await screen.findByText("Video body");
    await waitFor(() => {
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);
    });
    await act(async () => { await router.navigate("/media/collections"); });
    expect(screen.getAllByRole("dialog", { name: "Leave with unsaved changes?" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`);
    await act(async () => { await router.navigate("/media/collections"); });
    fireEvent.click(screen.getByRole("button", { name: "Discard and leave" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/media/collections"));
  });

  it("shows one leave guard for an open collection subclip", async () => {
    const ref = { backend: "subclip" as const, id: "c".repeat(64) };
    const subclip = { name: "Interview opening", fileVersion: "d".repeat(32), inMs: 1251, outMs: 2702, state: "current" as const };
    mocks.listItems.mockResolvedValue({ ...detail(), items: [], subclips: [{
      ref, available: true, subclip, addedAt: "2026-11-22T10:00:00Z",
    }] });
    mocks.openSubclip.mockResolvedValue({ success: true, subclip, asset: { name: "Interview source" }, canRequestProduction: true });
    const { router } = renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Open clip Interview opening" }));
    await screen.findByRole("dialog", { name: "Interview source" });
    await waitFor(() => {
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);
    });

    await act(async () => { await router.navigate("/media/collections"); });
    expect(screen.getAllByRole("dialog", { name: "Leave with unsaved changes?" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`);

    await act(async () => { await router.navigate("/media/collections"); });
    fireEvent.click(screen.getByRole("button", { name: "Discard and leave" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/media/collections"));
  });

  it("closes a later-page viewer and clears its URL on membership reload", async () => {
    const first = { ref: { backend: "r2" as const, id: "first-image" }, available: true as const,
      asset: imageAsset("first-image", "First image"), addedAt: "2026-09-29T00:00:00Z" };
    const second = { ref: { backend: "r2" as const, id: "second-image" }, available: true as const,
      asset: imageAsset("second-image", "Second image"), addedAt: "2026-09-29T00:00:00Z" };
    mocks.listItems.mockImplementation(async (_token: string, query: { cursor?: string }) => ({
      ...detail(), collection: { ...detail().collection, itemCount: 2 },
      items: query.cursor ? [second] : [first],
      nextCursor: query.cursor ? null : "page-2", hasMore: !query.cursor,
    }));
    const { router } = renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Load more items" }));
    const secondButton = await screen.findByRole("button", { name: /^Second image, image/ });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Second image" }));
    fireEvent.click(secondButton);
    expect(await screen.findByRole("dialog", { name: "Second image" })).toBeVisible();
    expect(router.state.location.search).toContain("asset=r2%3Asecond-image");
    fireEvent.click(screen.getByRole("button", { name: "Reload asset" }));
    await waitFor(() => expect(mocks.listItems).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Second image" })).toBeNull());
    await waitFor(() => expect(screen.queryByRole("group", { name: "Collection selection" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("heading", { name: "Files" })).toHaveFocus());
    // The reload reads both loaded pages again, so the later item stays.
    expect(await screen.findByRole("button", { name: /^Second image, image/ })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Second image" })).toBeNull();
  });

  it("clears an off-page asset URL after the first membership page loads", async () => {
    const first = { ref: { backend: "r2" as const, id: "first-image" }, available: true as const,
      asset: imageAsset("first-image", "First image"), addedAt: "2026-09-29T00:00:00Z" };
    mocks.listItems.mockResolvedValue({ ...detail(), items: [first], nextCursor: "page-2", hasMore: true });
    const { router } = renderLibrary(`/media/collections/${collectionId}?asset=r2%3Asecond-image`);
    expect(await screen.findByRole("heading", { name: "Files" })).toBeVisible();
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Files" })).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.listItems).toHaveBeenCalledOnce();
  });
});

it("uses a newer server asset after a collection reload", () => {
  const ref = { backend: "r2" as const, id: "image-a" };
  const asset = (version: number) => ({ id: ref.id, version, name: `Version ${version}` }) as MediaAssetSummary;
  const items = [{ ref, available: true as const, asset: asset(3), addedAt: "2026-09-29T00:00:00Z" }];
  const overrides = new Map([["r2:image-a", asset(2)]]);
  expect(resolveCollectionAssetOverrides(items, overrides)[0]).toMatchObject({ asset: { name: "Version 3" } });
  expect(resolveCollectionAssetOverrides([{ ...items[0], asset: asset(1) }], overrides)[0])
    .toMatchObject({ asset: { name: "Version 2" } });
});


it("accepts a refreshed video rendition at the same metadata version", () => {
  const ref = { backend: "s3" as const, sourceId: "video-library", id: "video-a" };
  const current = { id: ref.id, sourceId: ref.sourceId, version: 3,
    viewingCopy: { state: "processing" } } as SourceMediaAssetSummary;
  const ready = { ...current, viewingCopy: { state: "ready" as const, durationSeconds: 15 } };
  const items = [{ ref, available: true as const, asset: current, addedAt: "2026-09-29T00:00:00Z" }];
  const overrides = new Map([[`s3:${ref.sourceId}:${ref.id}`, ready]]);

  expect(resolveCollectionAssetOverrides(items, overrides)[0]).toMatchObject({ asset: ready });
  const newer = { ...current, version: 4 };
  expect(resolveCollectionAssetOverrides([{ ...items[0], asset: newer }], overrides)[0]).toMatchObject({ asset: newer });
});

describe("collection permalinks", () => {
  it("rejects malformed collection IDs before requesting details", async () => {
    renderLibrary("/media/collections/not-a-collection-id");
    await screen.findByText("Collection unavailable");
    expect(mocks.listItems).not.toHaveBeenCalled();
  });

  it("copies an internal link without changing visibility", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    try {
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: "Copy link" }));
      fireEvent.click(await screen.findByRole("button", { name: "Copy" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/media/collections/${collectionId}`));
      expect(mocks.mutate).not.toHaveBeenCalled();
      expect(mocks.setItems).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});


it.each([403, 404])("hides collection details when its link is unavailable (%s)", async status => {
  mocks.listItems.mockRejectedValue(new HttpError(status, "Private collection name"));
  renderLibrary(`/media/collections/${collectionId}`);
  expect(await screen.findByText("This file is unavailable or you do not have access to it.")).toBeInTheDocument();
  expect(screen.queryByText("Private collection name")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Copy link" })).not.toBeInTheDocument();
});

describe("item order", () => {
  const record = (id: string, name: string) => ({
    ref: { backend: "r2" as const, id },
    addedAt: "2026-12-20T12:00:00Z",
    available: true as const,
    asset: imageAsset(id, name),
  });
  const page = (names: string[], extra: Partial<MediaCollectionItemPage> = {}): MediaCollectionItemPage =>
    ({ ...detail(), items: names.map((name) => record(name.toLowerCase(), name)), ...extra });
  const rest = (count: number) =>
    ({ remainingIds: Array.from({ length: count }, (_, index) => index.toString(16).padStart(64, "0")), hasMore: true });
  const tooLarge = () => new HttpError(409, "Too large", { code: "media_collection_sort_too_large" });
  const savedKey = "njpbs-admin:collection-item-sort:staff-a";
  const saved = () => JSON.parse(localStorage.getItem(savedKey) ?? "null");
  const queries = () => mocks.listItems.mock.calls.map(([, query]) => query);
  const shownNames = () =>
    screen.getAllByText(/^(Pier|Shore|Debate|Ballot)$/).map((element) => element.textContent)
      .filter((name, index, all) => all.indexOf(name) === index);
  beforeEach(() => localStorage.clear());

  async function chooseSort(label: string) {
    if (!screen.queryByRole("radio", { name: label })) fireEvent.click(screen.getByRole("button", { name: /^Sort/ }));
    fireEvent.click(await screen.findByRole("radio", { name: label }));
  }

  it("sorts in place, keeps the choice for the person and uses it for the next collection", async () => {
    mocks.listItems.mockResolvedValueOnce(page(["Shore", "Pier"]));
    const view = renderLibrary(`/media/collections/${collectionId}`);
    await screen.findByText("Shore");
    expect(queries()[0]).not.toHaveProperty("sort");
    let answer!: (value: MediaCollectionItemPage) => void;
    mocks.listItems.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await chooseSort("Name");
    await waitFor(() => expect(queries()).toHaveLength(2));
    expect(queries()[1]).toMatchObject({ sort: "name", direction: "asc", cursor: undefined });
    // The items stay on screen until the sorted ones arrive.
    expect(shownNames()).toEqual(["Shore", "Pier"]);
    expect(saved()).toBeNull();
    await act(async () => answer(page(["Pier", "Shore"])));
    await waitFor(() => expect(shownNames()).toEqual(["Pier", "Shore"]));
    expect(saved()).toEqual({ sort: "name", direction: "asc" });
    view.unmount();

    mocks.listItems.mockResolvedValue(page(["Pier", "Shore"]));
    const again = renderLibrary(`/media/collections/${collectionId}`);
    await screen.findByText("Pier");
    expect(queries().at(-1)).toMatchObject({ sort: "name", direction: "asc" });
    again.unmount();
    renderLibrary(`/media/collections/${collectionId}`, true, "staff-b");
    await screen.findByText("Pier");
    expect(queries().at(-1)).not.toHaveProperty("sort");
  });

  it("keeps the old order and choice when sorting fails", async () => {
    mocks.listItems.mockResolvedValueOnce(page(["Shore", "Pier"]));
    renderLibrary(`/media/collections/${collectionId}`);
    await screen.findByText("Shore");
    mocks.listItems.mockRejectedValueOnce(new Error("No connection"));
    await chooseSort("Type");
    expect(await screen.findByText("No connection")).toBeVisible();
    expect(shownNames()).toEqual(["Shore", "Pier"]);
    expect(screen.getByRole("radio", { name: "Date added" })).toBeChecked();
    expect(saved()).toBeNull();
    expect(mocks.listItems).toHaveBeenCalledTimes(2);
  });

  it("reads the newer order when an earlier one fails", async () => {
    mocks.listItems.mockResolvedValueOnce(page(["Shore", "Pier"]));
    renderLibrary(`/media/collections/${collectionId}`);
    await screen.findByText("Shore");
    let fail!: (error: Error) => void;
    mocks.listItems.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    await chooseSort("Name");
    await waitFor(() => expect(queries()).toHaveLength(2));
    await chooseSort("Type");
    mocks.listItems.mockResolvedValueOnce(page(["Pier", "Shore"]));
    await act(async () => fail(new Error("No connection")));
    await waitFor(() => expect(shownNames()).toEqual(["Pier", "Shore"]));
    expect(queries().at(-1)).toMatchObject({ sort: "type", direction: "asc" });
    expect(screen.queryByText("No connection")).toBeNull();
    expect(saved()).toEqual({ sort: "type", direction: "asc" });
  });

  it("keeps a file open that was opened while the new order loaded, and sorts after it closes", async () => {
    mocks.listItems.mockResolvedValueOnce(page(["Shore", "Pier"]));
    const { router } = renderLibrary(`/media/collections/${collectionId}`);
    await screen.findByText("Shore");
    let answer!: (value: MediaCollectionItemPage) => void;
    mocks.listItems.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await chooseSort("Name");
    await waitFor(() => expect(queries()).toHaveLength(2));
    await act(async () => { await router.navigate(`/media/collections/${collectionId}?asset=r2%3Ashore`); });
    expect(await screen.findByRole("dialog", { name: "Shore" })).toBeVisible();
    await act(async () => answer(page(["Pier"])));
    expect(screen.getByRole("dialog", { name: "Shore" })).toBeVisible();
    expect(queries()).toHaveLength(2);
    mocks.listItems.mockResolvedValueOnce(page(["Pier"]));
    await act(async () => { await router.navigate(`/media/collections/${collectionId}`); });
    await waitFor(() => expect(shownNames()).toEqual(["Pier"]));
    expect(queries()).toHaveLength(3);
    expect(saved()).toEqual({ sort: "name", direction: "asc" });
  });

  it("keeps Sort on a page that has only subclips", async () => {
    const subclips = [{
      ref: { backend: "subclip" as const, id: "one" }, addedAt: "2026-12-19T12:00:00Z", available: false as const,
    }];
    mocks.listItems.mockResolvedValue(page([], { subclips }));
    renderLibrary(`/media/collections/${collectionId}`);
    expect(await screen.findByRole("button", { name: /^Sort/ })).toBeVisible();
    expect(screen.queryByRole("grid", { name: "Collection media" })).toBeNull();
  });

  it("keeps unsaved details through Load more and a new order", async () => {
    mocks.listItems
      .mockResolvedValueOnce(page(["Shore"], { nextCursor: "page-2", hasMore: true }))
      .mockResolvedValue({ ...page(["Pier"]), collection: detail(2).collection });
    renderLibrary(`/media/collections/${collectionId}`);
    await openDetails();
    const name = screen.getByRole("textbox", { name: /Name/ });
    fireEvent.change(name, { target: { value: "My draft" } });
    fireEvent.click(screen.getByRole("button", { name: /Load more/ }));
    await screen.findByText("Pier");
    expect(name).toHaveValue("My draft");
    await chooseSort("Type");
    await waitFor(() => expect(shownNames()).toEqual(["Pier"]));
    expect(name).toHaveValue("My draft");
    mocks.mutate.mockRejectedValueOnce(new HttpError(409, "Changed", {}));
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalled());
    expect(mocks.mutate.mock.calls[0][1]).toMatchObject({ baseVersion: 1, name: "My draft" });
  });

  it("lists a collection that is too large by date added and keeps the saved choice", async () => {
    localStorage.setItem(savedKey, JSON.stringify({ sort: "name", direction: "asc" }));
    mocks.listItems.mockRejectedValueOnce(tooLarge()).mockResolvedValue(page(["Shore", "Pier"]));
    renderLibrary(`/media/collections/${collectionId}`);
    expect(await screen.findByText("Shore")).toBeVisible();
    expect(screen.getByText("Collections with more than 1,000 items can only be sorted by date added.")).toBeVisible();
    expect(queries()[1]).not.toHaveProperty("sort");
    expect(saved()).toEqual({ sort: "name", direction: "asc" });
    expect(mocks.listItems).toHaveBeenCalledTimes(2);
    await chooseSort("Oldest first");
    await waitFor(() => expect(queries().at(-1)).toMatchObject({ sort: "added", direction: "asc" }));
    await waitFor(() => expect(screen.queryByText(/more than 1,000 items/)).toBeNull());
  });

  it("puts an upload in its sorted place and keeps the loaded pages", async () => {
    localStorage.setItem(savedKey, JSON.stringify({ sort: "name", direction: "asc" }));
    mocks.listItems
      .mockResolvedValueOnce(page(["Ballot"], rest(31)))
      .mockResolvedValueOnce(page(["Shore"]))
      .mockResolvedValueOnce(page(["Ballot", "Debate"], rest(31)))
      .mockResolvedValueOnce(page(["Shore"]));
    renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.click(await screen.findByRole("button", { name: /Load more/ }));
    await screen.findByText("Shore");
    // The next page asks for its own items by id, and one more id is left after it.
    expect(queries()[1]).toEqual({ collectionId, itemIds: rest(30).remainingIds });
    expect(screen.getByRole("button", { name: /Load more/ })).toBeVisible();
    act(() => noteCollectionAddition(collectionId));
    await screen.findByText("Debate");
    expect(shownNames()).toEqual(["Ballot", "Debate", "Shore"]);
    expect(mocks.listItems).toHaveBeenCalledTimes(4);
  });

  it("reads the items again after an Undo that follows a new order", async () => {
    localStorage.setItem(savedKey, JSON.stringify({ sort: "name", direction: "asc" }));
    const gone = { ref: { backend: "r2" as const, id: "gone" }, addedAt: "2026-12-20T12:00:00Z", available: false as const };
    const after = (names: string[], membershipVersion: number) =>
      page(names, { collection: { ...detail().collection, membershipVersion } });
    mocks.listItems
      .mockResolvedValueOnce({ ...page([]), items: [...page(["Ballot", "Debate"]).items, gone] });
    mocks.setItems.mockResolvedValueOnce({
      success: true, changed: true, replayed: false, collectionId, membershipVersion: 4, changedRefs: [gone.ref],
    });
    renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Remove unavailable item from collection" }));
    await screen.findByRole("button", { name: "Undo" });
    expect(mocks.listItems).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Files" })).toHaveFocus());
    mocks.listItems.mockResolvedValueOnce(after(["Debate", "Ballot"], 4));
    await chooseSort("Z–A");
    await waitFor(() => expect(shownNames()).toEqual(["Debate", "Ballot"]));
    mocks.setItems.mockResolvedValueOnce({
      success: true, changed: true, replayed: false, collectionId, membershipVersion: 5, changedRefs: [gone.ref],
    });
    mocks.listItems.mockResolvedValueOnce(after(["Shore", "Debate"], 5));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(shownNames()).toEqual(["Shore", "Debate"]));
    expect(queries().at(-1)).toMatchObject({ sort: "name", direction: "desc" });
  });

  it("keeps an unsaved name and the version it was written for when sorting finds a newer one", async () => {
    mocks.listItems.mockResolvedValueOnce(page(["Shore"]));
    renderLibrary(`/media/collections/${collectionId}`);
    await openDetails();
    const name = screen.getByRole("textbox", { name: /Name/ });
    fireEvent.change(name, { target: { value: "My draft" } });
    mocks.listItems.mockResolvedValueOnce({ ...page(["Pier"]), collection: detail(2).collection });
    await chooseSort("Type");
    await screen.findByText("Pier");
    expect(name).toHaveValue("My draft");
    mocks.mutate.mockRejectedValueOnce(new HttpError(409, "Changed", {}));
    mocks.listItems.mockResolvedValue({ ...page(["Pier"]), collection: detail(2).collection });
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalled());
    expect(mocks.mutate.mock.calls[0][1]).toMatchObject({ baseVersion: 1, name: "My draft" });
  });
});

describe("uploads that finish while the collection is open", () => {
  const record = (id: string, name: string) => ({
    ref: { backend: "r2" as const, id },
    addedAt: "2026-12-20T12:00:00Z",
    available: true as const,
    asset: imageAsset(id, name),
  });

  it("shows the new item in front of the loaded items without a reload", async () => {
    const first = { ...detail(), items: [record("shore", "Shore")], nextCursor: "page-2", hasMore: true };
    mocks.listItems.mockResolvedValueOnce(first);
    renderLibrary(`/media/collections/${collectionId}`);
    expect(await screen.findByText("Shore")).toBeVisible();

    mocks.listItems.mockResolvedValueOnce({
      ...first,
      collection: { ...first.collection, membershipVersion: 4, itemCount: 2 },
      items: [record("debate", "Debate"), record("shore", "Shore")],
    });
    act(() => noteCollectionAddition(collectionId));
    expect(await screen.findByText("Debate")).toBeVisible();
    expect(screen.getByText("Shore")).toBeVisible();
    expect(screen.getByText("2 loaded")).toBeVisible();
  });

  it("does not bring back an item that staff removed while the new items were read", async () => {
    const first = { ...detail(), items: [record("shore", "Shore"), record("pier", "Pier")] };
    mocks.listItems.mockResolvedValueOnce(first);
    renderLibrary(`/media/collections/${collectionId}`);
    expect(await screen.findByText("Pier")).toBeVisible();

    const answer = (membershipVersion: number, items: typeof first.items) => ({
      ...first, collection: { ...first.collection, membershipVersion }, items,
    });
    mocks.listItems
      .mockResolvedValueOnce(answer(2, [record("old", "Removed"), ...first.items]))
      .mockResolvedValueOnce(answer(5, [record("debate", "Debate"), ...first.items]));
    act(() => noteCollectionAddition(collectionId));
    expect(await screen.findByText("Debate")).toBeVisible();
    expect(screen.queryByText("Removed")).toBeNull();
  });

  it("keeps loaded subclip pages when only the new file is an item of the first page", async () => {
    const subclip = (id: string) => ({
      ref: { backend: "subclip" as const, id }, addedAt: "2026-12-19T12:00:00Z", available: false as const,
    });
    const first = { ...detail(), items: [], subclips: [subclip("one")], nextCursor: "page-2", hasMore: true };
    mocks.listItems
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ ...first, items: [record("pier", "Pier")], subclips: [], nextCursor: null, hasMore: false })
      .mockResolvedValueOnce({ ...first, items: [record("debate", "Debate")] });
    renderLibrary(`/media/collections/${collectionId}`);
    fireEvent.click(await screen.findByRole("button", { name: /Load more/ }));
    expect(await screen.findByText("Pier")).toBeVisible();
    act(() => noteCollectionAddition(collectionId));
    expect(await screen.findByText("Debate")).toBeVisible();
    expect(screen.getByText("Pier")).toBeVisible();
  });

  describe("nested collections", () => {
    const id = (digit: string) => digit.repeat(64);
    const folder = (digit: string, name: string, parentId: string | null = null): MediaCollectionSummary =>
      ({ ...summary("all_staff"), id: id(digit), name, parentId });
    const listPage = (collections: MediaCollectionSummary[], nextCursor: string | null = null) =>
      ({ success: true, collections, nextCursor, hasMore: nextCursor !== null });
    const nestedDetail = () => ({
      ...detail(),
      collection: { ...detail().collection, parentId: id("1") },
      path: [{ id: id("1"), name: "Elections" }],
    });
    /** Answers each level by parent id: null is the top level. */
    function serveLevels(levels: Record<string, MediaCollectionSummary[]>) {
      mocks.list.mockImplementation(async (_token: string, query: { scope?: string; parentId?: string | null }) =>
        listPage(query.scope === "private" || query.scope === "shared" ? [] : (levels[String(query.parentId)] ?? [])));
    }

    it("lists the top level when active and every level when archived", async () => {
      renderLibrary();
      await screen.findAllByRole("button", { name: /^Election package/ });
      // A shared collection can be at any level of its owner's tree, so that list has no level.
      expect(mocks.list.mock.calls.map(([, query]) => [query.scope, query.parentId]))
        .toEqual(expect.arrayContaining([["private", null], ["shared", null], ["all_staff", null]]));
      mocks.list.mockClear();
      renderLibrary("/media/collections?show=archived");
      await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(3));
      for (const [, query] of mocks.list.mock.calls) expect(query).not.toHaveProperty("parentId");
    });

    it("shows the path and pages the collections inside, and opens one", async () => {
      mocks.listItems.mockResolvedValue(nestedDetail());
      mocks.list
        .mockResolvedValueOnce(listPage([folder("2", "Debates", collectionId)], "inside-2"))
        .mockResolvedValueOnce(listPage([folder("3", "Ballots", collectionId)]));
      const { router } = renderLibrary(`/media/collections/${collectionId}?scope=all_staff`);
      const inside = await screen.findByRole("region", { name: "Collections inside" });
      fireEvent.click(within(inside).getByRole("button", { name: "Load more collections" }));
      await within(inside).findByRole("button", { name: /^Ballots/ });
      expect(mocks.list.mock.calls.map(([, query]) => query)).toEqual([
        { parentId: collectionId, lifecycle: "active", cursor: undefined, limit: 30 },
        { parentId: collectionId, lifecycle: "active", cursor: "inside-2", limit: 30 },
      ]);
      expect(within(inside).queryByRole("button", { name: "Load more collections" })).toBeNull();
      expect(within(inside).getAllByRole("button", { name: /^(Ballots|Debates)/ }).map((card) => card.textContent))
        .toEqual([expect.stringContaining("Ballots"), expect.stringContaining("Debates")]);

      const path = screen.getByRole("navigation", { name: "Collection path" });
      fireEvent.click(within(path).getByRole("button", { name: "Elections" }));
      await waitFor(() => expect(router.state.location.pathname).toBe(`/media/collections/${id("1")}`));
      expect(router.state.location.search).toBe("?scope=all_staff");
    });

    it("says a card is empty, leaves out a missing description and keeps a real count", async () => {
      mocks.list.mockResolvedValue(listPage([
        { ...folder("2", "Debates", collectionId), description: "", itemCount: 0 },
        { ...folder("3", "Filled", collectionId), description: "", itemCount: 5 },
      ]));
      renderLibrary(`/media/collections/${collectionId}`);
      const inside = await screen.findByRole("region", { name: "Collections inside" });
      expect(within(inside).getByRole("button", { name: /^Debates/ })).toHaveTextContent(/^DebatesAll staffEmpty$/);
      expect(within(inside).getByRole("button", { name: /^Filled/ })).toHaveTextContent(/^FilledAll staff5 items$/);
    });

    it("keeps the path after more items load", async () => {
      mocks.list.mockResolvedValue(listPage([]));
      mocks.listItems
        .mockResolvedValueOnce({ ...nestedDetail(), nextCursor: "page-2", hasMore: true })
        .mockResolvedValueOnce({ ...detail(), items: [record("pier", "Pier")] });
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: /Load more/ }));
      expect(await screen.findByText("Pier")).toBeVisible();
      expect(screen.getByRole("button", { name: "Elections" })).toBeVisible();
    });

    it("creates inside the open collection, stays there, and explains a used name", async () => {
      mocks.list.mockResolvedValue(listPage([]));
      mocks.mutate.mockRejectedValueOnce(new HttpError(409, "A collection with this name is already here. Choose another name", {
        code: "media_collection_name_taken",
      }));
      const { router } = renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: "New collection inside" }));
      expect(screen.getByRole("heading", { name: "New collection inside Election package" })).toBeVisible();
      expect(screen.queryByLabelText("Who can see and organize it?")).toBeNull();
      const form = screen.getByRole("button", { name: "Create collection" }).closest("form")!;
      fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Debates" } });
      fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
      expect(await screen.findByText(/already here. Choose another name/)).toBeVisible();

      mocks.mutate.mockResolvedValueOnce({ success: true, changed: true, replayed: false,
        collection: folder("2", "Debates 2", collectionId) });
      fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Debates 2" } });
      fireEvent.click(screen.getByRole("button", { name: "Create collection" }));
      expect(await screen.findByRole("button", { name: /^Debates 2/ })).toBeVisible();
      expect(mocks.mutate).toHaveBeenLastCalledWith("token-a", expect.objectContaining({
        action: "create", scope: "all_staff", name: "Debates 2", parentId: collectionId,
      }));
      expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`);
      await waitFor(() => expect(screen.getByRole("heading", { name: "Collections inside" })).toHaveFocus());
    });

    it.each([
      { saved: "Create collection", kept: "Save collection details" },
      { saved: "Save collection details", kept: "Create collection" },
    ])("asks before leaving when $saved finishes and the other form has unsaved work", async ({ saved, kept }) => {
      mocks.list.mockResolvedValue(listPage([]));
      let finish!: (value: unknown) => void;
      mocks.mutate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      const { router } = renderLibrary(`/media/collections/${collectionId}`);
      await openDetails();
      fireEvent.click(screen.getByRole("button", { name: "New collection inside" }));
      const nameIn = (submit: string) =>
        within(screen.getByRole("button", { name: submit }).closest("form")!).getByLabelText("Name");
      fireEvent.change(nameIn("Create collection"), { target: { value: "Debates" } });
      fireEvent.change(nameIn("Save collection details"), { target: { value: "Renamed package" } });
      const draft = kept === "Create collection" ? "Debates" : "Renamed package";
      fireEvent.click(screen.getByRole("button", { name: saved }));
      await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(1));
      await act(async () => { await router.navigate("/media/collections"); });

      await act(async () => {
        finish({ success: true, changed: true, replayed: false, collection: saved === "Create collection"
          ? folder("2", "Debates", collectionId)
          : { ...detail(2).collection, name: "Renamed package" } });
      });
      expect(router.state.location.pathname).toBe(`/media/collections/${collectionId}`);
      expect(screen.getByRole("dialog", { name: "Leave with unsaved changes?" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
      expect(nameIn(kept)).toHaveValue(draft);
    });

    it("moves the collection once and keeps unsaved details", async () => {
      mocks.listItems.mockResolvedValue({ ...nestedDetail(), nextCursor: "page-2", hasMore: true });
      serveLevels({
        null: [folder("1", "Elections"), folder("4", "Archive")],
        [id("4")]: [folder("5", "2026", id("4")), { ...detail().collection, parentId: id("4") }],
      });
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.change(await openDetails(), { target: { value: "Unsaved name" } });
      fireEvent.click(screen.getByRole("button", { name: "Move" }));
      const dialog = await screen.findByRole("dialog", { name: "Move Election package" });
      fireEvent.click(await within(dialog).findByRole("button", { name: "Elections" }));
      expect(within(dialog).getByRole("button", { name: "Move here" })).toBeDisabled();
      expect(within(dialog).getByText("The collection is already here.")).toBeVisible();
      fireEvent.click(within(dialog).getByRole("button", { name: "All collections" }));
      fireEvent.click(await within(dialog).findByRole("button", { name: "Archive" }));
      expect(await within(dialog).findByRole("button", { name: "2026" })).toBeVisible();
      // The moved collection is not a destination for itself.
      expect(within(dialog).queryByRole("button", { name: "Election package" })).toBeNull();

      mocks.mutate.mockResolvedValue({ success: true, changed: true, replayed: false,
        collection: { ...detail(2).collection, name: "Election package", parentId: id("4") } });
      let finishPath!: (page: unknown) => void;
      mocks.listItems.mockImplementationOnce(() => new Promise((resolve) => { finishPath = resolve; }));
      const move = within(dialog).getByRole("button", { name: "Move here" });
      fireEvent.click(move);
      fireEvent.click(move);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(finishPath).toBeDefined());
      // An upload finishes while the page reads its new path. Its item count stays.
      mocks.listItems.mockResolvedValueOnce({ ...nestedDetail(),
        collection: { ...detail(2).collection, parentId: id("4"), membershipVersion: 8, itemCount: 2 } });
      act(() => noteCollectionAddition(collectionId));
      expect(await screen.findByText("1 of 2 items")).toBeVisible();
      await act(async () => finishPath({ ...nestedDetail(),
        path: [{ id: id("6"), name: "Past years" }, { id: id("4"), name: "Archive" }] }));
      expect(screen.getByText("1 of 2 items")).toBeVisible();
      expect(mocks.mutate).toHaveBeenCalledTimes(1);
      expect(mocks.mutate.mock.calls[0][1]).toMatchObject({ action: "move", collectionId, baseVersion: 1, parentId: id("4") });
      const path = screen.getByRole("navigation", { name: "Collection path" });
      expect(within(path).getByRole("button", { name: "Archive" })).toBeVisible();
      expect(within(path).queryByRole("button", { name: "Elections" })).toBeNull();
      // Another person moved the destination while the dialog was open: the server's path shows it.
      expect(within(path).getByRole("button", { name: "Past years" })).toBeVisible();
      expect(screen.getByLabelText("Name")).toHaveValue("Unsaved name");
      expect(mocks.listItems).toHaveBeenCalledWith("token-a", { collectionId, limit: 1 });
    });

    it("lists who gains and loses access before a move, and moves only after the person accepts", async () => {
      serveLevels({ null: [folder("4", "Archive")] });
      mocks.listItems.mockResolvedValue(nestedDetail());
      const refusal = (key: string, changes: object[]) =>
        new HttpError(409, "This move changes who can open the collection.", {
          code: "media_collection_access_change", access: { key, changes },
        });
      const jordan = { uid: "staff-b", name: "Jordan Avery", before: "organize", after: null };
      const riley = { uid: "staff-c", name: "Riley Chen", before: null, after: "view" };
      mocks.mutate.mockRejectedValueOnce(refusal("key-1", [jordan, riley]))
        .mockRejectedValueOnce(refusal("key-1", [jordan, riley]))
        .mockRejectedValueOnce(refusal("key-2", [riley]))
        .mockResolvedValueOnce({ success: true, changed: true, replayed: false,
          collection: { ...detail(2).collection, name: "Election package", parentId: id("4") } });
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: "Move" }));
      const dialog = await screen.findByRole("dialog", { name: "Move Election package" });
      const press = (name: string) => fireEvent.click(within(dialog).getByRole("button", { name }));
      fireEvent.click(await within(dialog).findByRole("button", { name: "Archive" }));
      press("Move here");
      const changes = within(await within(dialog).findByRole("list", { name: "Access changes" }));
      expect(changes.getAllByRole("listitem").map((row) => row.textContent))
        .toEqual(["Jordan AveryLoses access", "Riley ChenGets access: can view"]);
      expect(within(dialog).getByRole("heading", { name: "This move changes who has access" })).toHaveFocus();

      press("Choose another place");
      expect(within(dialog).queryByRole("list", { name: "Access changes" })).toBeNull();
      expect(within(dialog).getByRole("heading", { name: "Archive" })).toHaveFocus();
      press("Move here");
      await within(dialog).findByRole("list", { name: "Access changes" });
      // Someone changes the access while the person reads the list.
      press("Move and change access");
      expect(await within(dialog).findByText("Access changed while you were reading. Check the new list.")).toBeVisible();
      expect(within(dialog).queryByText("Jordan Avery")).toBeNull();
      press("Move and change access");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(mocks.mutate.mock.calls.map(([, body]) => body.accessKey)).toEqual([undefined, undefined, "key-1", "key-2"]);
      expect(screen.getAllByText("Election package moved to Archive.").length).toBeGreaterThan(0);
    });

    it("shows the path from the server when details are saved before it arrives", async () => {
      serveLevels({ null: [folder("4", "Archive")] });
      let finishPath!: (page: unknown) => void;
      mocks.listItems.mockResolvedValueOnce(nestedDetail())
        .mockImplementationOnce(() => new Promise((resolve) => { finishPath = resolve; }));
      const saved = (version: number, name: string) => ({ success: true, changed: true, replayed: false,
        collection: { ...detail(version).collection, name, parentId: id("4") } });
      mocks.mutate.mockResolvedValueOnce(saved(2, "Election package")).mockResolvedValueOnce(saved(3, "Renamed"));
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: "Move" }));
      const dialog = await screen.findByRole("dialog", { name: "Move Election package" });
      fireEvent.click(await within(dialog).findByRole("button", { name: "Archive" }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Move here" }));
      await waitFor(() => expect(finishPath).toBeDefined());
      fireEvent.change(await openDetails(), { target: { value: "Renamed" } });
      fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));
      expect(await screen.findByRole("heading", { name: "Renamed" })).toBeVisible();
      await act(async () => finishPath({ ...nestedDetail(),
        path: [{ id: id("6"), name: "Past years" }, { id: id("4"), name: "Archive" }] }));
      const path = screen.getByRole("navigation", { name: "Collection path" });
      expect(within(path).getByRole("button", { name: "Past years" })).toBeVisible();
    });

    it("lets the person leave while the page reads its path after a move", async () => {
      serveLevels({ null: [folder("4", "Archive")] });
      mocks.listItems.mockResolvedValueOnce(nestedDetail()).mockImplementationOnce(() => new Promise(() => {}));
      mocks.mutate.mockResolvedValue({ success: true, changed: true, replayed: false,
        collection: { ...detail(2).collection, name: "Election package", parentId: id("4") } });
      const { router } = renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: "Move" }));
      const dialog = await screen.findByRole("dialog", { name: "Move Election package" });
      fireEvent.click(await within(dialog).findByRole("button", { name: "Archive" }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Move here" }));
      await waitFor(() => expect(mocks.listItems).toHaveBeenCalledTimes(2));
      await act(async () => { await router.navigate("/media/collections"); });
      expect(router.state.location.pathname).toBe("/media/collections");
      expect(screen.queryByRole("dialog", { name: "Leave with unsaved changes?" })).toBeNull();
    });

    it("moves a file from the second page, adding it before removing it", async () => {
      serveLevels({ null: [folder("4", "Archive")] });
      mocks.listItems
        .mockResolvedValueOnce({ ...detail(), items: [record("shore", "Shore")], nextCursor: "page-2", hasMore: true })
        .mockResolvedValueOnce({ ...detail(), items: [record("pier", "Pier")] });
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("button", { name: /Load more/ }));
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Pier" }));
      const openMove = () => fireEvent.click(within(screen.getByRole("group", { name: "Collection selection" }))
        .getByRole("button", { name: "Move to collection" }));
      openMove();
      const dialog = await screen.findByRole("dialog", { name: "Move item to collection" });
      expect(within(dialog).getByRole("button", { name: "Move here" })).toBeDisabled();
      fireEvent.click(await within(dialog).findByRole("button", { name: /^Archive/ }));

      // The add lands and the removal does not: the file stays in both, and trying again finishes.
      const answer = { success: true, changed: true, replayed: false, version: 1, membershipVersion: 4 };
      mocks.setItems
        .mockResolvedValueOnce({ ...answer, collectionId: id("4") })
        .mockRejectedValueOnce(new Error("Connection lost"));
      fireEvent.click(within(dialog).getByRole("button", { name: "Move here" }));
      expect(await within(dialog).findByText(/are in Archive and still in this collection/)).toBeVisible();
      mocks.setItems
        .mockResolvedValueOnce({ ...answer, changed: false, collectionId: id("4") })
        .mockResolvedValueOnce({ ...answer, collectionId });
      fireEvent.click(within(dialog).getByRole("button", { name: "Move here" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      expect(mocks.setItems.mock.calls.map(([, body]) => [body.collectionId, body.present])).toEqual([
        [id("4"), true], [collectionId, false], [id("4"), true], [collectionId, false],
      ]);
      expect(screen.queryByText("Pier")).toBeNull();
      expect(screen.getByText("Shore")).toBeVisible();
      expect(screen.getAllByText("1 item moved to Archive.").length).toBeGreaterThan(0);
      expect(mocks.listItems).toHaveBeenCalledTimes(2);
    });

    it("stops a file move when the signed-in account changes before the retry", async () => {
      serveLevels({ null: [folder("4", "Archive")] });
      mocks.listItems.mockResolvedValue({ ...detail(), items: [record("pier", "Pier")] });
      // The account changes while the add waits, and the add then meets a membership conflict.
      mocks.setItems.mockImplementationOnce(async () => {
        resetUploadBatches();
        throw new HttpError(409, "This collection changed", {
          code: "media_collection_conflict", collection: { membershipVersion: 9 },
        });
      });
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Pier" }));
      fireEvent.click(within(screen.getByRole("group", { name: "Collection selection" }))
        .getByRole("button", { name: "Move to collection" }));
      const dialog = await screen.findByRole("dialog", { name: "Move item to collection" });
      fireEvent.click(await within(dialog).findByRole("button", { name: /^Archive/ }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Move here" }));
      expect(await within(dialog).findByText("Sign in again to move these files.")).toBeVisible();
      expect(mocks.setItems).toHaveBeenCalledTimes(1);
    });

    it("leaves the file where it is when the destination refuses it", async () => {
      serveLevels({ null: [folder("4", "Archive")] });
      mocks.listItems.mockResolvedValue({ ...detail(), items: [record("pier", "Pier")] });
      mocks.setItems.mockRejectedValue(new HttpError(409, "Archived collections cannot change items"));
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Pier" }));
      fireEvent.click(within(screen.getByRole("group", { name: "Collection selection" }))
        .getByRole("button", { name: "Move to collection" }));
      const dialog = await screen.findByRole("dialog", { name: "Move item to collection" });
      fireEvent.click(await within(dialog).findByRole("button", { name: /^Archive/ }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Move here" }));
      expect(await within(dialog).findByText("Archived collections cannot change items")).toBeVisible();
      expect(mocks.setItems).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Pier")).toBeInTheDocument();
    });

    it("explains why a collection with collections inside cannot be archived", async () => {
      mocks.list.mockResolvedValue(listPage([folder("2", "Debates", collectionId)]));
      mocks.mutate.mockRejectedValue(new HttpError(409, "Move or archive the collections inside this one first", {
        code: "media_collection_not_empty",
      }));
      renderLibrary(`/media/collections/${collectionId}`);
      fireEvent.click(within(await openArchive()).getByRole("button", { name: "Archive collection" }));
      expect(await screen.findByText("Move or archive the collections inside this one first")).toBeVisible();
    });

    it("offers no new or move action to a colleague or at the last level", async () => {
      mocks.list.mockResolvedValue(listPage([]));
      mocks.listItems.mockResolvedValue({ ...detail(),
        collection: { ...summary("private"), id: collectionId, access: "organize", shared: true, itemCount: undefined } });
      const shared = renderLibrary(`/media/collections/${collectionId}`);
      expect(await screen.findByRole("button", { name: "More collection actions" })).toBeVisible();
      expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
      expect(screen.getByText("Shared")).toBeVisible();
      expect(screen.queryByRole("button", { name: "Move" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Collections inside" })).toBeNull();
      shared.unmount();

      mocks.listItems.mockResolvedValue({ ...detail(),
        path: ["1", "2", "3", "4"].map((digit) => ({ id: id(digit), name: `Level ${digit}` })) });
      renderLibrary(`/media/collections/${collectionId}`);
      expect(await screen.findByText(/nested up to 5 levels/)).toBeVisible();
      expect(screen.queryByRole("button", { name: "New collection inside" })).toBeNull();
      expect(screen.getByRole("button", { name: "Move" })).toBeVisible();
    });
  });
});

describe("shared collections", () => {
  const grant = (uid: string, name: string | null, permission: string, active = true) => ({ uid, name, permission, active });
  const staff: SharingPerson[] = [
    { uid: "staff-b", name: "Jordan Avery", accessTier: "editor" }, { uid: "staff-c", name: "Riley Chen", accessTier: "contributor" },
  ];
  const fromSam = (overrides: Partial<MediaCollectionSummary> = {}): MediaCollectionSummary => ({
    ...summary("private"), id: "e".repeat(64), name: "Pinelands fire", access: "view", canEdit: false,
    shared: true, ownerName: "Sam Ortiz", itemCount: undefined, ...overrides,
  });
  const listPage = (collections: MediaCollectionSummary[], nextCursor: string | null = null) =>
    ({ success: true, collections, nextCursor, hasMore: nextCursor !== null });
  const owned = (version = 1, shared?: true): MediaCollectionSummary =>
    ({ ...summary("private", version), access: "manage_sharing", ...(shared ? { shared } : {}) });
  const saved = (version: number, sharing: ReturnType<typeof grant>[]) =>
    ({ success: true, changed: true, replayed: false, collection: owned(version, sharing.length ? true : undefined), sharing });

  async function openShare(collection = owned(), sharing: ReturnType<typeof grant>[] = [], inherited: object[] = [], people = staff) {
    mocks.list.mockResolvedValue(listPage([]));
    mocks.listItems.mockResolvedValue({ ...detail(), collection });
    mocks.readSharing.mockResolvedValue({ success: true, version: collection.version, ownerName: "Sam Ortiz", sharing, inherited, staff: people });
    const view = renderLibrary(`/media/collections/${collection.id}`);
    fireEvent.click(await screen.findByRole("button", { name: "Share" }));
    const dialog = await screen.findByRole("dialog", { name: `Share ${collection.name}` });
    await within(dialog).findByRole("heading", { name: "People with access" });
    return { ...view, dialog };
  }

  it("lists what colleagues shared with the owner's name, and filters to it", async () => {
    mocks.list.mockImplementation(async (_token: string, query: { scope: MediaCollectionListScope }) =>
      listPage(query.scope === "shared" ? [fromSam()] : [summary(query.scope)]));
    renderLibrary();
    expect(await screen.findByRole("button", { name: /^Pinelands fire.*Shared by Sam Ortiz/ })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Filter" })).getByRole("button", { name: "Scope" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Private" }));
    expect(screen.queryByRole("button", { name: /^Pinelands fire/ })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Shared with me" }));
    expect(screen.getByRole("button", { name: /^Pinelands fire/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Election package/ })).toBeNull();
  });

  it("keeps the other collections when only the shared list fails, and tries that list again", async () => {
    let failing = true;
    mocks.list.mockImplementation(async (_token: string, query: { scope: MediaCollectionListScope }) => {
      if (query.scope !== "shared") return listPage([summary(query.scope)]);
      if (failing) throw new Error("The index is building");
      return listPage([fromSam()]);
    });
    renderLibrary();
    expect(await screen.findByText("Collections shared with you were not loaded")).toBeVisible();
    expect(screen.getAllByRole("button", { name: /^Election package/ })).toHaveLength(2);
    failing = false;
    mocks.list.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /^Pinelands fire/ })).toBeVisible();
    expect(screen.queryByText("Collections shared with you were not loaded")).toBeNull();
    expect(mocks.list).toHaveBeenCalledOnce();
  });

  it("adds, changes, and removes a person, one version at a time, and keeps unsaved details", async () => {
    const { dialog } = await openShare();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft name" } });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const open = within(await screen.findByRole("dialog", { name: "Share Election package" }));
    const person = await open.findByLabelText("Staff member");
    expect(open.getByRole("button", { name: "Share" })).toBeDisabled();

    mocks.mutate.mockResolvedValueOnce(saved(2, [grant("staff-b", "Jordan Avery", "view")]));
    // The list opens with everyone, a last name finds a person, and the first Enter only chooses.
    fireEvent.click(person);
    expect(within(open.getByRole("listbox")).getAllByRole("option").map((option) => option.textContent)).toEqual(["Jordan Avery, Editor", "Riley Chen, Contributor"]);
    fireEvent.change(person, { target: { value: "ave" } });
    expect(within(open.getByRole("listbox")).getAllByRole("option").map((option) => option.textContent)).toEqual(["Jordan Avery, Editor"]);
    expect(open.getByRole("button", { name: "Share" })).toBeDisabled();
    expect(fireEvent.keyDown(person, { key: "Enter" })).toBe(false);
    expect(person).toHaveValue("Jordan Avery, Editor");
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(open.getByRole("button", { name: "Share" }));
    expect(await open.findByText("Saved. Jordan Avery can view.")).toBeVisible();
    expect(mocks.mutate).toHaveBeenLastCalledWith("token-a", expect.objectContaining({
      action: "set_sharing", collectionId: privateCollectionId, baseVersion: 1, uid: "staff-b", permission: "view",
    }));
    expect(person).toHaveValue("");
    fireEvent.click(person);
    expect(within(open.getByRole("listbox")).getAllByRole("option")).toHaveLength(1);
    fireEvent.change(person, { target: { value: "Nobody" } });
    expect(open.getAllByText("No staff member has this name.")).toHaveLength(2);
    fireEvent.change(person, { target: { value: "" } });
    fireEvent.keyDown(person, { key: "Escape" });
    expect(person).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("dialog", { name: "Share Election package" })).toBeVisible();

    mocks.mutate.mockResolvedValueOnce(saved(3, [grant("staff-b", "Jordan Avery", "organize")]));
    fireEvent.change(open.getByLabelText("Access for Jordan Avery"), { target: { value: "organize" } });
    expect(await open.findByText("Saved. Jordan Avery can view and organize.")).toBeVisible();
    expect(mocks.mutate).toHaveBeenLastCalledWith("token-a", expect.objectContaining({ baseVersion: 2, permission: "organize" }));

    mocks.mutate.mockResolvedValueOnce(saved(4, []));
    fireEvent.click(open.getByRole("button", { name: "Remove Jordan Avery" }));
    expect(await open.findByText("Saved. Jordan Avery no longer has access.")).toBeVisible();
    expect(mocks.mutate).toHaveBeenLastCalledWith("token-a", expect.objectContaining({ baseVersion: 3, permission: null }));
    expect(open.getByRole("heading", { name: "People with access" })).toHaveFocus();
    expect(screen.getByLabelText("Name")).toHaveValue("Draft name");

    fireEvent.click(open.getByRole("button", { name: "Done" }));
    mocks.mutate.mockResolvedValueOnce({ success: true, collection: { ...owned(5), name: "Draft name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save collection details" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenLastCalledWith("token-a", expect.objectContaining({
      action: "update", baseVersion: 4,
    })));
  });

  it("tells apart two people who have one name", async () => {
    const { dialog } = await openShare(owned(), [grant("staff-b", "Jordan Avery", "view")], [], [
      ...staff,
      { uid: "staff-d", name: "Jordan Avery", accessTier: "publisher", email: "jordan@example.org" },
    ]);
    const open = within(dialog);
    expect(open.getByLabelText("Access for Jordan Avery, Editor")).toBeVisible();
    expect(open.getByRole("button", { name: "Remove Jordan Avery, Editor" })).toBeEnabled();
    const person = open.getByLabelText("Staff member");
    fireEvent.click(person);
    fireEvent.click(open.getByRole("option", { name: "Jordan Avery, Publisher, jordan@example.org" }));
    expect(person).toHaveValue("Jordan Avery, Publisher, jordan@example.org");
    mocks.mutate.mockResolvedValueOnce(saved(2, [
      grant("staff-b", "Jordan Avery", "view"), grant("staff-d", "Jordan Avery", "view"),
    ]));
    fireEvent.click(open.getByRole("button", { name: "Share" }));
    expect(await open.findByText("Saved. Jordan Avery, Publisher, jordan@example.org can view.")).toBeVisible();
    expect(mocks.mutate).toHaveBeenLastCalledWith("token-a", expect.objectContaining({ uid: "staff-d" }));
  });

  it("takes a colleague's newer details with a share, keeps the person's own edit, and says when both changed one", async () => {
    mocks.list.mockResolvedValue(listPage([]));
    mocks.listItems.mockResolvedValue({ ...detail(), collection: owned(1) });
    mocks.readSharing.mockResolvedValue({ success: true, version: 2, ownerName: "Sam Ortiz", sharing: [], inherited: [], staff });
    renderLibrary(`/media/collections/${privateCollectionId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: "My draft" } });
    async function shareWith(uid: string, collection: MediaCollectionSummary) {
      mocks.mutate.mockResolvedValueOnce({ success: true, collection,
        sharing: [grant("staff-b", "Jordan Avery", "view"), ...(uid === "staff-c" ? [grant("staff-c", "Riley Chen", "view")] : [])] });
      fireEvent.click(screen.getByRole("button", { name: "Share" }));
      const open = within(await screen.findByRole("dialog", { name: /^Share / }));
      fireEvent.change(await open.findByLabelText("Staff member"), { target: { value: staff.find((one) => one.uid === uid)!.name } });
      fireEvent.click(open.getByRole("button", { name: "Share" }));
      await open.findByText(/can view\.$/);
      fireEvent.click(open.getByRole("button", { name: "Done" }));
    }

    await shareWith("staff-b", { ...owned(3, true), name: "Renamed by a colleague" });
    expect(screen.getByLabelText("Name")).toHaveValue("Renamed by a colleague");
    expect(screen.getByLabelText(/^Description/)).toHaveValue("My draft");
    expect(screen.queryByText("This collection changed")).toBeNull();

    mocks.readSharing.mockResolvedValue({ success: true, version: 4, ownerName: "Sam Ortiz", sharing: [], inherited: [], staff });
    await shareWith("staff-c", { ...owned(5, true), name: "Renamed by a colleague", description: "Their text" });
    expect(screen.getByLabelText(/^Description/)).toHaveValue("My draft");
    expect(screen.getByText(/apply your edits over the saved details/)).toBeVisible();
  });

  it("shows access from the collections above, and says when it stays after a removal", async () => {
    const above = { ...grant("staff-b", "Jordan Avery", "organize"), from: { id: "f".repeat(64), name: "Shore desk" } };
    const riley = { ...grant("staff-c", "Riley Chen", "view"), from: null };
    const { dialog } = await openShare(owned(1, true), [grant("staff-b", "Jordan Avery", "view")], [riley]);
    const list = within(within(dialog).getByRole("heading", { name: "Access from collections above" }).parentElement!);
    expect(list.getByText("Can view, from a collection that you cannot open")).toBeVisible();
    // Someone gave Jordan access above after this window opened, so the answer to the removal holds it.
    mocks.mutate.mockResolvedValue({ success: true, changed: true, replayed: false, collection: owned(2), sharing: [],
      inherited: [above, riley] });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove Jordan Avery" }));
    expect(await within(dialog).findByText("Saved. Jordan Avery still can view and organize, from Shore desk.")).toBeVisible();
    expect(list.getByText("Can organize, from Shore desk")).toBeVisible();
  });

  it("repeats a failed change with the same request and reloads the list after a conflict", async () => {
    const { dialog } = await openShare(owned(1, true), [grant("staff-b", "Jordan Avery", "view")]);
    mocks.mutate.mockRejectedValueOnce(new Error("Connection lost"));
    const remove = () => fireEvent.click(within(dialog).getByRole("button", { name: "Remove Jordan Avery" }));
    remove();
    expect(await within(dialog).findByText("Connection lost")).toBeVisible();
    mocks.readSharing.mockResolvedValue({ success: true, version: 7, ownerName: "Sam Ortiz", inherited: [], staff,
      sharing: [grant("staff-b", "Jordan Avery", "organize"), grant("staff-c", "Riley Chen", "view")] });
    mocks.mutate.mockRejectedValueOnce(new HttpError(409, "Changed", { code: "media_collection_conflict" }));
    remove();
    expect(await within(dialog).findByText(/current list was reloaded/)).toBeVisible();
    expect(mocks.mutate.mock.calls[1][1]).toEqual(mocks.mutate.mock.calls[0][1]);
    expect(within(dialog).getByLabelText("Access for Riley Chen")).toHaveValue("view");
    mocks.mutate.mockResolvedValueOnce(saved(8, [grant("staff-c", "Riley Chen", "view")]));
    remove();
    await waitFor(() => expect(mocks.mutate).toHaveBeenLastCalledWith("token-a", expect.objectContaining({ baseVersion: 7 })));
  });

  it("says so and clears the choice when a colleague shared with the same person first", async () => {
    const open = within((await openShare()).dialog);
    fireEvent.change(await open.findByLabelText("Staff member"), { target: { value: "Jordan Avery" } });
    fireEvent.change(open.getByLabelText("Access"), { target: { value: "organize" } });
    mocks.readSharing.mockResolvedValue({ success: true, version: 7, ownerName: "Sam Ortiz", inherited: [], staff,
      sharing: [grant("staff-b", "Jordan Avery", "view")] });
    mocks.mutate.mockRejectedValueOnce(new HttpError(409, "Changed", { code: "media_collection_conflict" }));
    fireEvent.click(open.getByRole("button", { name: "Share" }));
    expect(await open.findByText("Someone else just shared this collection with Jordan Avery, who can view. Change it in the list.")).toBeVisible();
    expect(open.getByLabelText("Access for Jordan Avery")).toHaveValue("view");
    expect(open.getByLabelText("Staff member")).toHaveValue("");
    expect(open.getByLabelText("Access")).toHaveValue("view");
    expect(open.getByRole("button", { name: "Share" })).toBeDisabled();
    expect(mocks.mutate).toHaveBeenCalledOnce();
  });

  it("lets a colleague who can share add viewers but not change who else can share", async () => {
    const { dialog } = await openShare(fromSam({ access: "manage_sharing", canEdit: true }), [
      grant("staff-a", "Casey Morgan", "manage_sharing"), grant("staff-c", null, "view", false),
    ]);
    const open = within(dialog);
    expect(open.getByText("Sam Ortiz")).toBeVisible();
    expect(open.getByText("Casey Morgan (you)")).toBeVisible();
    expect(open.queryByRole("button", { name: "Remove Casey Morgan" })).toBeNull();
    expect(within(open.getByLabelText("Access")).queryByRole("option", { name: "Can organize and share" })).toBeNull();
    // An account that is no longer active can only be removed.
    expect(open.getByLabelText("Access for Staff member without a name")).toBeDisabled();
    expect(open.getByRole("button", { name: "Remove Staff member without a name" })).toBeEnabled();
  });

  it.each([
    ["all-staff", { ...summary("all_staff"), access: "organize" as const }],
    ["view-only", fromSam({ id: collectionId })],
  ])("does not offer Share on a collection that is %s", async (_label, collection) => {
    mocks.list.mockResolvedValue(listPage([]));
    mocks.listItems.mockResolvedValue({ ...detail(), collection });
    renderLibrary(`/media/collections/${collection.id}`);
    await screen.findByRole("heading", { level: 2, name: collection.name });
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  });

  it("holds navigation while access is saved, then leaves", async () => {
    const { dialog, router } = await openShare(owned(1, true), [grant("staff-b", "Jordan Avery", "view")]);
    let finish!: (value: unknown) => void;
    mocks.mutate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove Jordan Avery" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledOnce());
    await act(async () => { await router.navigate("/media/collections"); });
    expect(router.state.location.pathname).toBe(`/media/collections/${privateCollectionId}`);
    await act(async () => { finish(saved(2, [])); });
    await waitFor(() => expect(router.state.location.pathname).toBe("/media/collections"));
  });
});

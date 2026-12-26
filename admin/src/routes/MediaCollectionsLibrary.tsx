import { CopyMediaLink } from "../components/media/CopyMediaLink";
import { mediaPermalink, unavailableMediaMessage } from "../lib/media-permalink";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { useBeforeUnload, useBlocker, useLocation, useNavigate, useSearchParams } from "react-router";
import { parseMediaWorkspacePath } from "../lib/routes";
import { CollectionColorField } from "../components/CollectionColorField";
import { LoadSavedVersion } from "../components/LoadSavedVersion";
import { Icon } from "../components/ui/Icon";
import {
  AsyncActionButton,
  Button,
  EmptyState,
  InlineMessage,
  Select,
  Textarea,
  TextInput,
} from "../components/ui/Primitives";
import { Menu } from "../components/ui/Menu";
import { LoadingIndicator } from "../components/ui/LoadingIndicator";
import { useSuccessNotice } from "../components/ui/SuccessNoticeRegion";
import { useClearFilterUndo } from "../lib/use-clear-filter-undo";
import { useNoticeChain } from "../lib/use-notice-chain";
import { LeaveGuardDialog } from "./LeaveGuardDialog";
import { useRegisterExitGuard } from "./ExitGuard";
import { HttpError, type MediaCategoryDefinition } from "../lib/functions";
import {
  MAX_COLLECTION_DEPTH,
  MEDIA_COLLECTION_LIST_SCOPES,
  canArrangeCollection,
  collectionListScope,
  confirmedCollectionChangedRefs,
  deletedCollection,
  deleteMediaCollection,
  isCollectionConflict,
  moveAccessChange,
  isCollectionSortTooLarge,
  listMediaCollectionItems,
  listMediaCollections,
  mutateMediaCollection,
  mediaCollectionRefKey,
  setMediaCollectionItems,
  type MediaCollectionItemOrder,
  type MediaCollectionItemPage,
  type MediaCollectionItemRef,
  type MediaCollectionLifecycle,
  type MediaCollectionColor,
  type MediaCollectionListScope,
  type MediaCollectionScope,
  type MediaCollectionSummary,
} from "../lib/media-collections";
import {
  collectionItemOrder,
  collectionItemSortModel,
  DEFAULT_COLLECTION_ITEM_ORDER,
  isDefaultCollectionItemOrder,
  readCollectionItemOrder,
  sameCollectionItemOrder,
  writeCollectionItemOrder,
} from "../lib/collection-item-sort";
import type { MediaCollectionPins } from "../lib/media-collection-pins";
import { loadMediaCollectionPins, saveMediaCollectionPin } from "../lib/media-collection-pins-store";
import type { CmsUserDoc } from "../lib/principal";
import { mediaCollectionsPath, mediaImagesPath, mediaRecycleBinPath, mediaVideosPath } from "../lib/routes";
import { COLLECTION_SCOPE_LABELS } from "../lib/media-filters";
import { encodeCollectionsMediaLocation, parseCollectionsMediaLocation } from "../lib/media-query";
import { MediaToolbar, type MediaToolbarSurfaceConfiguration } from "../components/media/MediaToolbar";
import type { Principal } from "../../../packages/content-core/src/rbac";
import type { SavedMediaView } from "../lib/saved-media-views";
import { DropOverlay } from "../components/media/DropOverlay";
import { canUploadMedia } from "../lib/access";
import {
  addRefsToCollection,
  collectionAdditions,
  sessionTokenGetter,
  setCollectionRefs,
  subscribeCollectionAdditions,
} from "../lib/upload-collections";
import { routeChosenFiles } from "../lib/upload-router";
import { focusAfterReply } from "../lib/focus-after-reply";
import { focusIsLost } from "../lib/focus-lost";
import { MediaCollectionItems } from "./MediaCollectionItems";
import { CollectionAudienceBadge, MediaCollectionCards } from "./MediaCollectionCards";
import { CollectionDestinationDialog } from "../components/media/CollectionDestinationDialog";
import { CollectionStatusDialog } from "../components/media/CollectionStatusDialog";
import { ShareCollectionDialog } from "../components/media/ShareCollectionDialog";
import { mediaFullViewerKey } from "../components/media/MediaFullViewer";
import "./MediaCollectionsLibrary.css";
import { failureMessage } from "../lib/upload-failure";

type CollectionListState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      records: MediaCollectionSummary[];
      cursors: Record<MediaCollectionListScope, string | null>;
      /** The shared list has its own error, so it never hides the account's own collections. */
      sharedError: string;
      /** The first pages are being read again. Their answer replaces the cursors, so Load more waits. */
      refreshing?: boolean;
    };

type CollectionStatusAction = "archive" | "restore" | "delete";

/** The collections inside the open one. They load with its items, so the page appears once. */
type InsideState = {
  loaded: boolean;
  pending: boolean;
  records: MediaCollectionSummary[];
  cursor: string | null;
  error: string;
};

const emptyInside: InsideState = { loaded: false, pending: true, records: [], cursor: null, error: "" };

type DetailState =
  | { status: "loading" }
  | { status: "error"; message: string; deleted?: { canRestore: boolean } | null }
  | ({ status: "ready"; load: number } & ItemPages);

/** The loaded pages of a collection and the order they were read in. */
type ItemPages = { page: MediaCollectionItemPage; pages: number; order: MediaCollectionItemOrder };

function joinItemPages(page: MediaCollectionItemPage, next: MediaCollectionItemPage): MediaCollectionItemPage {
  // A file that changed between two reads can move to the later page and arrive twice.
  const shown = new Set([...page.items, ...(page.subclips ?? [])].map((item) => mediaCollectionRefKey(item.ref)));
  const isNew = (item: { ref: MediaCollectionItemRef }) => !shown.has(mediaCollectionRefKey(item.ref));
  return {
    ...next,
    path: page.path,
    items: [...page.items, ...next.items.filter(isNew)],
    subclips: [...(page.subclips ?? []), ...(next.subclips ?? []).filter(isNew)],
    withheld: page.withheld || next.withheld,
  };
}

/** Unsaved details keep the version they were written for, so saving them cannot replace a colleague's edit unseen. */
function withHeldDetails(page: MediaCollectionItemPage, held: MediaCollectionSummary): MediaCollectionItemPage {
  const { version, name, description, color } = held;
  return { ...page, collection: { ...page.collection, version, name, description, color } };
}

/** Applies a membership change to the counts that the account can read. */
function withMembershipChange(
  collection: MediaCollectionSummary,
  membershipVersion: number,
  change: number,
): MediaCollectionSummary {
  const { itemCount, deletion } = collection;
  return {
    ...collection,
    membershipVersion,
    ...(itemCount === undefined ? {} : { itemCount: Math.max(0, itemCount + change) }),
    ...(deletion ? { deletion: { itemCount: Math.max(0, deletion.itemCount + change) } } : {}),
  };
}

/** Puts items that uploads added in front of the loaded pages, which keep their place. */
function withAddedItems(state: DetailState, page: MediaCollectionItemPage): DetailState {
  if (state.status !== "ready" || state.page.collection.id !== page.collection.id) return state;
  const shown = new Set(state.page.items.map((item) => mediaCollectionRefKey(item.ref)));
  const added = page.items.filter((item) => !shown.has(mediaCollectionRefKey(item.ref)));
  const shownSubclips = new Set(state.page.subclips?.map((item) => mediaCollectionRefKey(item.ref)));
  const meetsShown =
    added.length < page.items.length ||
    page.subclips?.some((item) => shownSubclips.has(mediaCollectionRefKey(item.ref)));
  // With nothing shown in the new first page, items between the two could be missing.
  if (page.hasMore && !meetsShown) return { ...state, page, pages: 1 };
  return {
    ...state,
    page: { ...state.page, collection: page.collection, items: [...added, ...state.page.items] },
  };
}

const collectionPinStore = { load: loadMediaCollectionPins, save: saveMediaCollectionPin };

/** Returns the version that a restore needs, for a delete only. */
async function sendStatusChange(
  token: string | null,
  action: CollectionStatusAction,
  request: { requestId: string; collectionId: string; baseVersion: number },
): Promise<number | undefined> {
  if (action === "delete") return (await deleteMediaCollection(token, request)).version;
  await mutateMediaCollection(token, { action, ...request });
}

function newRequestId(): string {
  return globalThis.crypto.randomUUID().replaceAll("-", "");
}

function collectionFailureMessage(error: unknown, fallback: string): string {
  // A refusal with its own code says what to do. The others mean the account lost access.
  if (error instanceof HttpError && (error.status === 401 || error.status === 403) && !error.data.code) {
    return "Your collection access changed. Reload the page, then sign in again if needed.";
  }
  return failureMessage(error, fallback);
}

/** Pinned collections first, in pin order, then by name. */
function inPinOrder(records: readonly MediaCollectionSummary[], pinIds: readonly string[]): MediaCollectionSummary[] {
  return [...records].sort((left, right) => {
    const leftPin = pinIds.indexOf(left.id);
    const rightPin = pinIds.indexOf(right.id);
    if (leftPin >= 0 && rightPin >= 0) return leftPin - rightPin;
    if (leftPin >= 0) return -1;
    if (rightPin >= 0) return 1;
    return left.name.localeCompare(right.name);
  });
}

function itemCountLabel(count: number): string {
  return `${count} ${count === 1 ? "item" : "items"}`;
}

export function MediaCollectionsLibrary({
  collectionId,
  userId,
  userDoc,
  pinStore = collectionPinStore,
  canBrowseImages,
  principal,
  categories,
  getIdToken,
  extraExitRisk = false,
  videoTransferActive = false,
  onDiscardExtra,
  onDiscardVideo,
}: {
  collectionId: string | null;
  userId: string;
  userDoc: CmsUserDoc | null;
  pinStore?: typeof collectionPinStore;
  canBrowseImages: boolean;
  principal: Principal;
  categories: readonly MediaCategoryDefinition[];
  getIdToken: () => Promise<string>;
  /** Unsaved work owned outside this list, such as a routed image upload. */
  extraExitRisk?: boolean;
  /** A routed video transfer is running and would lose its file if this page unmounts it. */
  videoTransferActive?: boolean;
  /** Drop outside work, such as a routed upload, when the person confirms leaving. */
  onDiscardExtra?: () => void;
  onDiscardVideo?: () => void;
}) {
  const notice = useSuccessNotice();
  const currentNotice = useRef(notice);
  currentNotice.current = notice;
  const showNoticeChain = useNoticeChain(notice);
  const extraExitRef = useRef(extraExitRisk);
  extraExitRef.current = extraExitRisk;
  const navigate = useNavigate();
  const routeKey = useLocation().key;
  const [routeParams, setRouteParams] = useSearchParams();
  const mediaLocation = parseCollectionsMediaLocation(routeParams.toString());
  const lifecycle = mediaLocation.show;
  const scopeFilter = mediaLocation.scope;
  function writeLocation(
    show: MediaCollectionLifecycle,
    scope: MediaCollectionListScope | null,
    ref = mediaLocation.selectedRef,
  ) {
    const next = encodeCollectionsMediaLocation(show, scope, ref);
    if (next.toString() === routeParams.toString()) return;
    internalNavigation.current = true;
    setRouteParams(next);
  }
  const [listAttempt, setListAttempt] = useState(0);
  const [listState, setListState] = useState<CollectionListState>({ status: "loading" });
  /** The next read refreshes the list on screen, so its cards stay until the answer arrives. */
  const keepsList = useRef(false);
  const [listLoadingScope, setListLoadingScope] = useState<MediaCollectionListScope | "">("");
  const listMoreGeneration = useRef(0);
  const [listMoreError, setListMoreError] = useState("");
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [detailState, setDetailState] = useState<DetailState>({ status: "loading" });
  const [detailLoadingMore, setDetailLoadingMore] = useState(false);
  const [detailMoreError, setDetailMoreError] = useState("");
  const [orderChoice, setOrderChoice] = useState(() => ({ userId, order: readCollectionItemOrder(userId) }));
  const chosenOrder = orderChoice.userId === userId ? orderChoice.order : readCollectionItemOrder(userId);
  const [orderError, setOrderError] = useState("");
  // The open collection has too many items for the chosen order, so it lists them by date added.
  const [orderTooLarge, setOrderTooLarge] = useState<string | null>(null);
  const itemOrder = orderTooLarge && orderTooLarge === collectionId ? DEFAULT_COLLECTION_ITEM_ORDER : chosenOrder;
  const itemOrderRef = useRef(itemOrder);
  itemOrderRef.current = itemOrder;
  const [inside, setInside] = useState<InsideState>(emptyInside);
  const insideGeneration = useRef(0);
  const insideHeadingRef = useRef<HTMLHeadingElement>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [movePending, setMovePending] = useState(false);
  const [moveError, setMoveError] = useState("");
  /** The access changes that the server asks the person to accept, and the key that accepts them. */
  const [moveAccess, setMoveAccess] = useState<ReturnType<typeof moveAccessChange>>(null);
  const moveOperation = useRef<{ key: string; requestId: string }>();
  const [itemsMoving, setItemsMoving] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [sharePending, setSharePending] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createScope, setCreateScope] = useState<MediaCollectionScope>("private");
  const [createName, setCreateName] = useState("");
  const [createDescription, setCreateDescription] = useState("");
  const [createColor, setCreateColor] = useState<MediaCollectionColor>("slate");
  const [createPending, setCreatePending] = useState(false);
  const [createError, setCreateError] = useState("");
  const createOperation = useRef<{ fingerprint: string; requestId: string }>();
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editColor, setEditColor] = useState<MediaCollectionColor>("slate");
  const [editPending, setEditPending] = useState(false);
  const [editError, setEditError] = useState("");
  const [editConflictVersion, setEditConflictVersion] = useState<number | null>(null);
  const editOperation = useRef<{ fingerprint: string; requestId: string }>();
  const editBaseline = useRef<MediaCollectionSummary>();
  const editForm = useRef({ name: editName, description: editDescription, color: editColor });
  editForm.current = { name: editName, description: editDescription, color: editColor };
  const [editOpen, setEditOpen] = useState(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const editNameLabelRef = useRef<HTMLLabelElement>(null);
  const [statusAction, setStatusAction] = useState<CollectionStatusAction | null>(null);
  const [archivePending, setArchivePending] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const archiveOperation = useRef<{ action: CollectionStatusAction; version: number; requestId: string }>();
  const [removePending, setRemovePending] = useState("");
  const [removeError, setRemoveError] = useState("");
  const [viewerExitRisk, setViewerExitRisk] = useState(false);
  const [viewerSaving, setViewerSaving] = useState(false);
  const removeOperation = useRef<{ key: string; version: number; requestId: string }>();
  const itemsHeadingRef = useRef<HTMLHeadingElement>(null);
  const [pinState, setPinState] = useState<{ userId: string; pins: MediaCollectionPins | null }>();
  const pinsReady = pinState?.userId === userId;
  const pins = pinsReady ? pinState.pins : null;
  const pinIds = pins?.ids ?? [];
  const currentPinIds = useRef(pinIds);
  currentPinIds.current = pinIds;
  const currentProfile = useRef(userDoc);
  currentProfile.current = userDoc;
  const [pinPending, setPinPending] = useState("");
  const [pinError, setPinError] = useState("");
  const generation = useRef(0);
  const accountGeneration = useRef(0);
  const viewIdentity = useRef(0);
  const internalNavigation = useRef(false);
  const prepareFilterUndo = useClearFilterUndo(routeKey, routeParams.toString(), (before) => {
    internalNavigation.current = true;
    setRouteParams(new URLSearchParams(before), { replace: true });
  });
  function clearFilters() {
    const before = encodeCollectionsMediaLocation(lifecycle, scopeFilter, null).toString();
    const after = encodeCollectionsMediaLocation("active", null, null).toString();
    if (prepareFilterUndo(before, after)) writeLocation("active", null, null);
  }
  const detailStateRef = useRef(detailState);
  detailStateRef.current = detailState;
  const detail = detailState.status === "ready" ? detailState.page : undefined;
  const collection = detail?.collection;
  const openedRef = mediaLocation.selectedRef;
  const [subclipViewerOpen, setSubclipViewerOpen] = useState(false);
  const viewerOpen =
    subclipViewerOpen ||
    Boolean(
      openedRef &&
      detail?.items.some((item) => item.available && mediaFullViewerKey(item.ref) === mediaFullViewerKey(openedRef)),
    );
  const mutationPending =
    createPending ||
    editPending ||
    archivePending ||
    movePending ||
    sharePending ||
    itemsMoving ||
    Boolean(removePending) ||
    viewerSaving;
  const createDirty =
    createOpen &&
    (Boolean(createName) || Boolean(createDescription) || createScope !== "private" || createColor !== "slate");
  const editDirty = Boolean(
    collection &&
    (editName.trim() !== collection.name ||
      editDescription.trim() !== collection.description ||
      editColor !== (collection.color ?? "slate")),
  );
  const ownExitRisk = mutationPending || createDirty || editDirty || viewerExitRisk;
  const exitRisk = ownExitRisk || extraExitRisk || videoTransferActive;
  const editDirtyRef = useRef(editDirty);
  editDirtyRef.current = editDirty;
  const createDirtyRef = useRef(createDirty);
  createDirtyRef.current = createDirty;
  const discardUpload = useRef(false);
  const discardVideo = useRef(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const kind = parseMediaWorkspacePath(nextLocation.pathname).kind;
    const leavesWorkspace = kind === "not-found";
    const opensRecycleBin = kind === "recycle-bin";
    discardUpload.current = leavesWorkspace || opensRecycleBin;
    discardVideo.current = leavesWorkspace;
    if (internalNavigation.current) {
      internalNavigation.current = false;
      return false;
    }
    const moving =
      currentLocation.pathname !== nextLocation.pathname ||
      currentLocation.search !== nextLocation.search ||
      currentLocation.hash !== nextLocation.hash;
    if (!moving) return false;
    if (ownExitRisk) return true;
    if (videoTransferActive && discardVideo.current) return true;
    return extraExitRisk && discardUpload.current;
  });
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  useBeforeUnload((event) => {
    if (!exitRisk) return;
    event.preventDefault();
    event.returnValue = "";
  });
  const exitRiskRef = useRef(exitRisk);
  const videoActiveRef = useRef(videoTransferActive);
  exitRiskRef.current = exitRisk;
  videoActiveRef.current = videoTransferActive;
  const hasExitRisk = useCallback(() => exitRiskRef.current || videoActiveRef.current, []);
  useRegisterExitGuard(
    exitRisk || videoTransferActive ? { saving: mutationPending, hasUnsavedWork: hasExitRisk } : null,
  );

  useEffect(() => {
    let current = true;
    void pinStore
      .load(userId, currentProfile.current)
      .then((pins) => {
        if (current) setPinState({ userId, pins });
      })
      .catch(() => {
        if (current) setPinState({ userId, pins: null });
      });
    return () => {
      current = false;
    };
  }, [pinStore, userId]);

  useEffect(() => {
    listMoreGeneration.current++;
    setListLoadingScope("");
    setListMoreError("");
  }, [lifecycle, scopeFilter, collectionId, userId]);

  useEffect(() => {
    const current = ++accountGeneration.current;
    return () => {
      if (accountGeneration.current === current) accountGeneration.current++;
    };
  }, [userId]);

  useEffect(() => {
    viewIdentity.current++;
    internalNavigation.current = false;
    createOperation.current = undefined;
    setCreateOpen(false);
    setCreateScope("private");
    setCreateName("");
    setCreateDescription("");
    setCreateColor("slate");
    editBaseline.current = undefined;
    editOperation.current = undefined;
    archiveOperation.current = undefined;
    removeOperation.current = undefined;
    moveOperation.current = undefined;
    setMoveOpen(false);
    setMovePending(false);
    setMoveAccess(null);
    setMoveError("");
    setItemsMoving(false);
    setShareOpen(false);
    setSharePending(false);
    setCreateError("");
    setEditPending(false);
    setArchivePending(false);
    setRemovePending("");
    setViewerExitRisk(false);
    setViewerSaving(false);
    setCreatePending(false);
    setEditError("");
    setEditConflictVersion(null);
    setEditOpen(false);
    setArchiveError("");
    setStatusAction(null);
    setRemoveError("");
    setPinError("");
    setDetailMoreError("");
    setDetailLoadingMore(false);
    setOrderError("");
    setOrderTooLarge(null);
  }, [collectionId, userId]);

  // Active collections open one level at a time. An archived one can sit inside an active
  // collection, so the archived list shows every level.
  const topLevelOnly = lifecycle === "active" ? { parentId: null } : {};
  async function readSharedCollections(cursor?: string) {
    try {
      const result = await listMediaCollections(await getIdToken(), {
        scope: "shared",
        lifecycle,
        ...topLevelOnly,
        cursor,
        limit: 30,
      });
      return { ...result, sharedError: "" };
    } catch (error) {
      return {
        collections: [],
        pinnedCollections: undefined,
        nextCursor: cursor ?? null,
        sharedError: collectionFailureMessage(error, "Collections shared with you could not be loaded."),
      };
    }
  }

  useEffect(() => {
    if (collectionId) {
      // The open collection can be deleted, archived or moved, so its old list must not show on return.
      setListState({ status: "loading" });
      return;
    }
    if (!pinsReady) return;
    const current = ++generation.current;
    setListLoadingScope("");
    const refreshes = keepsList.current;
    keepsList.current = false;
    setListState((previous) =>
      refreshes && previous.status === "ready" ? { ...previous, refreshing: true } : { status: "loading" },
    );
    const pinnedIds = currentPinIds.current;
    void Promise.all(
      MEDIA_COLLECTION_LIST_SCOPES.map(async (scope) => {
        if (scope === "shared") return readSharedCollections();
        const result = await listMediaCollections(await getIdToken(), {
          scope,
          lifecycle,
          ...topLevelOnly,
          limit: 30,
          // One request can resolve personal pins across every scope.
          ...(scope === "private" && pinnedIds.length > 0 && { pinnedIds }),
        });
        return { ...result, sharedError: "" };
      }),
    )
      .then((results) => {
        if (generation.current !== current) return;
        setListState({
          status: "ready",
          records: results.flatMap((result) => [...(result.pinnedCollections ?? []), ...result.collections]),
          cursors: {
            private: results[0].nextCursor,
            shared: results[1].nextCursor,
            all_staff: results[2].nextCursor,
          },
          sharedError: results[1].sharedError,
        });
      })
      .catch((error) => {
        if (generation.current === current)
          setListState({
            status: "error",
            message: collectionFailureMessage(error, "Collections could not be loaded."),
          });
      });
    return () => {
      generation.current++;
    };
  }, [collectionId, getIdToken, lifecycle, listAttempt, pinsReady, userId]);

  useEffect(() => {
    if (!collectionId) return;
    if (!/^[a-f0-9]{64}$/.test(collectionId)) {
      setDetailState({ status: "error", message: unavailableMediaMessage });
      return;
    }
    const current = ++generation.current;
    shownAdditions.current = collectionAdditions(collectionId);
    setDetailLoadingMore(false);
    setDetailState({ status: "loading" });
    void listMediaCollectionItemsFromSession(collectionId, undefined, current, false);
    return () => {
      generation.current++;
    };
  }, [collectionId, detailAttempt, getIdToken, userId]);

  async function loadInside(id: string, cursor: string | undefined) {
    const current = insideGeneration.current;
    setInside((previous) => ({ ...previous, pending: true }));
    try {
      const result = await listMediaCollections(await getIdToken(), { parentId: id, lifecycle, cursor, limit: 30 });
      if (insideGeneration.current !== current) return;
      setInside((previous) => ({
        loaded: true,
        pending: false,
        records: cursor ? [...previous.records, ...result.collections] : result.collections,
        cursor: result.nextCursor,
        error: "",
      }));
    } catch (error) {
      if (insideGeneration.current !== current) return;
      const message = collectionFailureMessage(error, "The collections inside this one could not be loaded.");
      setInside((previous) => ({ ...previous, loaded: true, pending: false, error: message }));
    }
  }

  useEffect(() => {
    setInside(emptyInside);
    if (!collectionId || !/^[a-f0-9]{64}$/.test(collectionId)) return;
    void loadInside(collectionId, undefined);
    return () => {
      insideGeneration.current++;
    };
  }, [collectionId, detailAttempt, getIdToken, lifecycle, userId]);

  // Uploads that finish while this page is open show here without a reload. A new order also reads
  // here, so the items on screen stay until the sorted ones arrive.
  const additions = useSyncExternalStore(subscribeCollectionAdditions, () =>
    collectionId ? collectionAdditions(collectionId) : 0,
  );
  const shownAdditions = useRef(additions);
  const [rereading, setRereading] = useState<"" | "added" | "all">("");
  const shownOrder = detailState.status === "ready" ? detailState.order : undefined;
  const orderChanged = Boolean(shownOrder && !sameCollectionItemOrder(shownOrder, itemOrder));
  const viewerOpenRef = useRef(viewerOpen);
  viewerOpenRef.current = viewerOpen;
  const removing = useRef(false);
  removing.current = Boolean(removePending);
  useEffect(() => {
    if (!collectionId || !shownOrder || rereading || removePending) return;
    if (!orderChanged && shownAdditions.current === additions) return;
    // Only the newest-first order has a known place for new items. Any other one, and a list that can still show
    // items that left (-1), reads every loaded page again, which waits for an open viewer and for Load more.
    const itemsLeft = shownAdditions.current === -1;
    const readsAll = orderChanged || itemsLeft || !isDefaultCollectionItemOrder(shownOrder);
    if (readsAll && (viewerOpen || detailLoadingMore)) return;
    shownAdditions.current = additions;
    const order = itemOrder;
    const current = generation.current;
    setRereading(readsAll ? "all" : "added");
    void (async () => {
      try {
        const before = detailStateRef.current;
        const pages = !orderChanged && readsAll && before.status === "ready" ? before.pages : 1;
        const read = await readItemPages(collectionId, undefined, order, () => generation.current === current, pages);
        const shown = detailStateRef.current;
        if (generation.current !== current || shown.status !== "ready") return;
        if (orderChanged && !sameCollectionItemOrder(itemOrderRef.current, order)) return;
        const held = shown.page.collection;
        const { version, membershipVersion } = read.page.collection;
        // A change that ran during this read makes the answer old: it can still list a removed item. Read again.
        // Replacing the pages can also drop the file of a viewer that opened meanwhile, with its unsaved work.
        if (
          removing.current ||
          (readsAll && viewerOpenRef.current) ||
          membershipVersion < held.membershipVersion ||
          version < held.version
        ) {
          shownAdditions.current = -1;
          return;
        }
        const page = editDirtyRef.current ? withHeldDetails(read.page, held) : read.page;
        syncEditForm(page.collection);
        if (orderChanged) {
          writeCollectionItemOrder(userId, order);
          setOrderTooLarge(sameCollectionItemOrder(read.order, order) ? null : collectionId);
          setOrderError("");
          setDetailMoreError("");
          setDetailState({ status: "ready", ...read, page, load: ++generation.current });
        } else {
          if (!sameCollectionItemOrder(read.order, order)) setOrderTooLarge(collectionId);
          setDetailMoreError("");
          setDetailState((previous) =>
            previous.status !== "ready"
              ? previous
              : readsAll
                ? { ...previous, ...read, page }
                : withAddedItems(previous, page),
          );
        }
      } catch (error) {
        if (generation.current !== current) return;
        // A newer choice reads next. It must not be undone by the one before it.
        if (orderChanged && !sameCollectionItemOrder(itemOrderRef.current, order)) return;
        if (orderChanged) {
          setOrderChoice({ userId, order: shownOrder });
          setOrderError(collectionFailureMessage(error, "The items could not be sorted. Try again."));
        } else
          setDetailMoreError(
            itemsLeft
              ? "This collection changed, and the new list could not be loaded. Reload the page."
              : "New uploads are in this collection, but they could not be shown. Reload the page.",
          );
      } finally {
        setRereading("");
      }
    })();
  }, [
    additions,
    collectionId,
    detailLoadingMore,
    getIdToken,
    itemOrder,
    orderChanged,
    removePending,
    rereading,
    shownOrder,
    userId,
    viewerOpen,
  ]);

  /**
   * Reads one or more pages in an order, or by date added when the collection is too large for that order.
   * `after` is the page to continue from.
   */
  async function readItemPages(
    id: string,
    after: MediaCollectionItemPage | undefined,
    order: MediaCollectionItemOrder,
    isCurrent: () => boolean,
    pages = 1,
  ): Promise<ItemPages> {
    const read = async (from: MediaCollectionItemPage | undefined): Promise<MediaCollectionItemPage> => {
      const token = await getIdToken();
      if (!from?.remainingIds) {
        return listMediaCollectionItems(token, {
          collectionId: id,
          cursor: from?.nextCursor ?? undefined,
          limit: 30,
          ...(isDefaultCollectionItemOrder(order) ? {} : order),
        });
      }
      const next = await listMediaCollectionItems(token, { collectionId: id, itemIds: from.remainingIds.slice(0, 30) });
      const remainingIds = from.remainingIds.slice(30);
      return { ...next, remainingIds, hasMore: remainingIds.length > 0 };
    };
    try {
      let page = await read(after);
      let count = 1;
      while (count < pages && page.hasMore && isCurrent()) {
        page = joinItemPages(page, await read(page));
        count += 1;
      }
      return { page, pages: count, order };
    } catch (error) {
      if (!isCollectionSortTooLarge(error) || isDefaultCollectionItemOrder(order)) throw error;
      return readItemPages(id, undefined, DEFAULT_COLLECTION_ITEM_ORDER, isCurrent);
    }
  }

  /**
   * Takes over the details that someone else saved since the form was filled. A field without an
   * edit here takes the new value, so a later save does not put the old one back. An edit stays,
   * and the person is told when it would replace the other change.
   */
  function syncEditForm(next: MediaCollectionSummary) {
    const before = editBaseline.current;
    editBaseline.current = next;
    const same = before?.id === next.id;
    if (same && before.version === next.version) return;
    const color = (item: MediaCollectionSummary) => item.color ?? "slate";
    const shown = editForm.current;
    const fields = [
      { shown: shown.name, before: before?.name, now: next.name, show: () => setEditName(next.name) },
      {
        shown: shown.description,
        before: before?.description,
        now: next.description,
        show: () => setEditDescription(next.description),
      },
      {
        shown: shown.color,
        before: before && color(before),
        now: color(next),
        show: () => setEditColor(color(next)),
      },
    ].filter((field) => !same || field.before !== field.now);
    for (const field of fields) if (!same || field.shown === field.before) field.show();
    if (same && fields.some((field) => field.shown !== field.before && field.shown !== field.now)) {
      setEditConflictVersion(before.version);
    }
  }

  async function listMediaCollectionItemsFromSession(
    id: string,
    after: MediaCollectionItemPage | undefined,
    current: number,
    append: boolean,
    pages = 1,
  ) {
    const selectedRef = mediaLocation.selectedRef;
    const closesViewer =
      !append && detailState.status === "ready" && detailState.page.collection.id === id && Boolean(selectedRef);
    const clearOpened = () => {
      internalNavigation.current = true;
      setRouteParams(encodeCollectionsMediaLocation(lifecycle, scopeFilter, null), { replace: true });
      focusAfterReply(() => itemsHeadingRef.current);
    };
    if (closesViewer) clearOpened();
    try {
      // The next page continues the order on screen, also when a new order is waiting.
      const shown = detailStateRef.current;
      const order = append && shown.status === "ready" ? shown.order : itemOrderRef.current;
      const read = await readItemPages(id, after, order, () => generation.current === current, pages);
      if (generation.current !== current) return;
      const latest = detailStateRef.current;
      const held = append && latest.status === "ready" ? latest.page.collection : undefined;
      // Load more keeps unsaved details, and details that were saved during this read.
      const page =
        held && (editDirtyRef.current || read.page.collection.version < held.version)
          ? withHeldDetails(read.page, held)
          : read.page;
      const fellBack = !sameCollectionItemOrder(read.order, order);
      if (fellBack) setOrderTooLarge(id);
      setDetailState((previous) =>
        append && !fellBack && previous.status === "ready"
          ? {
              ...previous,
              page: joinItemPages(previous.page, page),
              pages: previous.pages + 1,
            }
          : { status: "ready", ...read, page, load: current },
      );
      if (
        !append &&
        selectedRef &&
        !closesViewer &&
        !page.items.some((item) => item.available && mediaFullViewerKey(item.ref) === mediaFullViewerKey(selectedRef))
      )
        clearOpened();
      syncEditForm(page.collection);
      setDetailMoreError("");
      return page.collection.version;
    } catch (error) {
      if (generation.current === current) {
        const message =
          error instanceof HttpError && [401, 403, 404].includes(error.status)
            ? unavailableMediaMessage
            : collectionFailureMessage(error, "This collection could not be loaded.");
        if (append || (editDirtyRef.current && !(error instanceof HttpError && [401, 403, 404].includes(error.status))))
          setDetailMoreError(message);
        else setDetailState({ status: "error", message, deleted: deletedCollection(error) });
      }
    }
  }

  const listSearch = encodeCollectionsMediaLocation(lifecycle, scopeFilter, null).toString();

  async function loadMoreItems() {
    if (!collection || !detail?.hasMore || detailLoadingMore || rereading === "all") return;
    const current = generation.current;
    setDetailLoadingMore(true);
    setDetailMoreError("");
    try {
      await listMediaCollectionItemsFromSession(collection.id, detail, current, true);
    } finally {
      if (generation.current === current) setDetailLoadingMore(false);
    }
  }

  // Finishes a navigation that waited for a change to save. Unsaved work in the other form
  // keeps it waiting, and the leave dialog then asks about that work.
  function releaseNavigation(saved?: "create" | "edit") {
    if (blockerRef.current.state !== "blocked") return;
    if (saved !== "create" && createDirtyRef.current) return;
    if (saved !== "edit" && editDirtyRef.current) return;
    if (extraExitRef.current || videoActiveRef.current) return;
    blockerRef.current.proceed();
  }

  function changeCreateIntent() {
    createOperation.current = undefined;
    setCreateError("");
  }

  async function createCollection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = createName.trim();
    const description = createDescription.trim();
    if (!name || createPending) return;
    const parent = collectionId ? collection : undefined;
    if (collectionId && !parent) return;
    const scope = parent?.scope ?? createScope;
    const fingerprint = JSON.stringify([parent?.id, scope, name, description, createColor]);
    const operation =
      createOperation.current?.fingerprint === fingerprint
        ? createOperation.current
        : { fingerprint, requestId: newRequestId() };
    createOperation.current = operation;
    const account = accountGeneration.current;
    const view = viewIdentity.current;
    setCreatePending(true);
    setCreateError("");
    try {
      const token = await getIdToken();
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      const result = await mutateMediaCollection(token, {
        action: "create",
        requestId: operation.requestId,
        scope,
        name,
        description,
        color: createColor,
        ...(parent ? { parentId: parent.id } : {}),
      });
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      createOperation.current = undefined;
      setCreateOpen(false);
      setCreateScope("private");
      setCreateName("");
      setCreateDescription("");
      setCreateColor("slate");
      const leaving = blockerRef.current.state === "blocked";
      releaseNavigation("create");
      if (parent) {
        setInside((previous) => ({
          ...previous,
          records: [...previous.records.filter((item) => item.id !== result.collection.id), result.collection],
        }));
        notice.show(`${result.collection.name} created in ${parent.name}.`);
        if (!leaving) focusAfterReply(() => insideHeadingRef.current);
      } else if (!leaving) {
        internalNavigation.current = true;
        navigate(mediaCollectionsPath(result.collection.id));
      }
    } catch (error) {
      if (accountGeneration.current === account && viewIdentity.current === view) {
        if (blockerRef.current.state === "blocked") blockerRef.current.reset();
        setCreateError(collectionFailureMessage(error, "The collection could not be created. Try again."));
      }
    } finally {
      if (accountGeneration.current === account && viewIdentity.current === view) setCreatePending(false);
    }
  }

  async function saveDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!collection || editPending) return;
    const name = editName.trim();
    const description = editDescription.trim();
    if (!name) {
      setEditError("Enter a collection name.");
      return;
    }
    const fingerprint = JSON.stringify([collection.id, collection.version, name, description, editColor]);
    const operation =
      editOperation.current?.fingerprint === fingerprint
        ? editOperation.current
        : { fingerprint, requestId: newRequestId() };
    editOperation.current = operation;
    const account = accountGeneration.current;
    const view = viewIdentity.current;
    setEditPending(true);
    setEditError("");
    try {
      const token = await getIdToken();
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      const result = await mutateMediaCollection(token, {
        action: "update",
        requestId: operation.requestId,
        collectionId: collection.id,
        baseVersion: collection.version,
        name,
        description,
        color: editColor,
      });
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      editOperation.current = undefined;
      editBaseline.current = result.collection;
      setDetailState((previous) =>
        previous.status === "ready"
          ? { ...previous, page: { ...previous.page, collection: result.collection } }
          : previous,
      );
      setEditName(result.collection.name);
      setEditDescription(result.collection.description);
      setEditColor(result.collection.color ?? "slate");
      setEditOpen(false);
      setEditConflictVersion(null);
      if (blockerRef.current.state !== "blocked") focusAfterReply(() => editButtonRef.current);
      releaseNavigation("edit");
    } catch (error) {
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      if (blockerRef.current.state === "blocked") blockerRef.current.reset();
      if (isCollectionConflict(error)) {
        editOperation.current = undefined;
        setEditConflictVersion(collection.version);
        await refreshDetail();
      } else {
        setEditError(collectionFailureMessage(error, "Collection details could not be saved. Try again."));
      }
    } finally {
      if (accountGeneration.current === account && viewIdentity.current === view) setEditPending(false);
    }
  }

  function askStatusChange(action: CollectionStatusAction) {
    setArchiveError("");
    setStatusAction(action);
  }

  /** Says that the collection is in the recycle bin, and offers Undo on the page that follows. */
  function offerDeleteUndo(deleted: MediaCollectionSummary, version: number, parentId: string | undefined) {
    const account = accountGeneration.current;
    const openBin = {
      label: "Open recycle bin",
      onClick: () => navigate(mediaRecycleBinPath({ show: "collections", asset: deleted.id })),
    };
    let used = false;
    const isCurrent = () => chain.isCurrent() && accountGeneration.current === account;
    async function undo() {
      if (used || !isCurrent() || !chain.show(`Restoring ${deleted.name}.`)) return;
      used = true;
      try {
        // The version check refuses a second restore, such as one from the recycle bin in another tab.
        await mutateMediaCollection(await getIdToken(), {
          action: "restore",
          requestId: newRequestId(),
          collectionId: deleted.id,
          baseVersion: version,
        });
        if (!isCurrent()) return;
        // The server decides which list holds it. A read that began before the restore must not win.
        if (parentId) {
          insideGeneration.current++;
          void loadInside(parentId, undefined);
        } else {
          keepsList.current = true;
          setListAttempt((value) => value + 1);
        }
        chain.show(`${deleted.name} restored.`);
      } catch (error) {
        if (!isCurrent()) return;
        chain.show(
          isCollectionConflict(error)
            ? "This collection changed in the recycle bin. Open the recycle bin to check it."
            : `Could not confirm that ${deleted.name} was restored. Open the recycle bin to check it.`,
          { tone: "error", action: openBin },
        );
      }
    }
    const chain = showNoticeChain(`${deleted.name} moved to the recycle bin.`, {
      action: { label: "Undo", onClick: () => void undo() },
      secondaryAction: openBin,
      preserveOnNextRoute: true,
    });
  }

  async function changeLifecycle(action: CollectionStatusAction) {
    if (!collection || archivePending) return;
    const operation =
      archiveOperation.current?.action === action && archiveOperation.current.version === collection.version
        ? archiveOperation.current
        : { action, version: collection.version, requestId: newRequestId() };
    archiveOperation.current = operation;
    const account = accountGeneration.current;
    const view = viewIdentity.current;
    setArchivePending(true);
    setArchiveError("");
    try {
      const token = await getIdToken();
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      const request = {
        requestId: operation.requestId,
        collectionId: collection.id,
        baseVersion: collection.version,
      };
      const deletedVersion = await sendStatusChange(token, action, request);
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      archiveOperation.current = undefined;
      setStatusAction(null);
      const parentId = detail?.path?.at(-1)?.id;
      if (deletedVersion !== undefined) offerDeleteUndo(collection, deletedVersion, parentId);
      if (blockerRef.current.state === "blocked") releaseNavigation();
      else {
        internalNavigation.current = true;
        navigate({
          pathname: mediaCollectionsPath(parentId),
          // A deleted collection leaves the list it was opened from. Archive and restore change lists.
          search: action === "delete" ? listSearch : "",
        });
      }
    } catch (error) {
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      if (blockerRef.current.state === "blocked") blockerRef.current.reset();
      if (isCollectionConflict(error)) {
        archiveOperation.current = undefined;
        setArchiveError("This collection changed. Reload it before trying again.");
        refreshDetail();
      } else {
        setArchiveError(collectionFailureMessage(error, "The collection could not be changed. Try again."));
      }
    } finally {
      if (accountGeneration.current === account && viewIdentity.current === view) setArchivePending(false);
    }
  }

  // Someone else may have moved the destination while the move dialog was open, so the server
  // answers where the collection is now. Only the path changes here: an upload can finish during
  // this read, and its newer item count must stay. The move is already done, so nothing waits.
  // Saving details keeps the collection in its place, so only another move makes this answer old.
  async function refreshPath(token: string, moved: MediaCollectionSummary, isCurrent: () => boolean) {
    const page = await listMediaCollectionItems(token, { collectionId: moved.id, limit: 1 }).catch(() => undefined);
    const path = page?.path;
    if (!path || !isCurrent()) return;
    setDetailState((previous) =>
      previous.status === "ready" && (previous.page.collection.parentId ?? null) === (moved.parentId ?? null)
        ? { ...previous, page: { ...previous.page, path } }
        : previous,
    );
  }

  async function moveCollection(destination: MediaCollectionSummary | null, path: MediaCollectionSummary[]) {
    if (!collection || movePending) return;
    const parentId = destination?.id ?? null;
    const accessKey = moveAccess?.key;
    const key = JSON.stringify([collection.id, collection.version, parentId, accessKey]);
    const operation = moveOperation.current?.key === key ? moveOperation.current : { key, requestId: newRequestId() };
    moveOperation.current = operation;
    const account = accountGeneration.current;
    const view = viewIdentity.current;
    setMovePending(true);
    setMoveError("");
    try {
      const token = await getIdToken();
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      const result = await mutateMediaCollection(token, {
        action: "move",
        requestId: operation.requestId,
        collectionId: collection.id,
        baseVersion: collection.version,
        parentId,
        ...(accessKey ? { accessKey } : {}),
      });
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      moveOperation.current = undefined;
      // The page stays as it is, with any unsaved details, and only its place changes.
      editBaseline.current = result.collection;
      setDetailState((previous) =>
        previous.status === "ready"
          ? {
              ...previous,
              page: {
                ...previous.page,
                collection: result.collection,
                path: path.map(({ id, name }) => ({ id, name })),
              },
            }
          : previous,
      );
      setMoveOpen(false);
      notice.show(`${result.collection.name} moved to ${destination?.name ?? "the top level"}.`);
      releaseNavigation();
      void refreshPath(
        token,
        result.collection,
        () => accountGeneration.current === account && viewIdentity.current === view,
      );
    } catch (error) {
      if (accountGeneration.current !== account || viewIdentity.current !== view) return;
      if (blockerRef.current.state === "blocked") blockerRef.current.reset();
      const access = moveAccessChange(error);
      if (access) {
        // The server moved nothing. A second, different list replaces the one that was accepted.
        if (moveAccess) setMoveError("Access changed while you were reading. Check the new list.");
        setMoveAccess(access);
      } else if (isCollectionConflict(error)) {
        moveOperation.current = undefined;
        setMoveAccess(null);
        setMoveError("This collection changed. Current details were reloaded; try the move again.");
        refreshDetail();
      } else {
        setMoveError(collectionFailureMessage(error, "The collection could not be moved. Try again."));
      }
    } finally {
      if (accountGeneration.current === account && viewIdentity.current === view) setMovePending(false);
    }
  }

  // The share window reads the latest version, so the saved record can hold details that a
  // colleague changed after this page loaded.
  function settleSharing(saved: MediaCollectionSummary | null) {
    setSharePending(false);
    if (!saved) {
      // A change that did not save keeps the person here to read why.
      if (blockerRef.current.state === "blocked") blockerRef.current.reset();
      return;
    }
    syncEditForm(saved);
    setDetailState((previous) =>
      previous.status === "ready" ? { ...previous, page: { ...previous.page, collection: saved } } : previous,
    );
    releaseNavigation();
  }

  // The items join the destination before they leave this collection, so an interrupted move
  // leaves them in both and never in neither. A repeat finishes it.
  async function moveItems(
    refs: readonly MediaCollectionItemRef[],
    destination: MediaCollectionSummary,
  ): Promise<string | null> {
    const account = accountGeneration.current;
    const view = viewIdentity.current;
    const isCurrent = () => accountGeneration.current === account && viewIdentity.current === view;
    const getSessionToken = sessionTokenGetter(getIdToken, "Sign in again to move these files.");
    setItemsMoving(true);
    try {
      await addRefsToCollection(getSessionToken, destination.id, refs, destination.membershipVersion);
      if (!isCurrent()) return null;
      return (await removeItems(refs, destination.name, getSessionToken))
        ? null
        : `The files are in ${destination.name} and still in this collection. Try again to finish the move.`;
    } catch (error) {
      return collectionFailureMessage(error, "The files could not be moved. Try again.");
    } finally {
      if (isCurrent()) setItemsMoving(false);
    }
  }

  async function removeItems(
    refs: readonly MediaCollectionItemRef[],
    movedTo?: string,
    getToken = getIdToken,
  ): Promise<boolean> {
    if (!collection || removePending || collection.lifecycle !== "active" || refs.length < 1 || refs.length > 30)
      return false;
    const key = JSON.stringify(refs);
    const keys = new Set(refs.map(mediaCollectionRefKey));
    const operation =
      removeOperation.current?.key === key
        ? removeOperation.current
        : { key, version: collection.membershipVersion, requestId: newRequestId() };
    removeOperation.current = operation;
    const account = accountGeneration.current;
    const view = viewIdentity.current;
    const previousItems = detail?.items ?? [];
    setRemovePending(key);
    setRemoveError("");
    try {
      const getCurrentToken = async () => {
        const token = await getToken();
        if (accountGeneration.current !== account || viewIdentity.current !== view) {
          throw new Error("The account or the collection changed.");
        }
        return token;
      };
      const result = await setCollectionRefs(
        getCurrentToken,
        {
          collectionId: collection.id,
          requestId: operation.requestId,
          baseMembershipVersion: operation.version,
          present: false,
          refs: [...refs],
        },
        ({ baseMembershipVersion, requestId }) => {
          if (accountGeneration.current === account && viewIdentity.current === view) {
            removeOperation.current = { key, version: baseMembershipVersion, requestId };
          }
        },
      );
      if (accountGeneration.current !== account || viewIdentity.current !== view) return false;
      if (result.collectionId !== collection.id) throw new Error("Collection response identity mismatch");
      // Other files came in or left since this page read its items.
      const changedElsewhere = result.retried || operation.version !== collection.membershipVersion;
      if (changedElsewhere) shownAdditions.current = -1;
      removeOperation.current = undefined;
      const changedRefs = confirmedCollectionChangedRefs(result, refs);
      const hiddenCount =
        typeof result.hiddenChangedCount === "number" &&
        Number.isSafeInteger(result.hiddenChangedCount) &&
        result.hiddenChangedCount > 0
          ? result.hiddenChangedCount
          : 0;
      setDetailState((previous) =>
        previous.status !== "ready"
          ? previous
          : {
              ...previous,
              page: {
                ...previous.page,
                collection: withMembershipChange(
                  previous.page.collection,
                  result.membershipVersion,
                  result.changed ? -refs.length : 0,
                ),
                items: previous.page.items.filter((candidate) => !keys.has(mediaCollectionRefKey(candidate.ref))),
                subclips: previous.page.subclips?.filter(
                  (candidate) => !keys.has(mediaCollectionRefKey(candidate.ref)),
                ),
              },
            },
      );
      if (movedTo) {
        notice.show(`${itemCountLabel(refs.length)} moved to ${movedTo}.`);
      } else if (changedRefs) {
        const changedKeys = new Set(changedRefs.map(mediaCollectionRefKey));
        const removedItems = previousItems.filter((item) => changedKeys.has(mediaCollectionRefKey(item.ref)));
        if (removedItems.length === changedRefs.length) {
          const owner = {
            account,
            collectionId: collection.id,
            collectionName: collection.name,
            membershipVersion: result.membershipVersion,
            refs: changedRefs,
            removedItems,
            view,
            // After a retry the earlier places are out of date, so Undo reads the items again.
            load: !changedElsewhere && detailStateRef.current.status === "ready" ? detailStateRef.current.load : 0,
          };
          let used = false;
          const message =
            `${itemCountLabel(changedRefs.length)} removed from ${owner.collectionName}.` +
            (hiddenCount ? ` ${itemCountLabel(hiddenCount)} could not be restored with Undo.` : "");
          notice.show(message, {
            action: {
              label: "Undo",
              onClick: () => {
                const current = detailStateRef.current;
                if (
                  used ||
                  !notice.isCurrent() ||
                  accountGeneration.current !== owner.account ||
                  viewIdentity.current !== owner.view ||
                  current.status !== "ready" ||
                  current.page.collection.id !== owner.collectionId ||
                  current.page.collection.membershipVersion !== owner.membershipVersion
                )
                  return;
                used = true;
                notice.show(`Undoing the removal from ${owner.collectionName}.`);
                void getIdToken()
                  .then((token) => {
                    const latest = detailStateRef.current;
                    if (
                      !notice.isCurrent() ||
                      accountGeneration.current !== owner.account ||
                      viewIdentity.current !== owner.view ||
                      latest.status !== "ready" ||
                      latest.page.collection.id !== owner.collectionId ||
                      latest.page.collection.membershipVersion !== owner.membershipVersion
                    ) {
                      throw new Error("Collection context changed before Undo");
                    }
                    return setMediaCollectionItems(token, {
                      collectionId: owner.collectionId,
                      requestId: newRequestId(),
                      baseMembershipVersion: owner.membershipVersion,
                      present: true,
                      refs: [...owner.refs],
                    });
                  })
                  .then((reversed) => {
                    if (
                      !notice.isCurrent() ||
                      accountGeneration.current !== owner.account ||
                      viewIdentity.current !== owner.view
                    )
                      return;
                    if (reversed.collectionId !== owner.collectionId) {
                      throw new Error("Collection response identity mismatch");
                    }
                    if (!reversed.changed) {
                      refreshDetail();
                      notice.show(`The items changed before Undo. ${owner.collectionName} was reloaded.`, {
                        tone: "error",
                      });
                      return;
                    }
                    const restoredNotice = `${itemCountLabel(owner.refs.length)} restored to ${owner.collectionName}.`;
                    const shown = detailStateRef.current;
                    if (shown.status === "ready" && shown.load !== owner.load) {
                      // The items were read again since the removal, so their earlier places are out of date.
                      refreshDetail();
                      notice.show(restoredNotice);
                      return;
                    }
                    const removedByKey = new Map(
                      owner.removedItems.map((item) => [mediaCollectionRefKey(item.ref), item]),
                    );
                    setDetailState((previous) => {
                      if (
                        previous.status !== "ready" ||
                        previous.page.collection.id !== owner.collectionId ||
                        previous.page.collection.membershipVersion !== owner.membershipVersion
                      )
                        return previous;
                      const currentByKey = new Map(
                        previous.page.items.map((item) => [mediaCollectionRefKey(item.ref), item]),
                      );
                      const priorOrder = new Set(previousItems.map((item) => mediaCollectionRefKey(item.ref)));
                      const restored = previousItems.flatMap((item) => {
                        const key = mediaCollectionRefKey(item.ref);
                        const value = currentByKey.get(key) ?? removedByKey.get(key);
                        return value ? [value] : [];
                      });
                      const addedLater = previous.page.items.filter(
                        (item) => !priorOrder.has(mediaCollectionRefKey(item.ref)),
                      );
                      return {
                        ...previous,
                        page: {
                          ...previous.page,
                          collection: withMembershipChange(
                            previous.page.collection,
                            reversed.membershipVersion,
                            owner.refs.length,
                          ),
                          items: [...restored, ...addedLater],
                        },
                      };
                    });
                    notice.show(restoredNotice);
                  })
                  .catch((failure) => {
                    if (
                      !notice.isCurrent() ||
                      accountGeneration.current !== owner.account ||
                      viewIdentity.current !== owner.view
                    )
                      return;
                    if (failure instanceof HttpError && failure.status === 409) {
                      refreshDetail();
                      notice.show(`${owner.collectionName} changed before Undo. The collection was reloaded.`, {
                        tone: "error",
                      });
                      return;
                    }
                    notice.show(
                      `The removal from ${owner.collectionName} could not be undone. Reload the collection.`,
                      { tone: "error" },
                    );
                  });
              },
            },
          });
        } else if (notice.available)
          notice.show(`Items were removed from ${collection.name}. Undo is unavailable for this response.`);
      } else if (notice.available)
        notice.show(
          result.changed
            ? `Items were removed from ${collection.name}. Undo is unavailable for this response.`
            : `No items were removed from ${collection.name}.`,
        );
      focusAfterReply(() => itemsHeadingRef.current);
      releaseNavigation();
      return true;
    } catch (error) {
      if (accountGeneration.current !== account || viewIdentity.current !== view) return false;
      if (blockerRef.current.state === "blocked") blockerRef.current.reset();
      if (isCollectionConflict(error)) {
        removeOperation.current = undefined;
        setRemoveError(
          "Collection items changed. The current collection was reloaded; review your selection and try again.",
        );
        refreshDetail();
      } else {
        setRemoveError(collectionFailureMessage(error, "Collection items could not be removed. Try again."));
      }
      return false;
    } finally {
      if (accountGeneration.current === account && viewIdentity.current === view) setRemovePending("");
    }
  }

  async function togglePin(target: MediaCollectionSummary) {
    if (!pins || pinPending) return;
    const pinned = !pinIds.includes(target.id);
    const account = accountGeneration.current;
    setPinPending(target.id);
    setPinError("");
    try {
      const next = await pinStore.save(userId, target.id, pinned);
      if (accountGeneration.current !== account) return;
      setPinState({ userId, pins: next });
    } catch (error) {
      if (accountGeneration.current === account) {
        setPinError(collectionFailureMessage(error, "Your collection pin could not be saved. Try again."));
      }
    } finally {
      if (accountGeneration.current === account) setPinPending("");
    }
  }

  function refreshDetail() {
    if (!collectionId) return;
    const current = ++generation.current;
    setDetailLoadingMore(false);
    // Staff may have loaded more items: read the same pages again, so none of them disappear.
    const shown = detailStateRef.current;
    const pages = shown.status === "ready" && shown.page.collection.id === collectionId ? shown.pages : 1;
    return listMediaCollectionItemsFromSession(collectionId, undefined, current, false, pages);
  }

  async function reloadCollectionDetails() {
    if (editPending) return;
    const view = viewIdentity.current;
    const account = accountGeneration.current;
    const trigger = document.activeElement;
    setEditPending(true);
    try {
      const version = await refreshDetail();
      if (
        version !== undefined &&
        version !== editConflictVersion &&
        viewIdentity.current === view &&
        accountGeneration.current === account &&
        (document.activeElement === trigger || focusIsLost())
      ) {
        focusAfterReply(() => editNameLabelRef.current?.control);
      }
    } finally {
      if (viewIdentity.current === view && accountGeneration.current === account) setEditPending(false);
    }
  }

  const listPagingWaits = Boolean(listLoadingScope) || (listState.status === "ready" && Boolean(listState.refreshing));
  async function loadMoreCollections(scope: MediaCollectionListScope) {
    if (listState.status !== "ready" || listState.refreshing || listLoadingScope) return;
    const cursor = listState.cursors[scope];
    if (!cursor && scope !== "shared") return;
    const current = generation.current;
    const paging = listMoreGeneration.current;
    setListLoadingScope(scope);
    setListMoreError("");
    try {
      const result =
        scope === "shared"
          ? await readSharedCollections(cursor ?? undefined)
          : {
              ...(await listMediaCollections(await getIdToken(), {
                scope,
                lifecycle,
                ...topLevelOnly,
                cursor: cursor ?? undefined,
                limit: 30,
              })),
              sharedError: listState.sharedError,
            };
      if (generation.current !== current || listMoreGeneration.current !== paging) return;
      setListState((previous) =>
        previous.status !== "ready"
          ? previous
          : {
              ...previous,
              records: [...previous.records, ...result.collections],
              cursors: { ...previous.cursors, [scope]: result.nextCursor },
              sharedError: result.sharedError,
            },
      );
    } catch (error) {
      if (generation.current === current && listMoreGeneration.current === paging) {
        setListMoreError(collectionFailureMessage(error, "More collections could not be loaded. Try again."));
      }
    } finally {
      if (generation.current === current && listMoreGeneration.current === paging) setListLoadingScope("");
    }
  }

  const pinMessage = pinError ? (
    <InlineMessage tone="error" title="Pin was not saved">
      {pinError}
    </InlineMessage>
  ) : pinsReady && !pins ? (
    <InlineMessage tone="error" title="Collection pins could not be loaded">
      Reload the page to try again.
    </InlineMessage>
  ) : null;

  const createForm = (
    <form className="media-collection-create" onSubmit={createCollection}>
      {collectionId ? <h4>New collection inside {collection?.name}</h4> : <h3>New collection</h3>}
      <label>
        Name
        <TextInput
          autoFocus
          required
          maxLength={120}
          value={createName}
          disabled={createPending}
          onChange={(event) => {
            setCreateName(event.target.value);
            changeCreateIntent();
          }}
        />
      </label>
      {collectionId ? (
        <p>
          {collection?.scope === "all_staff"
            ? "All active staff can see and organize it, like this collection."
            : collection?.shared
              ? "The people who can open this collection can open it too."
              : "Only you can see it until you share it."}
        </p>
      ) : (
        <>
          <label>
            Who can see and organize it?
            <Select
              value={createScope}
              disabled={createPending}
              onChange={(event) => {
                setCreateScope(event.target.value as MediaCollectionScope);
                changeCreateIntent();
              }}
            >
              <option value="private">Only me</option>
              <option value="all_staff">All active staff</option>
            </Select>
          </label>
          <p>
            {createScope === "private"
              ? "Only you can see this collection until you share it. Each file keeps its existing access."
              : "All active staff can see and organize this collection. Each file still requires its own access."}
          </p>
        </>
      )}
      <label>
        Description <span>(optional)</span>
        <Textarea
          rows={3}
          maxLength={500}
          value={createDescription}
          disabled={createPending}
          onChange={(event) => {
            setCreateDescription(event.target.value);
            changeCreateIntent();
          }}
        />
      </label>
      <CollectionColorField
        value={createColor}
        disabled={createPending}
        onChange={(color) => {
          setCreateColor(color);
          changeCreateIntent();
        }}
      />
      {createError ? (
        <InlineMessage tone="error" title="Collection was not created">
          {createError}
        </InlineMessage>
      ) : null}
      <div className="button-row">
        <AsyncActionButton
          type="submit"
          variant="primary"
          label="Create collection"
          pending={createPending}
          pendingLabel="Creating"
          disabled={!createName.trim()}
        />
        <Button
          disabled={createPending}
          onClick={() => {
            setCreateOpen(false);
            setCreateError("");
            createOperation.current = undefined;
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );

  function loadSavedDetails() {
    if (!collection) return;
    setEditName(collection.name);
    setEditDescription(collection.description);
    setEditColor(collection.color ?? "slate");
    setEditError("");
    setEditConflictVersion(null);
    editOperation.current = undefined;
  }

  function closeEdit() {
    setEditOpen(false);
    loadSavedDetails();
    requestAnimationFrame(() => editButtonRef.current?.focus());
  }

  function openCollection({ id }: { id: string }) {
    navigate({ pathname: mediaCollectionsPath(id), search: listSearch });
  }

  if (collectionId) {
    const canArrange = Boolean(collection && canArrangeCollection(collection));
    // The path is complete for everyone who can arrange, so its length is the level above this one.
    const canShare = collection?.scope === "private" && collection.access === "manage_sharing";
    const canCreateInside = canArrange && (detail?.path?.length ?? 0) + 1 < MAX_COLLECTION_DEPTH;
    const canOrganize = Boolean(collection?.canEdit && collection.lifecycle === "active");
    const ownerOnly = collection?.scope === "private" && !collection.shared;
    const empty = ownerOnly || (detail?.withheld === false && !detail.hasMore);
    const deletion = collection?.deletion;
    const hasItems = Boolean(detail?.items.length || detail?.subclips?.length);
    const page = (
      <section className="layout-page media-collections-library" aria-labelledby="media-collection-title">
        {blocker.state === "blocked" && !mutationPending && !viewerOpen ? (
          <LeaveGuardDialog
            onCancel={() => blocker.reset()}
            onConfirm={() => {
              if (discardUpload.current) onDiscardExtra?.();
              if (discardVideo.current) onDiscardVideo?.();
              blocker.proceed();
            }}
          />
        ) : null}
        {blocker.state === "blocked" && mutationPending ? (
          <InlineMessage tone="warning" title="Change in progress">
            Wait for this change to finish before leaving the collection.
          </InlineMessage>
        ) : null}
        <nav className="media-collection-path" aria-label="Collection path">
          <Button
            className="layout-flush"
            variant="ghost"
            onClick={() => navigate({ pathname: mediaCollectionsPath(), search: listSearch })}
          >
            <Icon name="arrow-left" /> <span className="button-compact-label">All collections</span>
          </Button>
          {detail?.path?.map((step) => (
            <span key={step.id}>
              <Icon name="chevron-right" />
              <Button variant="ghost" onClick={() => openCollection(step)}>
                {step.name}
              </Button>
            </span>
          ))}
        </nav>
        {detailState.status === "loading" || (detailState.status === "ready" && !inside.loaded) ? (
          <LoadingIndicator label="Loading collection" />
        ) : detailState.status === "error" && detailState.deleted ? (
          <InlineMessage tone="warning" title="This collection was deleted">
            <span>
              {detailState.deleted.canRestore
                ? "Its files are still in the media library. Restore the collection from the recycle bin to open it again."
                : "Its files are still in the media library. The person who made it can restore it from the recycle bin."}
            </span>
            {detailState.deleted.canRestore && collectionId ? (
              <Button onClick={() => navigate(mediaRecycleBinPath({ show: "collections", asset: collectionId }))}>
                Open recycle bin
              </Button>
            ) : null}
          </InlineMessage>
        ) : detailState.status === "error" ? (
          <InlineMessage tone="error" title="Collection unavailable">
            <span>{detailState.message}</span>
            <Button onClick={() => setDetailAttempt((value) => value + 1)}>Try again</Button>
          </InlineMessage>
        ) : collection ? (
          <>
            <header className="layout-heading">
              <div className="media-collection-detail-title">
                <span
                  className="media-collection-folder-mark"
                  data-color={collection.color ?? "slate"}
                  aria-hidden="true"
                >
                  <Icon name="folder" />
                </span>
                <div>
                  <h2 id="media-collection-title">{collection.name}</h2>
                  {collection.description ? (
                    <p className="media-collection-description">{collection.description}</p>
                  ) : null}
                  <p className="media-collection-access">
                    <CollectionAudienceBadge collection={collection} />
                    {ownerOnly
                      ? "Only you can see this collection. Each file keeps its existing access."
                      : collection.scope === "all_staff"
                        ? "All active staff can organize this collection. Each file keeps its existing access."
                        : collection.ownerName === undefined
                          ? "Only you and the people you chose can see this collection. Each file keeps its existing access."
                          : `${collection.ownerName ?? "A colleague"} shared this collection with you. You can ${collection.access === "manage_sharing" ? "organize and share" : collection.canEdit ? "organize" : "view"} it. Each file keeps its existing access.`}
                  </p>
                </div>
              </div>
              <div className="media-collection-heading-actions">
                {canOrganize ? (
                  <Button
                    ref={editButtonRef}
                    aria-label="Edit"
                    aria-expanded={editOpen}
                    disabled={editPending}
                    onClick={() => (editOpen ? closeEdit() : setEditOpen(true))}
                  >
                    <Icon name="pencil" />
                    <span className="button-compact-label">Edit</span>
                  </Button>
                ) : null}
                {canShare ? (
                  <Button aria-label="Share" onClick={() => setShareOpen(true)}>
                    <Icon name="users" />
                    <span className="button-compact-label">Share</span>
                  </Button>
                ) : null}
                {canArrange ? (
                  <Button
                    aria-label="Move"
                    onClick={() => {
                      setMoveError("");
                      setMoveAccess(null);
                      setMoveOpen(true);
                    }}
                  >
                    <Icon name="folder" />
                    <span className="button-compact-label">Move</span>
                  </Button>
                ) : null}
                <CopyMediaLink key={collection.id} path={mediaPermalink(mediaCollectionsPath(collection.id))} />
                <Button
                  variant="ghost"
                  disabled={!pins || Boolean(pinPending)}
                  aria-pressed={pinIds.includes(collection.id)}
                  aria-label={`${pinIds.includes(collection.id) ? "Unpin" : "Pin"} ${collection.name}`}
                  onClick={() => void togglePin(collection)}
                >
                  <Icon name="pin" />
                  <span className="button-compact-label">{pinIds.includes(collection.id) ? "Unpin" : "Pin"}</span>
                </Button>
                {canOrganize ? (
                  <Menu
                    variant="ghost"
                    label="More collection actions"
                    tooltip="More collection actions"
                    items={[
                      {
                        key: "archive",
                        label: "Archive collection",
                        onSelect: () => askStatusChange("archive"),
                      },
                      ...(deletion
                        ? [
                            {
                              key: "delete",
                              label: "Delete collection",
                              danger: true,
                              disabledReason: deletion.itemCount
                                ? `This collection has ${itemCountLabel(deletion.itemCount)}. Archive it first, then delete it.`
                                : undefined,
                              onSelect: () => askStatusChange("delete"),
                            },
                          ]
                        : []),
                    ]}
                  />
                ) : null}
              </div>
            </header>
            {pinMessage}
            {collection.lifecycle === "archived" ? (
              <InlineMessage tone="warning" title="This collection is archived">
                {collection.canEdit ? (
                  <>
                    <span>Restore it before changing details or items.</span>
                    <Button onClick={() => askStatusChange("restore")}>Restore collection</Button>
                    {deletion ? <Button onClick={() => askStatusChange("delete")}>Delete collection</Button> : null}
                  </>
                ) : null}
              </InlineMessage>
            ) : null}
            {editOpen && canOrganize ? (
              <form
                className="media-collection-details-form"
                aria-label={`Edit ${collection.name}`}
                onSubmit={saveDetails}
              >
                <label ref={editNameLabelRef}>
                  Name
                  <TextInput
                    autoFocus
                    required
                    maxLength={120}
                    disabled={editPending}
                    value={editName}
                    onChange={(event) => {
                      setEditName(event.target.value);
                      editOperation.current = undefined;
                      setEditError("");
                    }}
                  />
                </label>
                <label>
                  Description
                  <Textarea
                    rows={3}
                    maxLength={500}
                    disabled={editPending}
                    value={editDescription}
                    onChange={(event) => {
                      setEditDescription(event.target.value);
                      editOperation.current = undefined;
                      setEditError("");
                    }}
                  />
                </label>
                <CollectionColorField
                  value={editColor}
                  disabled={editPending}
                  onChange={(color) => {
                    setEditColor(color);
                    editOperation.current = undefined;
                    setEditError("");
                  }}
                />
                {editConflictVersion !== null ? (
                  <InlineMessage tone="warning" title="This collection changed">
                    <span>
                      {collection.version === editConflictVersion
                        ? "Your text is still here. Load the current details before saving again."
                        : "Your text is still here. Save again to apply your edits over the saved details, or load the saved version."}
                    </span>
                    {collection.version === editConflictVersion ? (
                      <Button disabled={editPending} onClick={() => void reloadCollectionDetails()}>
                        Load current details
                      </Button>
                    ) : (
                      <LoadSavedVersion
                        disabled={editPending}
                        unsaved={editDirty}
                        draft={editForm.current}
                        saved={{
                          name: collection.name,
                          description: collection.description,
                          color: collection.color ?? "slate",
                        }}
                        onLoad={() => {
                          loadSavedDetails();
                          focusAfterReply(() => editNameLabelRef.current?.control);
                        }}
                      >
                        Load the saved version
                      </LoadSavedVersion>
                    )}
                  </InlineMessage>
                ) : null}
                {editError ? (
                  <InlineMessage tone="error" title="Collection details were not saved">
                    {editError}
                  </InlineMessage>
                ) : null}
                <div className="button-row">
                  <AsyncActionButton
                    type="submit"
                    variant="primary"
                    label="Save collection details"
                    pending={editPending}
                    pendingLabel="Saving"
                    disabled={!editDirty || collection.version === editConflictVersion}
                  />
                  <Button disabled={editPending} onClick={closeEdit}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : null}
            {canArrange || inside.records.length || inside.error ? (
              <section className="layout-section" aria-labelledby="media-collection-inside-title">
                <div className="layout-heading">
                  <div>
                    <h3 id="media-collection-inside-title" ref={insideHeadingRef} tabIndex={-1}>
                      {lifecycle === "archived" ? "Archived collections inside" : "Collections inside"}
                    </h3>
                    {inside.records.length || inside.error ? null : <p>No collections inside.</p>}
                    {canArrange && !canCreateInside ? (
                      <p>Collections can be nested up to {MAX_COLLECTION_DEPTH} levels, and this one is at the last.</p>
                    ) : null}
                  </div>
                  {canCreateInside && lifecycle === "active" ? (
                    <Button aria-expanded={createOpen} onClick={() => setCreateOpen((value) => !value)}>
                      {createOpen ? "Close new collection" : "New collection inside"}
                    </Button>
                  ) : null}
                </div>
                {createOpen && canCreateInside ? createForm : null}
                {inside.records.length ? (
                  <MediaCollectionCards
                    records={inPinOrder(inside.records, pinIds)}
                    pinIds={pinIds}
                    pinsDisabled={!pins || Boolean(pinPending)}
                    onOpen={openCollection}
                    onTogglePin={(item) => void togglePin(item)}
                  />
                ) : null}
                {inside.error ? (
                  <InlineMessage tone="error" title="Collections inside were not loaded">
                    <span>{inside.error}</span>
                    <Button
                      disabled={inside.pending}
                      onClick={() => void loadInside(collection.id, inside.cursor ?? undefined)}
                    >
                      Try again
                    </Button>
                  </InlineMessage>
                ) : inside.cursor ? (
                  <div className="button-row">
                    <Button
                      disabled={inside.pending}
                      onClick={() => void loadInside(collection.id, inside.cursor ?? undefined)}
                    >
                      {inside.pending ? "Loading collections" : "Load more collections"}
                    </Button>
                  </div>
                ) : null}
              </section>
            ) : null}
            {moveOpen ? (
              <CollectionDestinationDialog
                title={`Move ${collection.name}`}
                description="Everything inside moves with it. Links to the collection and its files stay the same."
                scopes={[collection.scope]}
                currentId={collection.parentId ?? null}
                movingId={collection.id}
                allowTopLevel
                pending={movePending}
                error={moveError}
                accessChanges={moveAccess?.changes ?? null}
                getIdToken={getIdToken}
                onChoose={(destination, path) => void moveCollection(destination, path)}
                onChooseAgain={() => {
                  setMoveAccess(null);
                  setMoveError("");
                }}
                onClose={() => setMoveOpen(false)}
              />
            ) : null}
            {shareOpen && canShare ? (
              <ShareCollectionDialog
                collection={collection}
                userId={userId}
                getIdToken={getIdToken}
                onSaving={() => setSharePending(true)}
                onSettled={settleSharing}
                onClose={() => setShareOpen(false)}
              />
            ) : null}
            <section className="layout-section media-collection-items" aria-labelledby="media-collection-items-title">
              <div className="layout-heading">
                <div>
                  <div className="media-collection-items-heading">
                    <h3 id="media-collection-items-title" ref={itemsHeadingRef} tabIndex={-1}>
                      Files
                    </h3>
                    {hasItems ? (
                      <span>
                        {detail.items.length}
                        {detail.hasMore ? " loaded" : ""}
                      </span>
                    ) : null}
                  </div>
                  {collection.canEdit ? (
                    <p>Removing an item from this collection does not delete or change the file.</p>
                  ) : null}
                </div>
              </div>
              {!hasItems ? (
                <EmptyState
                  title={empty ? "This collection is empty" : "No accessible items to show"}
                  description={
                    empty
                      ? canOrganize
                        ? "Browse a media source, select items, then choose Add to collection."
                        : undefined
                      : `Some files here may need access that you do not have.${canOrganize ? " Browse a media source to add files you can access." : ""}`
                  }
                  action={
                    canOrganize ? (
                      <div className="button-row">
                        {canBrowseImages ? (
                          <Button variant="primary" onClick={() => navigate(mediaImagesPath())}>
                            Browse images
                          </Button>
                        ) : null}
                        <Button
                          variant={canBrowseImages ? undefined : "primary"}
                          onClick={() => navigate(mediaVideosPath())}
                        >
                          Browse videos
                        </Button>
                      </div>
                    ) : undefined
                  }
                />
              ) : null}
              {orderTooLarge === collection.id ? (
                <InlineMessage role="status" title="Sorted by date added">
                  Collections with more than 1,000 items can only be sorted by date added.
                </InlineMessage>
              ) : null}
              {orderError ? (
                <InlineMessage tone="error" title="The order did not change">
                  {orderError}
                </InlineMessage>
              ) : null}
              {hasItems || detail.hasMore ? (
                <MediaCollectionItems
                  collection={collection}
                  items={detail.items}
                  subclips={detail.subclips}
                  withheld={detail.withheld}
                  principal={principal}
                  categories={categories}
                  getIdToken={getIdToken}
                  userId={userId}
                  removalPending={Boolean(removePending) || itemsMoving}
                  removalError={removeError}
                  onRemoveMany={(refs) => removeItems(refs)}
                  onMoveMany={moveItems}
                  onLoadMore={() => void loadMoreItems()}
                  loadingMore={detailLoadingMore || rereading === "all"}
                  hasMore={detail.hasMore}
                  pages={detailState.status === "ready" ? detailState.pages : 1}
                  load={detailState.status === "ready" ? detailState.load : 0}
                  sort={{
                    model: collectionItemSortModel(itemOrder),
                    onChange: (next) => {
                      setOrderError("");
                      setOrderTooLarge(null);
                      setOrderChoice({ userId, order: collectionItemOrder(next, itemOrder) });
                    },
                  }}
                  onReload={refreshDetail}
                  onViewerRiskChange={setViewerExitRisk}
                  onViewerSavingChange={setViewerSaving}
                  onSubclipViewerOpenChange={setSubclipViewerOpen}
                  navigationBlocked={blocker.state === "blocked"}
                  onKeepNavigation={() => blocker.reset?.()}
                  onDiscardNavigation={() => {
                    if (discardUpload.current) onDiscardExtra?.();
                    if (discardVideo.current) onDiscardVideo?.();
                    blocker.proceed?.();
                  }}
                  onInternalNavigation={() => {
                    internalNavigation.current = true;
                  }}
                />
              ) : null}
              {!hasItems && !detail.hasMore && removeError ? (
                <InlineMessage tone="error" title="Collection items were not removed">
                  {removeError}
                </InlineMessage>
              ) : null}
              {detailMoreError ? (
                <InlineMessage tone="error" title="More items were not loaded">
                  {detailMoreError}
                </InlineMessage>
              ) : null}
            </section>
            {statusAction ? (
              <CollectionStatusDialog
                name={collection.name}
                action={statusAction}
                itemCount={statusAction === "delete" ? deletion?.itemCount : undefined}
                pending={archivePending}
                error={archiveError}
                onConfirm={() => void changeLifecycle(statusAction)}
                onClose={() => setStatusAction(null)}
              />
            ) : null}
          </>
        ) : null}
      </section>
    );
    return (
      <DropOverlay
        canUpload={canUploadMedia(principal) && Boolean(collection) && !viewerOpen}
        // Without the right to add here, the upload window says why the files do not go to this collection.
        destination={canOrganize && collection ? collection.name : "the media library"}
        onFiles={(files) => routeChosenFiles(files, { collectionId })}
      >
        {page}
      </DropOverlay>
    );
  }

  const loadedRecords =
    listState.status === "ready" ? [...new Map(listState.records.map((item) => [item.id, item])).values()] : [];
  const orderedRecords = inPinOrder(
    loadedRecords.filter((item) => !scopeFilter || collectionListScope(item) === scopeFilter),
    pinIds,
  );
  function applySavedView(view: SavedMediaView) {
    const savedLocation = parseCollectionsMediaLocation(view.query);
    const next = encodeCollectionsMediaLocation(savedLocation.show, savedLocation.scope, null, view.id);
    internalNavigation.current = true;
    setRouteParams(next);
  }
  function removeMissingSavedView(reason?: "deleted") {
    const next = encodeCollectionsMediaLocation(lifecycle, scopeFilter, mediaLocation.selectedRef);
    internalNavigation.current = true;
    setRouteParams(next, { replace: true });
    if (reason === "deleted") return;
    window.setTimeout(() => {
      const controller = currentNotice.current;
      if (controller.isCurrent()) {
        controller.show("This saved view is no longer available. Current filters were kept.", { tone: "error" });
      }
    }, 0);
  }
  const listToolbar: MediaToolbarSurfaceConfiguration = {
    surface: "collections",
    view: "list",
    search: null,
    sort: null,
    display: null,
    upload: null,
    moreItems: [],
    shortcuts: null,
    filter: {
      properties: [
        {
          id: "status",
          label: "Status",
          picker: "options",
          appliedCount: lifecycle === "archived" ? 1 : 0,
          options: [
            { value: "active", label: "Active", selected: lifecycle === "active" },
            { value: "archived", label: "Archived", selected: lifecycle === "archived" },
          ],
        },
        {
          id: "scope",
          label: "Scope",
          picker: "options",
          appliedCount: scopeFilter ? 1 : 0,
          options: [
            ...MEDIA_COLLECTION_LIST_SCOPES.map((scope) => ({
              value: scope,
              label: COLLECTION_SCOPE_LABELS[scope],
              selected: scopeFilter === scope,
            })),
          ],
        },
      ],
      chips: [
        ...(lifecycle === "archived"
          ? [{ key: "status", field: "status", value: "archived", label: "Status: Archived" }]
          : []),
        ...(scopeFilter
          ? [
              {
                key: "scope",
                field: "scope",
                value: scopeFilter,
                label: `Scope: ${COLLECTION_SCOPE_LABELS[scopeFilter]}`,
                scopeLabel: "on this page",
              },
            ]
          : []),
      ],
      note: "Status loads collections. Scope filters the collections already on this page.",
      onSelect: (property, value) => {
        if (property === "status") writeLocation(value === "archived" ? "archived" : "active", scopeFilter, null);
        if (property === "scope")
          writeLocation(lifecycle, scopeFilter === value ? null : (value as MediaCollectionListScope), null);
      },
      onRemove: (chip) => {
        if (chip.key === "status") writeLocation("active", scopeFilter, null);
        if (chip.key === "scope") writeLocation(lifecycle, null, null);
      },
      onClearAll: clearFilters,
    },
  };
  return (
    <section className="layout-page media-collections-library" aria-labelledby="media-collections-title">
      {blocker.state === "blocked" && !mutationPending ? (
        <LeaveGuardDialog
          onCancel={() => blocker.reset()}
          onConfirm={() => {
            if (discardUpload.current) onDiscardExtra?.();
            if (discardVideo.current) onDiscardVideo?.();
            blocker.proceed();
          }}
        />
      ) : null}
      {blocker.state === "blocked" && mutationPending ? (
        <InlineMessage tone="warning" title="Change in progress">
          Wait for this change to finish before leaving the collection.
        </InlineMessage>
      ) : null}
      <header className="layout-heading">
        <div>
          <h2 id="media-collections-title">Collections</h2>
          <p>
            Organize media without copying or moving files. Keep a collection private, share it with people you choose,
            or open it to all staff.
          </p>
        </div>
        <Button
          className="media-collection-new-button"
          variant="primary"
          onClick={() => setCreateOpen((value) => !value)}
        >
          {createOpen ? "Close new collection" : "New collection"}
        </Button>
      </header>
      {createOpen ? createForm : null}
      {pinMessage}
      <MediaToolbar
        configuration={listToolbar}
        savedViews={{
          userId,
          surface: "collections",
          query: encodeCollectionsMediaLocation(lifecycle, scopeFilter, null).toString(),
          currentViewId: mediaLocation.view,
          onApply: applySavedView,
          onMissing: removeMissingSavedView,
        }}
      />
      {listMoreError ? (
        <InlineMessage tone="error" title="More collections were not loaded">
          {listMoreError}
        </InlineMessage>
      ) : null}
      {listState.status === "ready" && listState.sharedError ? (
        <InlineMessage tone="error" title="Collections shared with you were not loaded">
          <span>{listState.sharedError}</span>
          <Button disabled={listPagingWaits} onClick={() => void loadMoreCollections("shared")}>
            {listLoadingScope === "shared" ? "Loading" : "Try again"}
          </Button>
        </InlineMessage>
      ) : null}
      {listState.status === "loading" ? (
        <LoadingIndicator label={`Loading ${lifecycle} collections`} />
      ) : listState.status === "error" ? (
        <InlineMessage tone="error" title="Collections unavailable">
          <span>{listState.message}</span>
          <Button onClick={() => setListAttempt((value) => value + 1)}>Try again</Button>
        </InlineMessage>
      ) : orderedRecords.length === 0 && scopeFilter && loadedRecords.length > 0 ? (
        <EmptyState
          title="No collections in this scope"
          action={<Button onClick={() => writeLocation(lifecycle, null, null)}>Clear scope</Button>}
        />
      ) : orderedRecords.length === 0 ? (
        <EmptyState
          title={lifecycle === "active" ? "No active collections" : "No archived collections"}
          description={
            lifecycle === "active"
              ? "Create a private collection or one shared with all active staff."
              : "Archived collections will appear here."
          }
          action={
            lifecycle === "active" ? (
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                New collection
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <MediaCollectionCards
            records={orderedRecords}
            pinIds={pinIds}
            pinsDisabled={!pins || Boolean(pinPending)}
            onOpen={openCollection}
            onTogglePin={(item) => void togglePin(item)}
          />
          {listState.status === "ready" && Object.values(listState.cursors).some(Boolean) ? (
            <div className="button-row">
              {listState.cursors.private && (!scopeFilter || scopeFilter === "private") ? (
                <Button disabled={listPagingWaits} onClick={() => void loadMoreCollections("private")}>
                  {listLoadingScope === "private" ? "Loading private collections" : "Load more private collections"}
                </Button>
              ) : null}
              {listState.cursors.shared && !listState.sharedError && (!scopeFilter || scopeFilter === "shared") ? (
                <Button disabled={listPagingWaits} onClick={() => void loadMoreCollections("shared")}>
                  {listLoadingScope === "shared"
                    ? "Loading collections shared with me"
                    : "Load more collections shared with me"}
                </Button>
              ) : null}
              {listState.cursors.all_staff && (!scopeFilter || scopeFilter === "all_staff") ? (
                <Button disabled={listPagingWaits} onClick={() => void loadMoreCollections("all_staff")}>
                  {listLoadingScope === "all_staff"
                    ? "Loading all-staff collections"
                    : "Load more all-staff collections"}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

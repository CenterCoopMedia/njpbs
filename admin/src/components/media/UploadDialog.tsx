// One upload dialog for images, PDFs, WAV audio and videos (#1490, piece 11; design lines 50-55).
// Every Upload button, drop and Cmd/Ctrl+U opens it. Files are listed on the left and each goes to
// its own tab: videos to Videos, the rest to Images or Audio. The selected file's details sit on
// the right. After Start the dialog closes once, and the shell Uploads tray shows the progress. When a
// chooser opened the dialog, it stays open until the upload ends and shows the progress of its videos.
//
// The dialog hosts the two upload engines that already exist: the library queue
// (useMediaUploadQueue) and the video transfer queue (video-transfer-store). Both keep running
// after the dialog closes, which is how an upload survives a move to another Boardwalk screen.
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useAuth } from "../../context/AuthContext";
import { useShell } from "../../routes/ShellContext";
import { LeaveGuardDialog } from "../../routes/LeaveGuardDialog";
import { canUploadMedia } from "../../lib/access";
import {
  cmsUpdateMediaMetadata,
  HttpError,
  type MediaAssetSummary,
  type MediaCategoryDefinition,
  type UpdateMediaMetadata,
} from "../../lib/functions";
import { invalidateMediaLists, setMediaSourceCount } from "../../lib/media-session-cache";
import { formatVideoBytes } from "../../lib/media-format";
import { uploadMediaTagsText } from "../../lib/media-tags";
import { AUDIO_UPLOAD_MIME_TYPE, authorizedMediaUploadCategory, EMPTY_FILE_MESSAGE } from "../../lib/media-upload";
import { libraryUploader } from "../../lib/library-upload";
import { listMediaSources, uploadableSharedVideoSource } from "../../lib/source-media";
import { universalUploadAccept, unsupportedUploadMessage, VIDEO_UPLOAD_ACCEPT } from "../../lib/upload-destination";
import type { VideoUploadResult } from "../../lib/source-media-upload";
import {
  clearRejectedUploads,
  finishLibraryUpload,
  finishVideoUpload,
  registerLibraryUpload,
  registerVideoUpload,
  removeHeldVideo,
  routeChosenFiles,
  subscribeUploadRouter,
  uploadRouterSnapshot,
} from "../../lib/upload-router";
import {
  holdUploadWorkUntil,
  keepFinishedUploads,
  newUploadOwner,
  publishUploadQueue,
  reloadLibraryForUpload,
  routedLibraryDraftStore,
  setUploadOwnerDirty,
  subscribeUploadBatches,
  updateUploadRow,
  uploadBatchRows,
  uploadPlacementMessage,
  type UploadCollection,
} from "../../lib/upload-batch-store";
import { closeUploadDialog, type UploadDialogReuse, type UploadDialogRequest } from "../../lib/upload-dialog-store";
import { useMediaCategories } from "../../lib/use-media-categories";
import { useUploadCollections } from "../../lib/use-upload-collections";
import { saveUploadDefaults } from "../../lib/media-preferences-store";
import { readUploadDefaults, type UploadDefaults } from "../../lib/upload-defaults";
import {
  COLLECTION_GROUP_LABELS,
  MEDIA_COLLECTION_LIST_SCOPES,
  collectionListScope,
  collectionPlaceLabel,
  listMediaCollectionItems,
} from "../../lib/media-collections";
import { placeLibraryUpload } from "../../lib/upload-collections";
import {
  draftFor,
  MAX_ACTIVE_TRANSFERS,
  metadataFor,
  videoTransferQueue,
  type Transfer,
  type VideoTransferQueue,
  type VideoTransferSnapshot,
  type VideoTransferView,
} from "../../lib/video-transfer-store";
import { Icon, type IconName } from "../ui/Icon";
import { LoadingIndicator } from "../ui/LoadingIndicator";
import { Button, InlineMessage, Select, Textarea, TextInput } from "../ui/Primitives";
import { MediaUploadTagInput } from "./MediaTagInput";
import { chooseFileAgain } from "./shell-video-rows";
import { SCOPED_UPLOAD_ACCEPT, useMediaUploadQueue, type MediaUploadQueue } from "./useMediaUploadQueue";
import { mediaLabels } from "../../lib/media-labels";
import { shootLocationProblem } from "../../lib/shoot-location";
import { ShootLocationField } from "./ShootLocationField";
import { UploadStartingDetails } from "./UploadStartingDetails";
import { VideoRightsFields } from "./VideoRightsFields";
import "./UploadDialog.css";
import { focusIsLost } from "../../lib/focus-lost";
import { failureMessage } from "../../lib/upload-failure";

type Selection = { kind: "library"; id: string } | { kind: "video"; id: string } | null;

interface FileRow {
  key: string;
  name: string;
  icon: IconName;
  meta: string;
  error?: string;
  selection: Selection;
  /** Absent while a chosen video waits for the video queue; the row cannot be removed until then. */
  onRemove?: () => void;
  removeLabel?: string;
  /** The row's own next step: choose a lost video file again, or try a failed upload again. */
  resume?: { label: string; onResume?: () => void; text?: string };
}

const VIDEO_LIBRARY_ID = "video-library";
const VIDEO_LOOKUP_FAILED_MESSAGE = "The video library could not be reached. Try again, or remove this video.";
const VIDEO_QUEUE_UNAVAILABLE_MESSAGE =
  "Video uploads are unavailable in this browser. Remove this video, or upload it from another browser.";
const noSubscribe = () => () => {};

function libraryFileKind(file: File): { label: string; icon: IconName; destination: string } {
  if (file.type === AUDIO_UPLOAD_MIME_TYPE) return { label: "WAV audio", icon: "microphone", destination: "Audio" };
  if (file.type === "application/pdf") return { label: "PDF", icon: "file", destination: "Images" };
  return { label: "Image", icon: "image", destination: "Images" };
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

type OpenCollection =
  | { status: "loading" | "failed" }
  | {
      status: "ready";
      collection?: UploadCollection;
      /** Why files do not go to the open collection. */ note?: string;
    };

/**
 * The collection page the dialog was opened from, or else the account's default collection. Its name and the account's access are read before
 * the dialog shows its form, so the form never promises a collection it cannot add to.
 */
export function useOpenCollection(
  collectionId: string | undefined,
  getIdToken: () => Promise<string>,
  /** The collection is the account's default, not the page behind the dialog. */
  isDefault = false,
) {
  const [state, setState] = useState<OpenCollection>({ status: collectionId ? "loading" : "ready" });
  useEffect(() => {
    if (!collectionId || state.status !== "loading") return;
    let alive = true;
    void (async () => {
      let next: OpenCollection;
      try {
        const { collection } = await listMediaCollectionItems(await getIdToken(), { collectionId, limit: 1 });
        const { id, name } = collection;
        next = !collection.canEdit
          ? { status: "ready", note: `You can view ${name} but not add to it, so these files do not go there.` }
          : collection.lifecycle !== "active"
            ? { status: "ready", note: `${name} is archived, so these files do not go there.` }
            : { status: "ready", collection: { id, name } };
      } catch (error) {
        next =
          error instanceof HttpError && [400, 403, 404].includes(error.status)
            ? {
                status: "ready",
                note: `You cannot open ${isDefault ? "your default" : "this"} collection, so these files do not go there.`,
              }
            : { status: "failed" };
      }
      if (alive) setState(next);
    })();
    return () => {
      alive = false;
    };
  }, [collectionId, getIdToken, isDefault, state.status]);
  return {
    state,
    retry: () => setState({ status: "loading" }),
    uploadWithout: () => setState({ status: "ready" }),
  };
}

/** The dialog the shell opens. It finds the video library and the upload categories first. */
export default function UploadDialog({ request }: { request: UploadDialogRequest }) {
  const { user, principal, userDoc } = useShell();
  const { getIdToken } = useAuth();
  // Read once: a default saved from this form must not change what the form already shows.
  const [defaults] = useState(() => readUploadDefaults(userDoc?.preferences));
  const { state: categoryRegistry, reload: reloadCategories } = useMediaCategories();
  const caller = request.caller;
  const takesVideo = !caller || caller.scope === "video";
  // "unavailable" is a refusal: the account has no video library it can upload to. "failed" means
  // the lookup itself failed (token or network); the chosen videos wait for Try again ("retrying").
  const [videoSource, setVideoSource] = useState<{ id: string } | "loading" | "unavailable" | "failed" | "retrying">(
    !takesVideo ? "unavailable" : request.videoSourceId ? { id: request.videoSourceId } : "loading",
  );
  useEffect(() => {
    if (videoSource !== "loading" && videoSource !== "retrying") return;
    let alive = true;
    void (async () => {
      try {
        const result = await listMediaSources(await getIdToken());
        const source = uploadableSharedVideoSource(result.sources);
        if (alive) setVideoSource(source ? { id: source.id } : "unavailable");
      } catch {
        if (alive) setVideoSource("failed");
      }
    })();
    return () => {
      alive = false;
    };
  }, [getIdToken, videoSource]);
  const [requestClose, setRequestClose] = useState<() => void>(() => () => closeUploadDialog());
  const openCollection = useOpenCollection(
    request.collectionId ?? defaults.collectionId ?? undefined,
    getIdToken,
    !request.collectionId,
  );
  let body: ReactNode;
  if (categoryRegistry.status === "loading" || videoSource === "loading" || openCollection.state.status === "loading") {
    body = (
      <div className="upload-dialog-loading">
        <LoadingIndicator label="Opening uploads" />
      </div>
    );
  } else if (categoryRegistry.status === "error") {
    body = (
      <div className="upload-dialog-loading">
        <h2 id="upload-dialog-title" className="sr-only">
          Upload media
        </h2>
        <InlineMessage tone="error" title="Uploads could not open">
          The media categories could not be loaded. Try again, or close this dialog.
        </InlineMessage>
        <div className="upload-dialog-loading-actions">
          <Button onClick={() => closeUploadDialog()}>Close</Button>
          <Button variant="primary" onClick={reloadCategories}>
            Try again
          </Button>
        </div>
      </div>
    );
  } else if (openCollection.state.status !== "ready") {
    body = (
      <div className="upload-dialog-loading">
        <h2 id="upload-dialog-title" className="sr-only">
          Upload media
        </h2>
        <InlineMessage tone="error" title="The collection could not be loaded">
          Try again, or upload the files without a collection.
        </InlineMessage>
        <div className="upload-dialog-loading-actions">
          <Button onClick={openCollection.uploadWithout}>Upload without a collection</Button>
          <Button variant="primary" onClick={openCollection.retry}>
            Try again
          </Button>
        </div>
      </div>
    );
  } else {
    body = (
      <UploadDialogBody
        openCollection={openCollection.state}
        defaults={defaults}
        onSaveDefaults={(value) => saveUploadDefaults(user.uid, value)}
        caller={caller}
        categories={categoryRegistry.categories}
        canUploadCategory={(category) => canUploadMedia(principal, category)}
        defaultCategory={authorizedMediaUploadCategory(principal, categoryRegistry.categories) ?? ""}
        getIdToken={getIdToken}
        onCloseRequestChange={setRequestClose}
        userId={user.uid}
        videoSourceId={typeof videoSource === "object" ? videoSource.id : null}
        videoLookup={
          videoSource === "failed" || videoSource === "retrying"
            ? { retrying: videoSource === "retrying", retry: () => setVideoSource("retrying") }
            : undefined
        }
      />
    );
  }
  return <UploadDialogFrame onCancel={() => requestClose()}>{body}</UploadDialogFrame>;
}

/** The modal frame. Focus returns to the control that opened it. */
export function UploadDialogFrame({ children, onCancel }: { children: ReactNode; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (element && !element.open) element.showModal?.();
    return () => {
      element?.close?.();
      // A trigger that went away while the dialog was open (a tray row's Review details) hands focus
      // to the page's Upload control. A workspace without one gets the shell's: the Uploads tray,
      // which shows its rows again once the dialog lets go of them, or else the main content.
      if (trigger?.isConnected) {
        trigger.focus();
        return;
      }
      const upload = document.querySelector<HTMLElement>('button[aria-label="Upload media"]:not(:disabled)');
      if (upload) {
        upload.focus();
        return;
      }
      // The tray lists its rows again in the render that follows this cleanup; focus it in the next frame.
      window.requestAnimationFrame(() => {
        if (!focusIsLost()) return;
        (
          document.querySelector<HTMLElement>(".media-upload-tray") ?? document.querySelector<HTMLElement>("main")
        )?.focus();
      });
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="upload-dialog"
      aria-labelledby="upload-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      // The dialog is in the shell, but React still bubbles its events to the page's handlers.
      onKeyDown={(event) => event.stopPropagation()}
    >
      {children}
    </dialog>
  );
}

export function UploadDialogBody({
  caller,
  openCollection,
  defaults,
  onSaveDefaults,
  categories,
  canUploadCategory,
  defaultCategory,
  getIdToken,
  onCloseRequestChange,
  userId,
  videoSourceId,
  videoLookup,
}: {
  caller: UploadDialogRequest["caller"];
  /** The collection page this was opened from, or the account's default: new files start with it. */
  openCollection?: { collection?: UploadCollection; note?: string };
  /** What this account's uploads start with. */
  defaults: UploadDefaults;
  onSaveDefaults: (value: UploadDefaults) => Promise<void>;
  categories: readonly MediaCategoryDefinition[];
  canUploadCategory: (category: string) => boolean;
  defaultCategory: string;
  getIdToken: () => Promise<string>;
  onCloseRequestChange: (close: () => void) => void;
  userId: string;
  videoSourceId: string | null;
  /** The video library lookup failed; chosen videos wait in the router until it is tried again. */
  videoLookup?: { retrying: boolean; retry: () => void };
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const descriptionId = useId();
  const [dragging, setDragging] = useState(false);
  const [selection, setSelection] = useState<Selection>(null);
  const [emptyVideos, setEmptyVideos] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [started, setStarted] = useState(false);
  const starting = useRef(false);
  const libraryScope = caller?.scope === "video" ? null : (caller?.scope ?? "library");
  const libraryAllowed = defaultCategory !== "" && libraryScope !== null;
  const uploadMedia = useMemo(() => libraryUploader(getIdToken), [getIdToken]);
  // The open collection stays a choice: a private one that a colleague shared is not in the lists.
  const collections = { ...useUploadCollections(userId, getIdToken), open: openCollection?.collection };
  // What "Collection for every file" last said. Files that staff changed one by one keep their own.
  const [batchCollection, setBatchCollection] = useState(openCollection?.collection);
  // The choice the dialog shows, so a file added later goes where the dialog says.
  const newFileCollection = useRef(batchCollection);
  const [savedDefaults, setSavedDefaults] = useState(defaults);
  const library = useMediaUploadQueue({
    newFileCollection: () => newFileCollection.current,
    onPlace: (id, asset, collection) => placeLibraryUpload(getIdToken, libraryOwner.current, id, asset, collection),
    categories,
    canUploadCategory,
    defaultCategory,
    initialState: defaults,
    draftStore: caller ? undefined : routedLibraryDraftStore,
    onBatchComplete: () => {
      invalidateMediaLists();
      if (!caller || caller.scope === "video") return;
      // The caller gets its assets after this render, which lists every file's final state.
      setCallerBatchDone(true);
    },
    // A caller's files have no draft to come back to, so until they upload they are unsaved work
    // the shell's leave warning counts.
    onDirtyChange: (dirty) => {
      if (caller) setUploadOwnerDirty(libraryOwner.current, dirty);
    },
    onUploaded: () => {
      invalidateMediaLists();
      // The dialog closes once a batch runs, so an upload that lands while it is still open means a
      // file failed its check and kept it open. The library behind it reloads as for a closed form.
      if (!caller) reloadLibraryForUpload(libraryOwner.current);
    },
    uploadMedia,
    uploadScope: libraryScope ?? "library",
  });
  // A video added later starts with the credit and license the dialog shows.
  const newVideoRights = useRef({ credit: "", license: "" });
  newVideoRights.current = { credit: library.batchCredit, license: library.batchLicense };
  const libraryOwner = useRef(library.owner);
  libraryOwner.current = library.owner;
  // Uploads can finish while a waiting file keeps the dialog open. Their rows, and any warning on
  // them, go to the shell tray when it closes; a caller gets its assets back, so only warnings go.
  useEffect(() => keepFinishedUploads(library.owner, caller ? "notes" : "all"), [library.owner, caller]);
  const [callerBatchDone, setCallerBatchDone] = useState(false);
  const delivered = useRef(false);
  /**
   * Hands a caller every asset that uploaded, once. A reused asset gets the credit, license and
   * alt text typed for its file, and its tray row says whether they were saved.
   */
  function deliverToCaller() {
    if (!caller || caller.scope === "video" || delivered.current) return;
    // A file that staff stopped is not used, also when it was already saved.
    const done = libraryRef.current.items.filter(
      (item) => item.status === "succeeded" && item.asset && !item.savedBeforeStop,
    );
    if (done.length === 0) return;
    delivered.current = true;
    const owner = libraryOwner.current;
    const onUploaded = caller.onUploaded;
    const sharedPlace = libraryRef.current.batchShootLocation.trim();
    // Files with the same bytes reuse one asset: save its details once and hand it over once.
    const reusedByAsset = new Map<string, (typeof done)[number][]>();
    for (const item of done) {
      if (!item.reused) continue;
      const group = reusedByAsset.get(item.asset!.id) ?? [];
      group.push(item);
      reusedByAsset.set(item.asset!.id, group);
    }
    const saves = Promise.all(
      [...reusedByAsset.values()].map((group) =>
        keepTypedDetails(withReusedPlace(group, sharedPlace), owner, getIdToken),
      ),
    );
    // The dialog closes before the saves settle, so the page warns on unload until they do.
    holdUploadWorkUntil(saves);
    void saves.then((kept) => {
      const assets = new Map<string, MediaAssetSummary>();
      for (const item of done) if (!assets.has(item.asset!.id)) assets.set(item.asset!.id, item.asset!);
      for (const result of kept) assets.set(result.asset.id, result.asset);
      onUploaded([...assets.values()], { reused: kept.flatMap((result) => result.reuse) });
    });
  }
  const refused = useRef<readonly FileRow[]>([]);
  /** After an upload the dialog closes, and only it names a refused file, so the Uploads list takes it over. */
  function listRefusedFiles() {
    if (refused.current.length === 0) return;
    publishUploadQueue(
      newUploadOwner(),
      refused.current.map(({ key, name, error }) => ({
        id: key,
        name,
        status: "failed",
        message: error,
        asset: null,
      })),
    );
  }
  useEffect(() => {
    if (!callerBatchDone) return;
    deliverToCaller();
    listRefusedFiles();
    closeUploadDialog();
    // deliverToCaller reads the latest items through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callerBatchDone]);
  const video = useVideoIntake(
    userId,
    videoSourceId,
    getIdToken,
    setNotice,
    caller?.scope === "video"
      ? (assets) => {
          caller.onUploaded(assets, { reused: [] });
          listRefusedFiles();
          closeUploadDialog();
        }
      : undefined,
  );
  const router = useSyncExternalStore(subscribeUploadRouter, uploadRouterSnapshot);
  const waiting = useWaitingFiles(router, library.intakeErrors, video.snapshot.transfers, emptyVideos);

  // The router hands chosen and dropped files to the dialog. Files chosen before a queue is ready
  // wait in the router.
  const libraryRef = useRef(library);
  libraryRef.current = library;
  useEffect(
    () =>
      registerLibraryUpload((files) => {
        if (!libraryAllowed) {
          libraryRef.current.setIntakeErrors(
            files.map((file) => ({
              fileName: file.name,
              message: libraryScope ? "Your account cannot upload these files." : "Choose a video file.",
            })),
          );
          return;
        }
        setSelection(null);
        waiting.holdLibrary(files);
        libraryRef.current.addFiles(files);
      }),
    [libraryAllowed],
  );
  const queue = video.queue;
  const ownsQueue = video.snapshot.ownsQueue;
  useVideoDetailsHandoff(queue, ownsQueue, libraryRef);
  useEffect(() => {
    if (!queue || !ownsQueue) return;
    let initialBatch = uploadRouterSnapshot().video.length > 0;
    return registerVideoUpload((picked) => {
      const empty = picked.filter((file) => file.size === 0);
      if (empty.length) setEmptyVideos((names) => [...names, ...empty.map((file) => file.name)]);
      const files = picked.filter((file) => file.size > 0);
      const before = queue.getSnapshot().transfers;
      try {
        if (files.length)
          queue.addRoutedFiles(files, initialBatch, {
            ...newVideoRights.current,
            // The server takes a collection only for the shared video library.
            ...(queue.sourceId === VIDEO_LIBRARY_ID ? { collection: newFileCollection.current } : {}),
          });
      } finally {
        initialBatch = false;
      }
      // A refused batch (the list is full) adds no rows, so nothing is held for it.
      waiting.holdVideos([...empty, ...(queue.getSnapshot().transfers !== before ? files : [])]);
    });
  }, [ownsQueue, queue]);
  // With no video library, videos are refused in plain words instead of waiting. A failed lookup is
  // not a refusal: its videos wait for Try again.
  useEffect(() => {
    if (videoSourceId || videoLookup || router.video.length === 0) return;
    setEmptyVideos((names) => [...names, ...router.video.map((file) => file.name)]);
    finishVideoUpload();
  }, [router.video, videoSourceId, videoLookup]);
  // Without browser locks the video queue never becomes this tab's, so its videos are refused here
  // in plain words instead of waiting, and the ready library files start without them.
  const queueRefused = Boolean(videoSourceId && video.snapshot.ownershipUnavailable);
  const lookupVideos = videoLookup || queueRefused ? router.video : [];

  const working = library.busy;
  const libraryItems = library.items.filter((item) => item.file && item.status !== "succeeded");
  // Uploads that finished while the dialog stays open, with the note their tray row carries.
  const batchRows = useSyncExternalStore(subscribeUploadBatches, uploadBatchRows);
  const finishedItems = library.items.filter((item) => item.file && item.status === "succeeded");
  const videoRows = video.prepared;
  const waitingVideos = videoSourceId && !queueRefused ? waiting.videos : [];
  const waitingLibrary = libraryAllowed ? waiting.library : [];
  const fileCollections = [
    ...libraryItems.map((item) => item.collection),
    ...videoRows.map((row) => draftFor(row).collection),
  ];
  const shownCollection =
    fileCollections.length === 0
      ? batchCollection
      : fileCollections.every((collection) => collection?.id === fileCollections[0]?.id)
        ? fileCollections[0]
        : ("mixed" as const);
  const nextCollection = shownCollection === "mixed" ? batchCollection : shownCollection;
  newFileCollection.current = nextCollection;
  const goesTo = (tab: string, collection: UploadCollection | undefined) =>
    `goes to ${tab}${collection ? ` and ${collection.name}` : ""}`;
  function chooseCollection(collection: UploadCollection | undefined) {
    setBatchCollection(collection);
    library.setCollectionForAll(collection);
    if (queue?.sourceId === VIDEO_LIBRARY_ID) for (const row of videoRows) queue.updateDraft(row.id, { collection });
  }
  /** Changes the credit or license of every waiting file. A file that staff gave its own keeps it. */
  function chooseForAll(field: "credit" | "license", value: string) {
    if (field === "credit") library.updateBatchCredit(value);
    else library.updateBatchLicense(value);
    const overridden = field === "credit" ? "creditOverridden" : "licenseOverridden";
    for (const row of videoRows) if (!draftFor(row)[overridden]) queue?.updateDraft(row.id, { [field]: value });
  }
  async function saveDefaults(value: UploadDefaults) {
    await onSaveDefaults(value);
    setSavedDefaults(value);
  }
  const rejected: FileRow[] = [
    ...router.rejected.map((name, index) => ({
      key: `rejected-${index}-${name}`,
      name,
      icon: "info" as const,
      meta: "",
      error: unsupportedUploadMessage(name),
      selection: null,
      onRemove: clearRejectedUploads,
    })),
    ...library.intakeErrors.map((error, index) => ({
      key: `intake-${index}-${error.fileName}`,
      name: error.fileName,
      icon: "info" as const,
      meta: "",
      error: error.message,
      selection: null,
      onRemove: () => library.setIntakeErrors(library.intakeErrors.filter((_, other) => other !== index)),
    })),
    ...emptyVideos.map((name, index) => ({
      key: `empty-${index}-${name}`,
      name,
      icon: "info" as const,
      meta: "",
      error: videoSourceId
        ? EMPTY_FILE_MESSAGE
        : caller?.scope === "image"
          ? "Choose an image file. Videos upload from Videos."
          : caller?.scope === "document"
            ? "Choose a PDF file. Videos upload from Videos."
            : "Video uploads are not available to your account.",
      selection: null,
      onRemove: () => setEmptyVideos((names) => names.filter((_, other) => other !== index)),
    })),
    ...waitingVideos
      .filter((file) => file.size === 0)
      .map((file, index) => ({
        key: `waiting-empty-${index}-${file.name}`,
        name: file.name,
        icon: "info" as const,
        meta: "",
        error: EMPTY_FILE_MESSAGE,
        selection: null,
      })),
  ];
  refused.current = rejected;
  const rows: FileRow[] = [
    ...video.restored.map((row): FileRow => {
      const legacy = !row.session && row.startRequested === undefined;
      const canceling = video.snapshot.cancelingIds.includes(row.id);
      const disabled = !ownsQueue || video.snapshot.isClearing || canceling;
      return {
        key: `restored-${row.id}`,
        name: row.name,
        icon: "video",
        meta: canceling
          ? "Canceling upload."
          : legacy
            ? "Saved by an older version. Clear this browser record, then add the file again."
            : `Video · ${formatVideoBytes(row.size)} · choose the file again to resume`,
        error: video.snapshot.states[row.id]?.error,
        selection: null,
        onRemove: disabled ? undefined : () => queue!.startCancel(row),
        removeLabel: legacy ? `Remove saved transfer ${row.name}` : `Cancel ${row.name}`,
        ...(legacy
          ? {}
          : {
              resume: {
                label: `Choose ${row.name} again to resume`,
                onResume: disabled ? undefined : () => chooseFileAgain(queue!, row.id),
              },
            }),
      };
    }),
    ...sentVideoRows(video, () => {
      // Only a caller's dialog waits for its videos. The general dialog stays ready for other files.
      if (caller) setStarted(true);
    }),
    ...videoRows.map((row) => ({
      key: `video-${row.id}`,
      name: row.name,
      icon: "video" as const,
      meta: `Video · ${formatVideoBytes(row.size)} · ${goesTo("Videos", draftFor(row).collection)}`,
      error: video.snapshot.states[row.id]?.error,
      selection: { kind: "video" as const, id: row.id },
      onRemove: () => queue?.startCancel(row),
    })),
    ...lookupVideos.map((file, index): FileRow => ({
      key: `lookup-video-${index}-${file.name}`,
      name: file.name,
      icon: "video",
      meta: videoLookup?.retrying
        ? "Looking for the video library…"
        : `Video · ${formatVideoBytes(file.size)} · goes to Videos`,
      error: queueRefused
        ? VIDEO_QUEUE_UNAVAILABLE_MESSAGE
        : videoLookup?.retrying
          ? undefined
          : VIDEO_LOOKUP_FAILED_MESSAGE,
      selection: null,
      onRemove: () => removeHeldVideo(file),
      ...(videoLookup
        ? {
            resume: {
              label: `Try again for ${file.name}`,
              text: "Try again",
              onResume: videoLookup.retrying ? undefined : videoLookup.retry,
            },
          }
        : {}),
    })),
    ...waitingVideos
      .filter((file) => file.size > 0)
      .map((file, index) => ({
        key: `waiting-video-${index}-${file.name}`,
        name: file.name,
        icon: "video" as const,
        // A waiting row already names its collection, so its text does not wrap and move the list later.
        meta: `Video · ${formatVideoBytes(file.size)} · ${goesTo("Videos", videoSourceId === VIDEO_LIBRARY_ID ? nextCollection : undefined)}`,
        selection: null,
      })),
    ...libraryItems.map((item) => {
      const kind = libraryFileKind(item.file!);
      return {
        key: `library-${item.id}`,
        name: item.file!.name,
        icon: kind.icon,
        meta: `${kind.label} · ${formatVideoBytes(item.file!.size)} · ${goesTo(kind.destination, item.collection)}`,
        error: item.status === "failed" ? (item.error ?? undefined) : undefined,
        selection: { kind: "library" as const, id: item.id },
        onRemove: () => library.removeItem(item.id),
        ...(item.status === "failed" && item.sendAgain
          ? {
              resume: {
                label: `Try again for ${item.file!.name}`,
                text: "Try again",
                onResume: working || router.converting > 0 ? undefined : () => tryAgain(item.id),
              },
            }
          : {}),
      };
    }),
    ...finishedItems.map((item) => {
      const kind = libraryFileKind(item.file!);
      const finished = batchRows.find((row) => row.owner === library.owner && row.id === item.id);
      const note = finished?.placement
        ? [finished.message, uploadPlacementMessage(finished.placement)].filter(Boolean).join(" ")
        : finished?.message;
      return {
        key: `finished-${item.id}`,
        name: item.file!.name,
        icon: "check" as const,
        meta: item.savedBeforeStop
          ? `${note} Close this window to open it${item.savedBeforeStop.recycle ? " or move it to the recycle bin" : ""}.`
          : (note ?? `${kind.label} · uploaded to ${kind.destination}`),
        selection: null,
      };
    }),
    ...waitingLibrary.map((file, index) => {
      const kind = libraryFileKind(file);
      return {
        key: `waiting-library-${index}-${file.name}`,
        name: file.name,
        icon: kind.icon,
        meta: `${kind.label} · ${formatVideoBytes(file.size)} · ${goesTo(kind.destination, nextCollection)}`,
        selection: null,
      };
    }),
    ...rejected,
  ];

  const selectedVideo = selection?.kind === "video" ? videoRows.find((row) => row.id === selection.id) : undefined;
  const selectedLibrary =
    !selectedVideo && library.current?.file && library.current.status !== "succeeded" ? library.current : undefined;
  const shownVideo = selectedVideo ?? (selectedLibrary ? undefined : videoRows[0]);
  const selectedKey = shownVideo ? `video-${shownVideo.id}` : selectedLibrary ? `library-${selectedLibrary.id}` : "";
  const videoDetails = videoRows.map((row) => metadataFor(queue!.withAssignment(row)));
  // The video queue starts all or none, so a video that it would refuse holds Start.
  const videoTitleMissing = videoDetails.filter((details) => !details.name).length;
  const videoPlaceRefused = videoDetails.filter(
    (details) => details.name && shootLocationProblem(details.shootLocation),
  ).length;
  const videoHeld = videoTitleMissing + videoPlaceRefused;
  const readyCount = libraryItems.filter((item) => item.status === "pending").length + videoRows.length - videoHeld;
  const attentionCount =
    lookupVideos.length +
    video.restored.length +
    video.sent.filter((row) => video.snapshot.states[row.id]?.error).length +
    rejected.length +
    libraryItems.filter((item) => item.status === "failed").length +
    videoHeld;
  // Files still waiting for their queue: Start waits for them, so its count stays true.
  const preparing = waitingLibrary.length + waitingVideos.filter((file) => file.size > 0).length + router.converting;
  const blocked = readyCount === 0 || videoHeld > 0 || preparing > 0;
  const otherAttention = attentionCount - videoHeld;
  // Every listed file that will upload counts, also one still waiting for its queue or for the video
  // library: "Same details for every file" then appears with the rows and does not push the list's
  // notices down once the files settle into their queues.
  const fileCount =
    libraryItems.length +
    videoRows.length +
    waitingLibrary.length +
    waitingVideos.filter((file) => file.size > 0).length +
    lookupVideos.length;
  const unsent = library.dirty || videoRows.length > 0 || lookupVideos.length > 0 || router.converting > 0;

  function close() {
    if (working) return;
    if (unsent) {
      setConfirmDiscard(true);
      return;
    }
    finish();
  }
  function finish() {
    deliverToCaller();
    // A video that still runs goes on in the Uploads list. Those that finished go to the caller now.
    const videos = video.takeUploaded();
    if (caller?.scope === "video" && videos.length > 0) caller.onUploaded(videos, { reused: [] });
    clearRejectedUploads();
    finishLibraryUpload();
    finishVideoUpload();
    closeUploadDialog();
  }
  function discard() {
    // The files that uploaded go back to the caller before the discarded ones are cleared.
    deliverToCaller();
    library.discard();
    for (const row of videoRows) queue?.startCancel(row);
    queue?.updateAssignment({
      name: "",
      description: "",
      tags: { committed: "", draft: "" },
      metadataUpdateRequested: false,
    });
    setConfirmDiscard(false);
    finish();
  }
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => onCloseRequestChange(() => () => closeRef.current()), [onCloseRequestChange]);

  function start() {
    if (starting.current || blocked || working) return;
    starting.current = true;
    if (libraryItems.some((item) => item.status === "pending")) void library.uploadAllFiles();
    if (videoRows.length > 0) queue?.startPreparedBatch();
    setStarted(true);
  }
  /** Sends one failed file again, and any file the stopped batch never reached. */
  function tryAgain(id: string) {
    if (starting.current || working || router.converting > 0) return;
    starting.current = true;
    void library.uploadAllFiles(id);
    setStarted(true);
  }
  // The dialog closes once, after the library batch is running, so its draft does not keep files
  // that are already uploading. A caller's dialog stays open until its files come back.
  const libraryWaiting = libraryItems.some((item) => item.status === "pending") && !library.uploadingBatch;
  // A file whose details failed their check before its upload began is still in this dialog, which
  // a closed dialog would lose. The dialog stays open with the error on its row; editing the file's
  // details makes it ready again.
  const libraryFailed = libraryItems.some((item) => item.status === "failed");
  const libraryStopped = finishedItems.some((item) => item.savedBeforeStop);
  const videosStopped =
    caller?.scope === "video" &&
    video.snapshot.active.length === 0 &&
    !video.snapshot.transfers.some((row) => row.queued);
  useEffect(() => {
    if (!started) return;
    const reset = () => {
      starting.current = false;
      setStarted(false);
    };
    // A caller's dialog stays open while its batch runs. Once the batch has stopped with a failure,
    // Start works again, also when a stopped batch left files it never reached.
    if (caller) {
      if ((libraryFailed || libraryStopped || videosStopped) && !working) reset();
      return;
    }
    if (libraryWaiting) return;
    // A video that still waits for its library stays here too, so closing does not drop it.
    if (libraryFailed || lookupVideos.length > 0) {
      reset();
      return;
    }
    listRefusedFiles();
    finish();
    // finish only reads module stores.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started, caller, libraryWaiting, libraryFailed, libraryStopped, videosStopped, working, lookupVideos.length]);

  const accept = !caller
    ? universalUploadAccept()
    : caller.scope === "video"
      ? VIDEO_UPLOAD_ACCEPT
      : SCOPED_UPLOAD_ACCEPT[caller.scope];
  const hint = !caller
    ? "Videos, images, PDFs and WAV audio. Each file goes to its own tab."
    : caller.scope === "video"
      ? "Videos go to Videos."
      : caller.scope === "image"
        ? "Images go to Images."
        : "PDFs go to Images.";
  return (
    <section
      className="upload-dialog-frame"
      data-dragging={dragging || undefined}
      onDragOver={(event) => {
        if (event.dataTransfer.types && !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        if (!working) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (event.dataTransfer.types && !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(false);
        if (!working) routeChosenFiles(event.dataTransfer.files);
      }}
    >
      <header className="upload-dialog-head">
        <h2 id="upload-dialog-title">Upload media</h2>
        <span className="upload-dialog-hint" id={descriptionId}>
          {hint}
        </span>
        <Button className="upload-dialog-close" variant="ghost" aria-label="Close" disabled={working} onClick={close}>
          <Icon name="close" />
        </Button>
      </header>
      <div className="upload-dialog-body">
        <div className="upload-dialog-files">
          <UploadStartingDetails
            value={{
              credit: library.batchCredit,
              license: library.batchLicense,
              collectionId: nextCollection?.id ?? null,
              optimizeToWebp: library.batchOptimizeToWebp,
            }}
            saved={savedDefaults}
            collectionText={shownCollection === "mixed" ? "Different collections" : (shownCollection?.name ?? "")}
            collectionField={
              <CollectionSelect
                label="Collection for every file"
                choice={shownCollection}
                collections={collections}
                disabled={working}
                onChange={chooseCollection}
              />
            }
            webp={libraryAllowed && libraryScope !== "document"}
            disabled={working}
            onCredit={(credit) => chooseForAll("credit", credit)}
            onLicense={(license) => chooseForAll("license", license)}
            onOptimizeToWebp={library.updateBatchOptimizeToWebp}
            onSave={saveDefaults}
          />
          {openCollection?.note ? <p className="upload-dialog-notice">{openCollection.note}</p> : null}
          <div className="upload-dialog-drop">
            <Icon name="upload" />
            <p>Drop files here or</p>
            <Button disabled={working} onClick={() => fileInput.current?.click()}>
              Choose files
            </Button>
            <input
              ref={fileInput}
              type="file"
              hidden
              multiple
              accept={accept}
              aria-describedby={descriptionId}
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? []);
                event.target.value = "";
                if (picked.length) routeChosenFiles(picked);
              }}
            />
          </div>
          {rows.length > 0 ? (
            <ul className="upload-dialog-list" aria-label="Files to upload">
              {rows.map((row) => (
                <li
                  key={row.key}
                  className={row.error ? "is-error" : undefined}
                  aria-current={row.key === selectedKey ? "true" : undefined}
                >
                  <Icon name={row.error ? "info" : row.icon} />
                  {row.selection ? (
                    <button
                      type="button"
                      className="upload-dialog-file"
                      disabled={working}
                      onClick={() => {
                        const picked = row.selection!;
                        if (picked.kind === "library") {
                          const index = library.items.findIndex((item) => item.id === picked.id);
                          if (index >= 0) library.setCurrentIndex(index);
                        }
                        setSelection(picked);
                      }}
                    >
                      <strong>{row.name}</strong>
                      <span className={row.error ? "upload-dialog-error" : "upload-dialog-hint"}>
                        {row.error ?? row.meta}
                      </span>
                    </button>
                  ) : (
                    <span className="upload-dialog-file">
                      <strong>{row.name}</strong>
                      <span className={row.error ? "upload-dialog-error" : "upload-dialog-hint"}>
                        {row.error ?? row.meta}
                      </span>
                    </span>
                  )}
                  {row.resume ? (
                    <Button
                      className="upload-dialog-resume"
                      aria-label={row.resume.label}
                      disabled={!row.resume.onResume}
                      onClick={row.resume.onResume}
                    >
                      {row.resume.text ?? "Choose file"}
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    className="upload-dialog-remove"
                    aria-label={row.removeLabel ?? `Remove ${row.name}`}
                    disabled={working || !row.onRemove}
                    onClick={row.onRemove}
                  >
                    <Icon name="close" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {fileCount > 1 ? <BatchDetails library={library} video={video} disabled={working} /> : null}
          {notice ? (
            <p className="upload-dialog-notice" role="status">
              {notice}
            </p>
          ) : null}
          {/* While the lock request is only pending, the notice waits, so it does not flash and move the details. */}
          {queue && !ownsQueue && (video.snapshot.ownershipUnavailable || video.snapshot.ownershipBlocked) ? (
            <p className="upload-dialog-notice" role="status">
              {video.snapshot.ownershipUnavailable
                ? "Video uploads are unavailable in this browser."
                : `Video uploads are open in another Boardwalk tab. Videos can be added here when that tab finishes.${
                    batchDetailsTyped(library) ? " The details for every file go to them then." : ""
                  }`}
            </p>
          ) : null}
        </div>
        <div className="upload-dialog-details">
          {shownVideo && queue ? (
            <VideoDetails key={shownVideo.id} queue={queue} row={shownVideo} collections={collections} />
          ) : selectedLibrary ? (
            <LibraryDetails
              library={library}
              collections={collections}
              categories={categories}
              canUploadCategory={canUploadCategory}
            />
          ) : (
            <p className="upload-dialog-hint upload-dialog-empty">Choose files to add their details.</p>
          )}
        </div>
      </div>
      <footer className="upload-dialog-foot">
        <span className="upload-dialog-hint" role="status">
          {library.stopping
            ? "Checking whether the file was saved."
            : started && caller
              ? "Uploading. This closes when the upload finishes."
              : library.busy
                ? "Starting the upload…"
                : preparing > 0
                  ? `Preparing ${plural(preparing, "file")}…`
                  : [
                      `${plural(readyCount, "file")} ready`,
                      // A video without a title, or with coordinates for its place, holds the whole start, so the footer says why.
                      videoTitleMissing
                        ? `${plural(videoTitleMissing, "video")} ${videoTitleMissing === 1 ? "needs" : "need"} a title`
                        : "",
                      videoPlaceRefused
                        ? `${plural(videoPlaceRefused, "video")} ${videoPlaceRefused === 1 ? "needs" : "need"} a place name`
                        : "",
                      otherAttention ? `${otherAttention} ${otherAttention === 1 ? "needs" : "need"} attention` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
        </span>
        {working ? (
          // A batch that runs while the dialog is open (a file failed its check, or a caller waits)
          // can be stopped here. Files that did not finish, and their details, stay in the dialog.
          <Button disabled={library.stopping} onClick={library.stop}>
            Stop upload
          </Button>
        ) : (
          <Button onClick={close}>Cancel</Button>
        )}
        <Button variant="primary" disabled={blocked || working || started} onClick={start}>
          <Icon name="upload" /> {`Start upload (${plural(readyCount, "file")})`}
        </Button>
      </footer>
      {confirmDiscard ? (
        <LeaveGuardDialog
          title="Discard files that are not uploaded?"
          description="The files and the details you entered are removed from this upload."
          confirmLabel="Discard files"
          onConfirm={discard}
          onCancel={() => setConfirmDiscard(false)}
        />
      ) : null}
    </section>
  );
}

/**
 * A caller's file matched an asset already in the library. The credit, license and alt text typed
 * for it are saved onto that asset through the media metadata save, and its tray row says how
 * that went, so nothing typed is dropped without a word.
 */
const TYPED_FIELDS = [
  ["credit", "credit"],
  ["license", "license"],
  ["altText", "alt text"],
  ["shootLocation", "place"],
] as const;

/**
 * Only a place typed for the file itself replaces the place of a reused photo. The place typed for
 * every file, or else the one read from the photo, goes to a reused photo that has none.
 */
function withReusedPlace(items: readonly MediaUploadQueue["items"][number][], sharedPlace: string) {
  const asset = items[0].asset!;
  const typed = items.map((item) => (item.shootLocationFromFile ? { ...item, shootLocation: "" } : item));
  const place = sharedPlace || items.find((item) => item.shootLocationFromFile)?.shootLocation;
  if (!place || asset.kind !== "image" || asset.shootLocation) return typed;
  if (typed.some((item) => item.shootLocation.trim())) return typed;
  return typed.map((item) => ({ ...item, shootLocation: place }));
}

const SOURCE_RANK = { start: 0, all: 1, file: 2 } as const;

/**
 * Saves the details typed for files that all reused one asset, once. Files with the same bytes
 * share the asset, so their details merge: a value typed for one file wins over one typed for every
 * file, and both win over an account default. Between equals, the file added later wins. The tray row
 * of a file whose typed value lost says so.
 */
async function keepTypedDetails(
  items: readonly MediaUploadQueue["items"][number][],
  owner: string,
  getIdToken: () => Promise<string>,
): Promise<{ asset: MediaAssetSummary; reuse: UploadDialogReuse[] }> {
  const asset = items[0].asset!;
  const fileName = (item: MediaUploadQueue["items"][number]) => item.file?.name ?? item.name;
  const merged: Partial<
    Record<(typeof TYPED_FIELDS)[number][0], { value: string; rank: number; from: string[]; winner: string }>
  > = {};
  const replaced = new Map<string, string[]>();
  for (const item of items) {
    for (const [field, label] of TYPED_FIELDS) {
      const value = item[field].trim();
      if (!value) continue;
      // Nobody typed an account default in this upload, so it never replaces what the asset already says.
      const source = field === "credit" ? item.creditSource : field === "license" ? item.licenseSource : "file";
      if (source === "start" && asset[field]) continue;
      const rank = SOURCE_RANK[source];
      // Nobody typed a default, so there is nothing to say when it loses.
      const given = { value, rank, from: rank ? [item.id] : [], winner: fileName(item) };
      const earlier = merged[field];
      if (earlier?.value === value) {
        earlier.from.push(...given.from);
        if (rank > earlier.rank) Object.assign(earlier, { rank, winner: given.winner });
        continue;
      }
      const [kept, lost] = earlier && earlier.rank > rank ? [earlier, given] : [given, earlier];
      // Every file that gave the lost value is told, not only the last one.
      for (const from of lost?.from ?? []) {
        const notes = replaced.get(from) ?? [];
        notes.push(`The ${label} you entered for it was replaced by the one entered for ${kept.winner}.`);
        replaced.set(from, notes);
      }
      merged[field] = kept;
    }
  }
  const typed: UpdateMediaMetadata = {};
  for (const [field] of TYPED_FIELDS) {
    const value = merged[field]?.value;
    if (value && value !== (asset[field] ?? "")) typed[field] = value;
  }
  const reuse = (savedDetails: boolean) =>
    items.map((item) => ({ assetId: asset.id, fileName: fileName(item), savedDetails }));
  if (Object.keys(typed).length === 0 && replaced.size === 0) return { asset, reuse: reuse(true) };
  const tell = (outcome: string, saved?: MediaAssetSummary) => {
    for (const item of items) {
      const used = `${fileName(item)} is already in the media library as "${asset.name}", so the existing file was used`;
      const notes = replaced.get(item.id) ?? [];
      updateUploadRow(owner, item.id, {
        message: [`${used}.${outcome}`, ...notes].join(" "),
        ...(saved ? { asset: saved } : {}),
      });
    }
  };
  if (Object.keys(typed).length === 0) {
    tell("");
    return { asset, reuse: reuse(true) };
  }
  try {
    const saved = await cmsUpdateMediaMetadata(await getIdToken(), asset, typed);
    tell(" The details you entered were saved to it.", saved.asset);
    return { asset: saved.asset, reuse: reuse(true) };
  } catch (error) {
    const reason = failureMessage(error, "");
    tell(` The details you entered could not be saved to it.${reason && ` ${reason}`} Add them to the existing file.`);
    return { asset, reuse: reuse(false) };
  }
}

/** Rows for videos that run or that stopped, with progress, the reason for a stop, and Try again. */
function sentVideoRows(video: ReturnType<typeof useVideoIntake>, onResumed: () => void): FileRow[] {
  const { queue, sent, snapshot } = video;
  return sent.map((row) => {
    const state = snapshot.states[row.id];
    const canceling = snapshot.cancelingIds.includes(row.id);
    const running = snapshot.active.includes(row.id) || Boolean(row.queued);
    const disabled = !snapshot.ownsQueue || snapshot.isClearing || canceling;
    const resume = () => {
      if (queue!.resume(row) === "started") onResumed();
    };
    return {
      key: `sent-${row.id}`,
      name: row.name,
      icon: "video",
      meta: canceling
        ? "Canceling upload."
        : state?.phase === "reconnecting"
          ? state.message!
          : state?.phase === "finishing"
            ? "Uploaded. Checking the file."
            : state?.phase === "uploading"
              ? `Uploading ${Math.min(100, Math.floor((state.bytes / row.size) * 100))}%`
              : state?.phase === "waiting"
                ? "Uploaded. Waiting for its turn."
                : running
                  ? "Waiting to upload."
                  : "Upload paused.",
      error: state?.error,
      selection: null,
      onRemove: disabled ? undefined : () => queue!.startCancel(row),
      removeLabel: `Cancel ${row.name}`,
      ...(running
        ? {}
        : {
            resume: {
              label: `Try again for ${row.name}`,
              text: "Try again",
              onResume: disabled || snapshot.active.length >= MAX_ACTIVE_TRANSFERS ? undefined : resume,
            },
          }),
    };
  });
}

/** The video queue for the dialog. With no video library, the dialog takes no videos. */
function useVideoIntake(
  userId: string,
  sourceId: string | null,
  getIdToken: () => Promise<string>,
  onNotice: (message: string) => void,
  /** A caller's dialog gets the batch back once no transfer is left. */
  onBatchDone?: (assets: readonly VideoUploadResult[]) => void,
): {
  queue: VideoTransferQueue | null;
  snapshot: VideoTransferSnapshot;
  prepared: readonly Transfer[];
  sent: readonly Transfer[];
  restored: readonly Transfer[];
  /** The finished videos that nobody has received yet. The next call gives none of them again. */
  takeUploaded: () => readonly VideoUploadResult[];
} {
  const queue = sourceId ? videoTransferQueue(userId, sourceId) : null;
  const empty = useRef<VideoTransferSnapshot>({
    transfers: [],
    states: {},
    active: [],
    cancelingIds: [],
    notice: "",
    completionEvent: 0,
    isClearing: false,
    ownsQueue: false,
    ownershipUnavailable: false,
    ownershipBlocked: false,
    assignment: { name: "", description: "", tags: { committed: "", draft: "" }, metadataUpdateRequested: false },
  });
  const snapshot = useSyncExternalStore(queue?.subscribe ?? noSubscribe, queue?.getSnapshot ?? (() => empty.current));
  const view = useRef<VideoTransferView>(null!);
  const moreWork = useRef(false);
  const uploaded = useRef<VideoUploadResult[]>([]);
  const takeUploaded = () => uploaded.current.splice(0);
  view.current = {
    getIdToken,
    presentation: "sheet",
    // Without a caller, the dialog never shows a finished video: the shell tray's receipt does.
    receiptsWhileOpen: !onBatchDone,
    onAdmissionFailed: onNotice,
    onMoreWork: (more) => {
      moreWork.current = more;
    },
    onUploaded: (asset) => {
      if (sourceId) setMediaSourceCount(sourceId, null);
      uploaded.current.push(asset);
      if (!moreWork.current) onBatchDone?.(takeUploaded());
    },
    onTransferStopped: (note) => {
      if (note) onNotice(note);
      if (!moreWork.current && uploaded.current.length > 0) onBatchDone?.(takeUploaded());
    },
  };
  useEffect(() => queue?.attach(view), [queue]);
  const prepared = snapshot.transfers.filter(
    (row) => !row.session && row.startRequested === false && !row.queued && queue?.hasFile(row.id),
  );
  // Videos that run, or that stopped. The shell tray does not show them while this dialog is open.
  const sent = queue ? snapshot.transfers.filter((row) => queue.hasFile(row.id) && !prepared.includes(row)) : [];
  // Saved transfers whose file this tab no longer has. While the dialog shows the queue, the shell
  // tray does not, so the dialog offers their recovery: choose the file again, or cancel.
  const restored = queue ? snapshot.transfers.filter((row) => !queue.hasFile(row.id)) : [];
  return { queue, snapshot, prepared, sent, restored, takeUploaded };
}

/**
 * Files chosen before their queue is ready wait in the router; their rows show in place at once,
 * so the list does not move when a queue takes them (on a slow connection, seconds later). The
 * router's change can also render a frame before the queue's own state lists the files it took,
 * so a taken file keeps its row until that state renders: the library's intake errors (addFiles
 * always replaces them), the video queue's rows, or the empty-video list.
 */
function useWaitingFiles(
  router: ReturnType<typeof uploadRouterSnapshot>,
  intakeErrors: unknown,
  transfers: unknown,
  emptyVideos: unknown,
) {
  const library = useRef<{ files: readonly File[]; since: unknown } | null>(null);
  const videos = useRef<{ files: readonly File[]; transfers: unknown; empty: unknown } | null>(null);
  const latest = useRef({ intakeErrors, transfers, emptyVideos });
  latest.current = { intakeErrors, transfers, emptyVideos };
  if (library.current && library.current.since !== intakeErrors) library.current = null;
  if (videos.current) {
    const held = videos.current;
    const kept = held.files.filter((file) =>
      file.size === 0 ? held.empty === emptyVideos : held.transfers === transfers,
    );
    videos.current = kept.length ? { ...held, files: kept } : null;
  }
  return {
    library: [...router.library, ...(library.current?.files ?? [])],
    videos: [...router.video, ...(videos.current?.files ?? [])],
    holdLibrary: (files: readonly File[]) => {
      library.current = { files: [...(library.current?.files ?? []), ...files], since: latest.current.intakeErrors };
    },
    holdVideos: (files: readonly File[]) => {
      if (!files.length) return;
      videos.current = {
        files: [...(videos.current?.files ?? []), ...files],
        transfers: latest.current.transfers,
        empty: latest.current.emptyVideos,
      };
    },
  };
}

/**
 * "Same details for every file" keeps its title, description, place and metadata request in the library
 * queue, which this dialog always has. The video queue takes them only while this tab owns it, so
 * details typed while it could not (a failed video library lookup, or another tab holding the
 * queue) are handed over when this tab's own queue opens. The dialog body runs this because the
 * panel unmounts once finished images leave the list (#1591).
 */
function useVideoDetailsHandoff(
  queue: VideoTransferQueue | null,
  ownsQueue: boolean,
  libraryRef: { readonly current: MediaUploadQueue },
) {
  useEffect(() => {
    if (!queue || !ownsQueue) return;
    const typed = libraryRef.current;
    const current = queue.currentAssignment();
    if (
      current.name === typed.batchTitle &&
      current.description === typed.batchDescription &&
      (current.shootLocation ?? "") === typed.batchShootLocation &&
      current.metadataUpdateRequested === typed.batchMetadataRequested
    )
      return;
    queue.updateAssignment({
      ...current,
      name: typed.batchTitle,
      description: typed.batchDescription,
      shootLocation: typed.batchShootLocation,
      metadataUpdateRequested: typed.batchMetadataRequested,
    });
  }, [ownsQueue, queue, libraryRef]);
}

function batchDetailsTyped(library: MediaUploadQueue) {
  return (
    library.batchTitle !== "" ||
    library.batchDescription !== "" ||
    library.batchShootLocation !== "" ||
    library.batchMetadataRequested
  );
}

/** "Same details for every file": fills what each file leaves blank. */
function BatchDetails({
  library,
  video,
  disabled,
}: {
  library: MediaUploadQueue;
  video: ReturnType<typeof useVideoIntake>;
  disabled: boolean;
}) {
  const id = useId();
  const queue = video.queue;
  const assignment = video.snapshot.assignment;
  return (
    <details className="upload-dialog-batch">
      <summary>Same details for every file</summary>
      <fieldset disabled={disabled} className="upload-dialog-grid">
        <legend className="sr-only">Same details for every file</legend>
        <label className="is-wide">
          Title
          <TextInput
            maxLength={180}
            value={library.batchTitle}
            onChange={(event) => {
              library.setBatchTitle(event.target.value);
              queue?.updateAssignment({ ...queue.currentAssignment(), name: event.target.value });
            }}
          />
        </label>
        <label className="is-wide">
          Description
          <Textarea
            maxLength={2_000}
            rows={2}
            value={library.batchDescription}
            onChange={(event) => {
              library.setBatchDescription(event.target.value);
              queue?.updateAssignment({ ...queue.currentAssignment(), description: event.target.value });
            }}
          />
        </label>
        <div className="video-inspector-field is-wide">
          <label htmlFor={`${id}-shot`}>Where the photos and videos were shot</label>
          <ShootLocationField
            id={`${id}-shot`}
            value={library.batchShootLocation}
            disabled={disabled}
            onChange={(shootLocation) => {
              library.setBatchShootLocation(shootLocation);
              queue?.updateAssignment({ ...queue.currentAssignment(), shootLocation });
            }}
          />
        </div>
        {queue ? (
          <div className="is-wide">
            <MediaUploadTagInput
              surface="video"
              label="Tags for videos"
              value={assignment.tags}
              // Video tags live only in the video queue, which takes them only while this tab owns it.
              disabled={disabled || !video.snapshot.ownsQueue}
              onUpdate={(patch) => {
                const current = queue.currentAssignment();
                queue.updateAssignment({ ...current, tags: { ...current.tags, ...patch } });
              }}
            />
          </div>
        ) : null}
        <label className="upload-dialog-check is-wide">
          <input
            type="checkbox"
            checked={library.batchMetadataRequested}
            onChange={(event) => {
              library.setBatchMetadataRequestedForAll(event.target.checked);
              queue?.updateAssignment({ ...queue.currentAssignment(), metadataUpdateRequested: event.target.checked });
            }}
          />
          Request a metadata update for every file
        </label>
      </fieldset>
    </details>
  );
}

type CollectionChoices = ReturnType<typeof useUploadCollections> & { open?: UploadCollection };

/** One collection choice, for the whole upload or for one file. */
function CollectionSelect({
  label,
  choice,
  collections,
  disabled,
  onChange,
}: {
  label: string;
  /** "mixed" when the listed files do not all go to the same collection. */
  choice: UploadCollection | "mixed" | undefined;
  collections: CollectionChoices;
  disabled?: boolean;
  onChange: (collection: UploadCollection | undefined) => void;
}) {
  const id = useId();
  const chosen = choice === "mixed" ? undefined : choice;
  const options = collections.collections;
  const unlisted = [collections.open, chosen].filter(
    (collection, index, all): collection is UploadCollection =>
      collection !== undefined &&
      all.findIndex((other) => other?.id === collection.id) === index &&
      !options.some((listed) => listed.id === collection.id),
  );
  return (
    <div className="upload-dialog-collection">
      <label htmlFor={id}>{label}</label>
      <div>
        <Select
          id={id}
          disabled={disabled}
          value={choice === "mixed" ? "mixed" : (choice?.id ?? "")}
          onChange={(event) => {
            const picked = [...unlisted, ...options].find((collection) => collection.id === event.target.value);
            onChange(picked ? { id: picked.id, name: picked.name } : undefined);
          }}
        >
          {choice === "mixed" ? (
            <option value="mixed" disabled>
              Different for each file
            </option>
          ) : null}
          <option value="">None</option>
          {unlisted.map((collection) => (
            <option key={collection.id} value={collection.id}>
              {collection.name}
            </option>
          ))}
          {MEDIA_COLLECTION_LIST_SCOPES.map((scope) => {
            const inScope = options.filter((collection) => collectionListScope(collection) === scope);
            return inScope.length ? (
              <optgroup key={scope} label={COLLECTION_GROUP_LABELS[scope]}>
                {inScope.map((collection) => (
                  <option key={collection.id} value={collection.id}>
                    {[collection.name, collectionPlaceLabel(collection, options)].filter(Boolean).join(" · ")}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </Select>
        {collections.error || collections.hasMore ? (
          <Button
            aria-label={collections.error ? "Retry loading collections" : "Load more collections"}
            disabled={collections.loading}
            onClick={collections.loadMore}
          >
            {collections.error ? "Retry" : "More"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function VideoDetails({
  queue,
  row,
  collections,
}: {
  queue: VideoTransferQueue;
  row: Transfer;
  collections: CollectionChoices;
}) {
  const snapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  const draft = draftFor(row);
  const assignment = snapshot.assignment;
  const inLibrary = queue.sourceId === VIDEO_LIBRARY_ID;
  const disabled = !snapshot.ownsQueue || snapshot.isClearing;
  const id = useId();
  return (
    <>
      <h3>{row.name}</h3>
      <fieldset className="upload-dialog-grid" disabled={disabled}>
        <legend className="sr-only">Details for {row.name}</legend>
        <label className="is-wide">
          Title
          <TextInput
            required
            maxLength={500}
            placeholder={assignment.name || undefined}
            value={draft.name}
            onChange={(event) =>
              queue.updateDraft(row.id, {
                name: event.target.value,
                nameOverridden: Boolean(event.target.value.trim()),
              })
            }
          />
        </label>
        <label className="is-wide">
          Description
          <Textarea
            maxLength={2_000}
            rows={2}
            placeholder={assignment.description || "What is in this video?"}
            value={draft.description}
            onChange={(event) =>
              queue.updateDraft(row.id, {
                description: event.target.value,
                descriptionOverridden: Boolean(event.target.value.trim()),
              })
            }
          />
        </label>
        <VideoRightsFields
          values={draft}
          disabled={disabled}
          onChange={(values) =>
            queue.updateDraft(row.id, (current) => ({
              ...values,
              creditOverridden: current.creditOverridden || values.credit !== current.credit,
              licenseOverridden: current.licenseOverridden || values.license !== current.license,
            }))
          }
        />
        <div className="video-inspector-field is-wide">
          <label htmlFor={`${id}-shot`}>{mediaLabels.shootLocation}</label>
          <ShootLocationField
            id={`${id}-shot`}
            value={draft.shootLocation ?? ""}
            placeholder={assignment.shootLocation}
            disabled={disabled}
            onChange={(shootLocation) =>
              queue.updateDraft(row.id, { shootLocation, shootLocationOverridden: Boolean(shootLocation.trim()) })
            }
          />
        </div>
        {inLibrary ? (
          <CollectionSelect
            label="Collection"
            choice={draft.collection}
            collections={collections}
            onChange={(collection) => queue.updateDraft(row.id, { collection })}
          />
        ) : null}
        <div className="is-wide">
          <MediaUploadTagInput
            surface="video"
            value={draft.tags}
            disabled={disabled}
            onUpdate={(patch) =>
              queue.updateDraft(row.id, (current) => {
                const tags = { ...current.tags, ...patch };
                return { tags, tagsOverridden: Boolean(uploadMediaTagsText(tags).trim()) };
              })
            }
          />
        </div>
        <label className="upload-dialog-check is-wide">
          <input
            type="checkbox"
            checked={draft.metadataUpdateRequested}
            onChange={(event) =>
              queue.updateDraft(row.id, {
                metadataUpdateRequested: event.target.checked,
                metadataRequestOverridden: true,
              })
            }
          />
          Request a metadata update
        </label>
      </fieldset>
      {snapshot.states[row.id]?.error ? (
        <InlineMessage tone="error" title="Upload needs attention">
          {snapshot.states[row.id]!.error}
        </InlineMessage>
      ) : null}
    </>
  );
}

/** Says when the place came from the photo file, so staff know to check it. */
function placeLabel(fromFile: boolean): string {
  return fromFile ? `${mediaLabels.shootLocation} (read from the photo)` : mediaLabels.shootLocation;
}

function LibraryDetails({
  library,
  collections,
  categories,
  canUploadCategory,
}: {
  library: MediaUploadQueue;
  collections: CollectionChoices;
  categories: readonly MediaCategoryDefinition[];
  canUploadCategory: (category: string) => boolean;
}) {
  const current = library.current!;
  const file = current.file!;
  const disabled = !library.canEditCurrent;
  const place = library.ownPlace(current);
  const id = useId();
  // An edit to a file that failed its check makes it ready to start again.
  const update: typeof library.updateCurrent = (patch) =>
    library.updateCurrent((item) => ({
      ...(typeof patch === "function" ? patch(item) : patch),
      ...(item.status === "failed" ? { status: "pending" as const } : {}),
    }));
  const choices = categories.filter(
    (candidate) => candidate.active && candidate.canUpload && canUploadCategory(candidate.id),
  );
  const active = categories.filter((candidate) => candidate.active);
  return (
    <>
      <div className="upload-dialog-details-head">
        {/* An image's preview box holds its place until the preview is ready, so the details do not move. */}
        {library.previewUrl ? (
          <img src={library.previewUrl} alt="" />
        ) : file.type.startsWith("image/") ? (
          <span aria-hidden="true" className="upload-dialog-preview-slot" />
        ) : null}
        <h3>{file.name}</h3>
      </div>
      <fieldset className="upload-dialog-grid" disabled={disabled}>
        <legend className="sr-only">Details for {file.name}</legend>
        <label className="is-wide">
          Title
          <TextInput
            value={current.name}
            maxLength={180}
            placeholder={library.batchTitle || "Uses the file name when empty"}
            onChange={(event) => update({ name: event.target.value, error: null })}
          />
        </label>
        <label className="is-wide">
          Description
          <Textarea
            value={current.description}
            placeholder={library.batchDescription || undefined}
            maxLength={2_000}
            rows={2}
            onChange={(event) => update({ description: event.target.value, error: null })}
          />
        </label>
        <label>
          Credit
          <TextInput
            value={current.credit}
            maxLength={300}
            onChange={(event) => update({ credit: event.target.value, creditSource: "file", error: null })}
          />
        </label>
        <label>
          License
          <TextInput
            value={current.license}
            maxLength={120}
            placeholder="Not entered"
            onChange={(event) => update({ license: event.target.value, licenseSource: "file", error: null })}
          />
        </label>
        <label>
          Category
          <Select
            value={current.category}
            required
            onChange={(event) => {
              const next = event.target.value;
              const assigned = current.assignedCategories;
              update({
                category: next,
                assignedCategories: assigned.includes(next)
                  ? [next, ...assigned.filter((id) => id !== next)]
                  : [next, ...assigned].slice(0, 8),
                error: null,
              });
            }}
          >
            {choices.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label}
              </option>
            ))}
          </Select>
        </label>
        <CollectionSelect
          label="Collection"
          choice={current.collection}
          collections={collections}
          onChange={(collection) => update({ collection })}
        />
        {active.length > 1 ? (
          <fieldset className="upload-dialog-categories">
            <legend>Also file under</legend>
            {active
              .filter((candidate) => candidate.id !== current.category)
              .map((candidate) => (
                <label key={candidate.id} className="upload-dialog-check">
                  <input
                    type="checkbox"
                    checked={current.assignedCategories.includes(candidate.id)}
                    onChange={() => {
                      const assigned = current.assignedCategories;
                      if (assigned.includes(candidate.id)) {
                        update({ assignedCategories: assigned.filter((id) => id !== candidate.id), error: null });
                      } else if (assigned.length >= 8) {
                        update({ error: "Choose no more than eight categories." });
                      } else {
                        update({ assignedCategories: [...assigned, candidate.id], error: null });
                      }
                    }}
                  />
                  {candidate.label}
                </label>
              ))}
          </fieldset>
        ) : null}
        <div className="is-wide">
          {library.currentIsAudio || library.currentIsDocument ? (
            <label>
              Tags
              <TextInput
                value={uploadMediaTagsText(current.tags)}
                placeholder="studio, control room"
                onChange={(event) => update({ tags: { committed: "", draft: event.target.value }, error: null })}
              />
            </label>
          ) : (
            <MediaUploadTagInput
              key={current.id}
              surface="images"
              value={current.tags}
              disabled={disabled}
              onUpdate={(patch) => update((item) => ({ tags: { ...item.tags, ...patch }, error: null }))}
            />
          )}
        </div>
        {library.currentIsAudio || library.currentIsDocument ? null : (
          <>
            <label className="is-wide">
              Alt text
              <TextInput
                value={current.altText}
                maxLength={500}
                onChange={(event) => update({ altText: event.target.value, error: null })}
              />
            </label>
            <div className="video-inspector-field is-wide">
              <label htmlFor={`${id}-shot`}>{placeLabel(Boolean(current.shootLocationFromFile && place))}</label>
              <ShootLocationField
                id={`${id}-shot`}
                value={place}
                placeholder={library.batchShootLocation}
                disabled={disabled}
                onChange={(shootLocation) => update({ shootLocation, shootLocationFromFile: false, error: null })}
              />
            </div>
            <label className="upload-dialog-check is-wide">
              <input
                type="checkbox"
                checked={current.optimizeToWebp}
                onChange={(event) => update({ optimizeToWebp: event.target.checked })}
              />
              Optimize JPEG and PNG files and convert them to WebP
            </label>
          </>
        )}
        <label className="upload-dialog-check is-wide">
          <input
            type="checkbox"
            checked={current.metadataUpdateRequested}
            onChange={(event) =>
              update({ metadataUpdateRequested: event.target.checked, metadataRequestOverridden: true })
            }
          />
          Request a metadata update
        </label>
      </fieldset>
      {current.error ? (
        <InlineMessage tone="error" title="Not uploaded">
          {current.error}
        </InlineMessage>
      ) : null}
    </>
  );
}

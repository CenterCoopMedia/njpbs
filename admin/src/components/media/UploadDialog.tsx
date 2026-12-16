// One upload dialog for images, PDFs, WAV audio and videos (#1490, piece 11; design lines 50-55).
// Every Upload button, drop and Cmd/Ctrl+U opens it. Files are listed on the left and each goes to
// its own tab: videos to Videos, the rest to Images or Audio. The selected file's details sit on
// the right. After Start the dialog closes once, and progress lives only in the shell Uploads tray.
//
// The dialog hosts the two upload engines that already exist: the library queue
// (useMediaUploadQueue) and the video transfer queue (video-transfer-store). Both keep running
// after the dialog closes, which is how an upload survives a move to another Boardwalk screen.
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useAuth } from "../../context/AuthContext";
import { useShell } from "../../routes/ShellContext";
import { LeaveGuardDialog } from "../../routes/LeaveGuardDialog";
import { canUploadMedia } from "../../lib/access";
import { hasCapability } from "../../../../packages/content-core/src/rbac";
import type { MediaCategoryDefinition, UploadMediaMetadata } from "../../lib/functions";
import { invalidateMediaLists, setMediaSourceCount } from "../../lib/media-session-cache";
import { formatVideoBytes } from "../../lib/media-format";
import { uploadMediaTagsText } from "../../lib/media-tags";
import {
  AUDIO_UPLOAD_MIME_TYPE,
  authorizedMediaUploadCategory,
  EMPTY_FILE_MESSAGE,
  uploadMediaReusingDuplicates,
} from "../../lib/media-upload";
import { listMediaSources, uploadableSharedVideoSource } from "../../lib/source-media";
import { universalUploadAccept, UNSUPPORTED_UPLOAD_MESSAGE, VIDEO_UPLOAD_ACCEPT } from "../../lib/upload-destination";
import type { VideoUploadResult } from "../../lib/source-media-upload";
import {
  clearRejectedUploads,
  finishLibraryUpload,
  finishVideoUpload,
  registerLibraryUpload,
  registerVideoUpload,
  routeChosenFiles,
  subscribeUploadRouter,
  uploadRouterSnapshot,
} from "../../lib/upload-router";
import { routedLibraryDraftStore } from "../../lib/upload-batch-store";
import { closeUploadDialog, type UploadDialogRequest } from "../../lib/upload-dialog-store";
import { useMediaCategories } from "../../lib/use-media-categories";
import { useVideoUploadCollections } from "../../lib/use-video-upload-collections";
import {
  draftFor,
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
import { SCOPED_UPLOAD_ACCEPT, useMediaUploadQueue, type MediaUploadQueue } from "./useMediaUploadQueue";
import { VideoRightsFields } from "./VideoRightsFields";
import "./UploadDialog.css";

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
}

const VIDEO_LIBRARY_ID = "video-library";
const noSubscribe = () => () => {};

function libraryFileKind(file: File): { label: string; icon: IconName; destination: string } {
  if (file.type === AUDIO_UPLOAD_MIME_TYPE) return { label: "WAV audio", icon: "microphone", destination: "Audio" };
  if (file.type === "application/pdf") return { label: "PDF", icon: "file", destination: "Images" };
  return { label: "Image", icon: "image", destination: "Images" };
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** The dialog the shell opens. It finds the video library and the upload categories first. */
export default function UploadDialog({ request }: { request: UploadDialogRequest }) {
  const { user, principal } = useShell();
  const { getIdToken } = useAuth();
  const { state: categoryRegistry } = useMediaCategories();
  const caller = request.caller;
  const takesVideo = !caller || caller.scope === "video";
  const [videoSource, setVideoSource] = useState<{ id: string } | "loading" | "unavailable">(
    !takesVideo ? "unavailable" : request.videoSourceId ? { id: request.videoSourceId } : "loading",
  );
  useEffect(() => {
    if (videoSource !== "loading") return;
    let alive = true;
    void (async () => {
      try {
        const result = await listMediaSources(await getIdToken());
        const source = uploadableSharedVideoSource(result.sources);
        if (alive) setVideoSource(source ? { id: source.id } : "unavailable");
      } catch {
        if (alive) setVideoSource("unavailable");
      }
    })();
    return () => {
      alive = false;
    };
  }, [getIdToken, videoSource]);
  const [requestClose, setRequestClose] = useState<() => void>(() => () => closeUploadDialog());
  let body: ReactNode;
  if (categoryRegistry.status === "loading" || videoSource === "loading") {
    body = (
      <div className="upload-dialog-loading">
        <LoadingIndicator label="Opening uploads" />
      </div>
    );
  } else if (categoryRegistry.status === "error") {
    body = (
      <div className="upload-dialog-loading">
        <InlineMessage tone="error" title="Uploads could not open">
          The media categories could not be loaded. Close this dialog and try again.
        </InlineMessage>
      </div>
    );
  } else {
    body = (
      <UploadDialogBody
        caller={caller}
        categories={categoryRegistry.categories}
        canOpenRecycleBin={hasCapability(principal, "media.manage")}
        canUploadCategory={(category) => canUploadMedia(principal, category)}
        defaultCategory={authorizedMediaUploadCategory(principal, categoryRegistry.categories) ?? ""}
        getIdToken={getIdToken}
        onCloseRequestChange={setRequestClose}
        userId={user.uid}
        videoSourceId={typeof videoSource === "object" ? videoSource.id : null}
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
      if (trigger?.isConnected) trigger.focus();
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
  categories,
  canOpenRecycleBin,
  canUploadCategory,
  defaultCategory,
  getIdToken,
  onCloseRequestChange,
  userId,
  videoSourceId,
}: {
  caller: UploadDialogRequest["caller"];
  categories: readonly MediaCategoryDefinition[];
  canOpenRecycleBin: boolean;
  canUploadCategory: (category: string) => boolean;
  defaultCategory: string;
  getIdToken: () => Promise<string>;
  onCloseRequestChange: (close: () => void) => void;
  userId: string;
  videoSourceId: string | null;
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
  const uploadMedia = useCallback(
    async (file: File, metadata: UploadMediaMetadata, signal: AbortSignal) =>
      uploadMediaReusingDuplicates(await getIdToken(), file, metadata, signal),
    [getIdToken],
  );
  const library = useMediaUploadQueue({
    categories,
    canUploadCategory,
    defaultCategory,
    draftStore: caller ? undefined : routedLibraryDraftStore,
    onBatchComplete: (receipt) => {
      invalidateMediaLists();
      if (!caller || caller.scope === "video") return;
      caller.onUploaded(receipt.succeeded);
      closeUploadDialog();
    },
    onDirtyChange: () => {},
    onUploaded: () => invalidateMediaLists(),
    uploadMedia,
    uploadScope: libraryScope ?? "library",
  });
  const video = useVideoIntake(
    userId,
    videoSourceId,
    getIdToken,
    setNotice,
    caller?.scope === "video"
      ? (assets) => {
          caller.onUploaded(assets);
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
  useEffect(() => {
    if (!queue || !ownsQueue) return;
    let initialBatch = uploadRouterSnapshot().video.length > 0;
    return registerVideoUpload((picked) => {
      const empty = picked.filter((file) => file.size === 0);
      if (empty.length) setEmptyVideos((names) => [...names, ...empty.map((file) => file.name)]);
      const files = picked.filter((file) => file.size > 0);
      const before = queue.getSnapshot().transfers;
      try {
        if (files.length) queue.addRoutedFiles(files, initialBatch);
      } finally {
        initialBatch = false;
      }
      // A refused batch (the list is full) adds no rows, so nothing is held for it.
      waiting.holdVideos([...empty, ...(queue.getSnapshot().transfers !== before ? files : [])]);
    });
  }, [ownsQueue, queue]);
  // With no video library, videos are refused in plain words instead of waiting.
  useEffect(() => {
    if (videoSourceId || router.video.length === 0) return;
    setEmptyVideos((names) => [...names, ...router.video.map((file) => file.name)]);
    finishVideoUpload();
  }, [router.video, videoSourceId]);

  const libraryItems = library.items.filter((item) => item.file && item.status !== "succeeded");
  const videoRows = video.prepared;
  const waitingVideos = videoSourceId ? waiting.videos : [];
  const waitingLibrary = libraryAllowed ? waiting.library : [];
  const rejected: FileRow[] = [
    ...router.rejected.map((name, index) => ({
      key: `rejected-${index}-${name}`,
      name,
      icon: "info" as const,
      meta: "",
      error: UNSUPPORTED_UPLOAD_MESSAGE,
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
  const rows: FileRow[] = [
    ...videoRows.map((row) => ({
      key: `video-${row.id}`,
      name: row.name,
      icon: "video" as const,
      meta: `Video · ${formatVideoBytes(row.size)} · goes to Videos`,
      error: video.snapshot.states[row.id]?.error,
      selection: { kind: "video" as const, id: row.id },
      onRemove: () => queue?.startCancel(row),
    })),
    ...waitingVideos
      .filter((file) => file.size > 0)
      .map((file, index) => ({
        key: `waiting-video-${index}-${file.name}`,
        name: file.name,
        icon: "video" as const,
        meta: `Video · ${formatVideoBytes(file.size)} · goes to Videos`,
        selection: null,
      })),
    ...libraryItems.map((item) => {
      const kind = libraryFileKind(item.file!);
      return {
        key: `library-${item.id}`,
        name: item.file!.name,
        icon: kind.icon,
        meta: `${kind.label} · ${formatVideoBytes(item.file!.size)} · goes to ${kind.destination}`,
        error: item.status === "failed" ? (item.error ?? undefined) : undefined,
        selection: { kind: "library" as const, id: item.id },
        onRemove: () => library.removeItem(item.id),
      };
    }),
    ...waitingLibrary.map((file, index) => {
      const kind = libraryFileKind(file);
      return {
        key: `waiting-library-${index}-${file.name}`,
        name: file.name,
        icon: kind.icon,
        meta: `${kind.label} · ${formatVideoBytes(file.size)} · goes to ${kind.destination}`,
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
  const videoTitleMissing = videoRows.filter((row) => !metadataFor(queue!.withAssignment(row)).name);
  const readyCount =
    libraryItems.filter((item) => item.status === "pending").length + videoRows.length - videoTitleMissing.length;
  const attentionCount =
    rejected.length + libraryItems.filter((item) => item.status === "failed").length + videoTitleMissing.length;
  // Files still waiting for their queue: Start waits for them, so its count stays true.
  const preparing = waitingLibrary.length + waitingVideos.filter((file) => file.size > 0).length;
  const blocked = readyCount === 0 || videoTitleMissing.length > 0 || preparing > 0;
  const otherAttention = attentionCount - videoTitleMissing.length;
  const fileCount = libraryItems.length + videoRows.length;
  const unsent = library.dirty || videoRows.length > 0;
  const working = library.busy;

  function close() {
    if (working) return;
    if (unsent) {
      setConfirmDiscard(true);
      return;
    }
    finish();
  }
  function finish() {
    clearRejectedUploads();
    finishLibraryUpload();
    finishVideoUpload();
    closeUploadDialog();
  }
  function discard() {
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
  // The dialog closes once, after the library batch is running, so its draft does not keep files
  // that are already uploading. A caller's dialog stays open until its files come back.
  const libraryWaiting = libraryItems.some((item) => item.status === "pending") && !library.uploadingBatch;
  useEffect(() => {
    if (!started || caller || libraryWaiting) return;
    finish();
    // finish only reads module stores.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started, caller, libraryWaiting]);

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
                  <Button
                    variant="ghost"
                    className="upload-dialog-remove"
                    aria-label={`Remove ${row.name}`}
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
          {queue && !ownsQueue ? (
            <p className="upload-dialog-notice" role="status">
              {video.snapshot.ownershipUnavailable
                ? "Video uploads are unavailable in this browser."
                : "Video uploads are open in another Boardwalk tab. Videos can be added here when that tab finishes."}
            </p>
          ) : null}
        </div>
        <div className="upload-dialog-details">
          {shownVideo && queue ? (
            <VideoDetails key={shownVideo.id} queue={queue} row={shownVideo} userId={userId} getIdToken={getIdToken} />
          ) : selectedLibrary ? (
            <LibraryDetails
              library={library}
              categories={categories}
              canUploadCategory={canUploadCategory}
              canOpenRecycleBin={canOpenRecycleBin}
            />
          ) : (
            <p className="upload-dialog-hint upload-dialog-empty">Choose files to add their details.</p>
          )}
        </div>
      </div>
      <footer className="upload-dialog-foot">
        <span className="upload-dialog-hint" role="status">
          {started && caller
            ? "Uploading. This closes when the upload finishes."
            : library.busy
              ? "Starting the upload…"
              : preparing > 0
                ? `Preparing ${plural(preparing, "file")}…`
                : [
                    `${plural(readyCount, "file")} ready`,
                    // A video without a title holds the whole start, so the footer says why.
                    videoTitleMissing.length
                      ? `${plural(videoTitleMissing.length, "video")} ${videoTitleMissing.length === 1 ? "needs" : "need"} a title`
                      : "",
                    otherAttention ? `${otherAttention} needs attention` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
        </span>
        <Button disabled={working} onClick={close}>
          Cancel
        </Button>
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

/** The video queue for the dialog. With no video library, the dialog takes no videos. */
function useVideoIntake(
  userId: string,
  sourceId: string | null,
  getIdToken: () => Promise<string>,
  onNotice: (message: string) => void,
  /** A caller's dialog gets the batch back once no transfer is left. */
  onBatchDone?: (assets: readonly VideoUploadResult[]) => void,
): { queue: VideoTransferQueue | null; snapshot: VideoTransferSnapshot; prepared: readonly Transfer[] } {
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
    assignment: { name: "", description: "", tags: { committed: "", draft: "" }, metadataUpdateRequested: false },
  });
  const snapshot = useSyncExternalStore(queue?.subscribe ?? noSubscribe, queue?.getSnapshot ?? (() => empty.current));
  const view = useRef<VideoTransferView>(null!);
  const moreWork = useRef(false);
  const uploaded = useRef<VideoUploadResult[]>([]);
  view.current = {
    getIdToken,
    presentation: "sheet",
    onAdmissionFailed: onNotice,
    onMoreWork: (more) => {
      moreWork.current = more;
    },
    onUploaded: (asset) => {
      if (sourceId) setMediaSourceCount(sourceId, null);
      uploaded.current.push(asset);
      if (moreWork.current || !onBatchDone) return;
      onBatchDone(uploaded.current);
      uploaded.current = [];
    },
    onTransferStopped: (note) => {
      if (note) onNotice(note);
      if (moreWork.current || !onBatchDone || uploaded.current.length === 0) return;
      onBatchDone(uploaded.current);
      uploaded.current = [];
    },
  };
  useEffect(() => queue?.attach(view), [queue]);
  const prepared = snapshot.transfers.filter(
    (row) => !row.session && row.startRequested === false && !row.queued && queue?.hasFile(row.id),
  );
  return { queue, snapshot, prepared };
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
        <label className="is-wide">
          License for images, PDFs and audio
          <TextInput
            maxLength={120}
            value={library.batchLicense}
            onChange={(event) => library.updateBatchLicense(event.target.value)}
          />
        </label>
        {queue ? (
          <div className="is-wide">
            <MediaUploadTagInput
              surface="video"
              label="Tags for videos"
              value={assignment.tags}
              disabled={disabled}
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

function VideoDetails({
  queue,
  row,
  userId,
  getIdToken,
}: {
  queue: VideoTransferQueue;
  row: Transfer;
  userId: string;
  getIdToken: () => Promise<string>;
}) {
  const snapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  const draft = draftFor(row);
  const assignment = snapshot.assignment;
  const inLibrary = queue.sourceId === VIDEO_LIBRARY_ID;
  const collections = useVideoUploadCollections(inLibrary && snapshot.ownsQueue, userId, getIdToken);
  const disabled = !snapshot.ownsQueue || snapshot.isClearing;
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
          onChange={(values) => queue.updateDraft(row.id, values)}
        />
        {inLibrary ? (
          <label>
            Collection
            <Select
              value={draft.collection?.id ?? ""}
              onChange={(event) => {
                const picked = collections.collections.find((collection) => collection.id === event.target.value);
                queue.updateDraft(row.id, { collection: picked ? { id: picked.id, name: picked.name } : undefined });
              }}
            >
              <option value="">{collections.loading ? "Loading collections" : "None"}</option>
              {draft.collection &&
              !collections.collections.some((collection) => collection.id === draft.collection?.id) ? (
                <option value={draft.collection.id}>{draft.collection.name}</option>
              ) : null}
              {(["private", "all_staff"] as const).map((scope) => {
                const options = collections.collections.filter((collection) => collection.scope === scope);
                return options.length ? (
                  <optgroup key={scope} label={scope === "private" ? "Private collections" : "Shared with all staff"}>
                    {options.map((collection) => (
                      <option key={collection.id} value={collection.id}>
                        {collection.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null;
              })}
            </Select>
            {collections.error ? (
              <Button disabled={collections.loading} onClick={collections.loadMore}>
                Retry loading collections
              </Button>
            ) : collections.hasMore ? (
              <Button disabled={collections.loading} onClick={collections.loadMore}>
                Load more collections
              </Button>
            ) : null}
          </label>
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

function LibraryDetails({
  library,
  categories,
  canUploadCategory,
  canOpenRecycleBin,
}: {
  library: MediaUploadQueue;
  categories: readonly MediaCategoryDefinition[];
  canUploadCategory: (category: string) => boolean;
  canOpenRecycleBin: boolean;
}) {
  const current = library.current!;
  const file = current.file!;
  const disabled = !library.canEditCurrent;
  const update = library.updateCurrent;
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
            onChange={(event) => update({ credit: event.target.value, error: null })}
          />
        </label>
        <label>
          License
          <TextInput
            value={current.license}
            maxLength={120}
            placeholder="Not entered"
            onChange={(event) => update({ license: event.target.value, licenseOverridden: true, error: null })}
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
          {current.duplicateAssetId ? (
            <p>
              {canOpenRecycleBin
                ? "The matching image may be in the recycle bin. Restore it from the Media library's recycle bin."
                : "The matching image may be in the recycle bin. Ask a media manager to restore it."}
            </p>
          ) : null}
        </InlineMessage>
      ) : null}
    </>
  );
}

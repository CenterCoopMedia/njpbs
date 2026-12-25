import type { MediaAssetSummary } from "./functions";
import type { BinnedDuplicate } from "./media-upload";
import { dropUploadFile, onKeptUploadsChange, releaseKeptUploads, uploadFileKept } from "./upload-file-store";

// Library uploads keep running after the upload form that started them closes, so staff can
// move to another workspace during a batch (#282). Each form instance is one owner. While a
// form is mounted it publishes its queue here and shows it in its own tray; the shell tray
// shows the rows of owners whose form has closed.
//
// Files routed to Media's upload form live here too, with the form's draft, so leaving Media
// loses nothing and needs no route guard. This store is in memory. A file whose upload started is
// also kept in the browser (upload-file-store), so a reload brings it back. Sign-out ends both:
// hasUnsavedUploadWork drives that warning, and uploadWorkLostByReload drives the reload warning.

export type UploadBatchRowStatus = "pending" | "uploading" | "succeeded" | "failed" | "cancelled";

export interface UploadCollection {
  id: string;
  name: string;
}

/** Where an uploaded file stands with the collection chosen for it. */
export type UploadPlacement =
  | { collection: UploadCollection; state: "adding" | "added" }
  | { collection: UploadCollection; state: "failed"; error: string; retry: () => void };

export function uploadPlacementMessage(placement: UploadPlacement): string {
  const { name } = placement.collection;
  if (placement.state === "failed") return `Uploaded, but not added to ${name}. ${placement.error}`;
  return placement.state === "adding" ? `Adding to ${name}.` : `Added to ${name}.`;
}

/** How a tray row shows its placement: still working while the add runs, and a retry when it failed. */
export function placementRowState(placement: UploadPlacement | undefined) {
  if (placement?.state === "adding") return { status: "uploading" as const, onClear: undefined };
  if (placement?.state === "failed") return { status: "unplaced" as const, onRetry: placement.retry };
  return {};
}

/** Staff stopped an upload that the server had already saved. */
export interface SavedBeforeStop {
  /** Moves the file to the recycle bin. Unset when the account may not delete it, and once it moved. */
  recycle?: () => Promise<void>;
  recycling?: boolean;
}

export interface UploadBatchRow {
  owner: string;
  id: string;
  name: string;
  status: UploadBatchRowStatus;
  message?: string;
  asset: MediaAssetSummary | null;
  /** What the file is. Audio goes to the Audio tab, the rest to Images; that grid shows it while it sends. */
  kind?: "image" | "document" | "audio";
  /** A closed form kept the file and its details: the Media tab whose form takes a retry. */
  retryIn?: "images" | "audio";
  /** The kept file can be sent again as it is, without its details. */
  sendAgain?: boolean;
  /** Staff asked to send the kept file again, and it waits for its turn. */
  queued?: boolean;
  /** Set once the file uploaded, when staff chose a collection for it. */
  placement?: UploadPlacement;
  savedBeforeStop?: SavedBeforeStop;
  /** The upload was refused because its copy may be in the recycle bin. */
  binned?: BinnedDuplicate;
}

export interface UploadBatchQueueRow {
  id: string;
  name: string;
  status: Exclude<UploadBatchRowStatus, "cancelled">;
  message?: string;
  asset: MediaAssetSummary | null;
  kind?: "image" | "document" | "audio";
  savedBeforeStop?: SavedBeforeStop;
}

interface OwnerState {
  mounted: boolean;
  batchRunning: boolean;
  controller: AbortController | null;
  /** Finished rows that stay in the shell tray when the form closes with nothing in flight. */
  keepFinished?: "all" | "notes";
}

interface RoutedLibrary {
  files: readonly File[];
  /** A form applied the files. Before that, the files themselves are the unsaved work. */
  taken: boolean;
  draft: unknown;
}

const owners = new Map<string, OwnerState>();
const listeners = new Set<() => void>();
const dirtyOwners = new Set<string>();
let rows: readonly UploadBatchRow[] = [];
let routedLibrary: RoutedLibrary | null = null;
let ownerCounter = 0;
let routedClaims = 0;
// The upload router connects here when it loads. The store does not import the router, so the
// store stays free of the media and Firebase modules the router pulls in.
let uploadRouter = { holdsFiles: () => false, finishLibrary: () => {} };
let routedFormOpen = false;
let closedUploadPending = false;
// Owners whose upload finished after their form closed, for a host that tracks its own forms.
const closedUploadOwners = new Set<string>();
// A closed form's upload that failed, or that its batch never reached, keeps its file and the
// details staff entered (#992). A file that failed on its way is sent again from the tray. A file the
// server refused goes to Media's upload form, which reads the details for that file; its row stays
// until a form accepts the file, so a full form loses nothing.
const keptUploads = new Map<string, { file: File; details: unknown; send?: () => Promise<unknown> }>();
const retryDetails = new WeakMap<File, unknown>();

function rowKey(owner: string, id: string) {
  return `${owner}\u0000${id}`;
}

function emit() {
  for (const listener of listeners) listener();
}

function ownerState(owner: string): OwnerState {
  let state = owners.get(owner);
  if (!state) {
    state = { mounted: false, batchRunning: false, controller: null };
    owners.set(owner, state);
  }
  return state;
}

function inFlight(row: UploadBatchRow): boolean {
  return (
    row.status === "uploading" ||
    row.queued === true ||
    row.placement?.state === "adding" ||
    (row.status === "pending" && owners.get(row.owner)?.batchRunning === true)
  );
}

onKeptUploadsChange(emit);

function forgetOwnerIfIdle(owner: string) {
  const state = owners.get(owner);
  if (state && !state.mounted && !state.batchRunning && !state.controller && !rows.some((row) => row.owner === owner))
    owners.delete(owner);
}

export function subscribeUploadBatches(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function uploadBatchRows(): readonly UploadBatchRow[] {
  return rows;
}

export function newUploadOwner(): string {
  ownerCounter += 1;
  return `upload-owner-${ownerCounter}`;
}

/** Marks a form as mounted. The returned function runs when it unmounts. */
export function attachUploadOwner(owner: string): () => void {
  ownerState(owner).mounted = true;
  return () => {
    const state = ownerState(owner);
    state.mounted = false;
    // Only a running batch or an upload in flight continues, and the shell tray then shows the
    // whole batch. A file the closed form held but had not started can no longer start.
    const continues = rows.some((row) => row.owner === owner && inFlight(row));
    const kept = (row: UploadBatchRow) =>
      row.status === "succeeded" &&
      (row.placement?.state === "failed" ||
        state.keepFinished === "all" ||
        (state.keepFinished === "notes" && !!row.message));
    rows = rows.filter(
      (row) => row.owner !== owner || (continues && (row.status !== "pending" || state.batchRunning)) || kept(row),
    );
    forgetOwnerIfIdle(owner);
    emit();
  };
}

/**
 * A form that can finish uploads while it stays open (the upload dialog) keeps their rows for the
 * shell tray when it closes: every finished row, or only the ones with a note such as a warning.
 */
export function keepFinishedUploads(owner: string, which: "all" | "notes") {
  ownerState(owner).keepFinished = which;
}

/** Replaces the owner's rows with the mounted form's queue. */
export function publishUploadQueue(owner: string, queue: readonly UploadBatchQueueRow[]) {
  const others = rows.filter((row) => row.owner !== owner);
  // The form's queue does not know the placement, which is reported to the row itself.
  const placements = new Map(rows.flatMap((row) => (row.owner === owner ? [[row.id, row.placement] as const] : [])));
  // A file can leave the form's queue while its add still runs or has failed. Its row stays for the tray.
  const left = rows.filter(
    (row) =>
      row.owner === owner &&
      row.placement &&
      row.placement.state !== "added" &&
      !queue.some((queued) => queued.id === row.id),
  );
  rows = [
    ...others,
    ...left,
    ...queue.map((row) => {
      const placement = placements.get(row.id);
      return { ...row, owner, ...(placement ? { placement } : {}) };
    }),
  ];
  emit();
}

function markUploadLanded(owner: string) {
  closedUploadPending = true;
  closedUploadOwners.add(owner);
}

/**
 * An upload finished in a form that stays open but does not show its result (the upload dialog
 * after a file failed its check), so the library reloads as it does for a closed form.
 */
export function reloadLibraryForUpload(owner: string) {
  markUploadLanded(owner);
  emit();
}

export function updateUploadRow(owner: string, id: string, patch: Partial<Omit<UploadBatchRow, "owner" | "id">>) {
  if (patch.status === "succeeded" && !uploadOwnerMounted(owner)) markUploadLanded(owner);
  let changed = false;
  rows = rows.map((row) => {
    if (row.owner !== owner || row.id !== id) return row;
    changed = true;
    return { ...row, ...patch };
  });
  if (changed) emit();
}

export function setUploadController(owner: string, controller: AbortController | null) {
  ownerState(owner).controller = controller;
  forgetOwnerIfIdle(owner);
}

export function setUploadBatchRunning(owner: string, running: boolean) {
  const state = ownerState(owner);
  state.batchRunning = running;
  if (!running && !state.mounted) {
    // The batch ended after its form closed: what it did not reach will not run.
    rows = rows.map((row) =>
      row.owner === owner && row.status === "pending" && !row.queued
        ? { ...row, status: "cancelled", message: "Not uploaded. The batch stopped before this file." }
        : row,
    );
  }
  forgetOwnerIfIdle(owner);
  emit();
}

/** Stops the owner's current upload. A running batch stops after it. */
export function stopUploadOwner(owner: string) {
  owners.get(owner)?.controller?.abort();
}

/** Moves a file that was saved before its upload stopped to the recycle bin. */
export async function recycleSavedUpload(owner: string, id: string) {
  const saved = rows.find((row) => row.owner === owner && row.id === id)?.savedBeforeStop;
  if (!saved?.recycle || saved.recycling) return;
  const { recycle } = saved;
  updateUploadRow(owner, id, { message: "Moving to the recycle bin.", savedBeforeStop: { recycle, recycling: true } });
  try {
    await recycle();
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : "Try again.";
    updateUploadRow(owner, id, {
      message: `Already saved, and not moved to the recycle bin. ${reason}`,
      savedBeforeStop: { recycle },
    });
    return;
  }
  updateUploadRow(owner, id, {
    message: "Moved to the recycle bin.",
    asset: null,
    placement: undefined,
    savedBeforeStop: {},
  });
  reloadLibraryForUpload(owner);
}

/** Clears a finished row. Rows still in flight stay. */
export function clearUploadRow(owner: string, id: string) {
  const before = rows.length;
  rows = rows.filter((row) => row.owner !== owner || row.id !== id || inFlight(row));
  const kept = keptUploads.get(rowKey(owner, id));
  if (kept && !rows.some((row) => row.owner === owner && row.id === id)) {
    keptUploads.delete(rowKey(owner, id));
    void dropUploadFile(kept.file);
  }
  forgetOwnerIfIdle(owner);
  if (rows.length !== before) emit();
}

/** A closed form keeps a file that did not upload, with its details, for a retry. */
export function keepFailedUpload(
  owner: string,
  id: string,
  file: File,
  details: unknown,
  send?: () => Promise<unknown>,
) {
  if (uploadOwnerMounted(owner) || !rows.some((row) => row.owner === owner && row.id === id)) return;
  keptUploads.set(rowKey(owner, id), { file, details, send });
  const retryIn = file.type.startsWith("audio/") ? "audio" : "images";
  rows = rows.map((row) => (row.owner === owner && row.id === id ? { ...row, retryIn, sendAgain: !!send } : row));
  emit();
}

/**
 * Resolves once the owner's batch has ended, or once the file no longer waits. An owner has one
 * controller, which Stop and sign-out use, so a resend never runs beside the batch it came from.
 * A canceled file must not hold the files queued after it.
 */
function ownerIdle(owner: string, waiting: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const busy = () =>
      owners.get(owner)?.batchRunning === true || rows.some((row) => row.owner === owner && row.status === "uploading");
    const check = () => {
      if (busy() && waiting()) return;
      listeners.delete(check);
      resolve();
    };
    listeners.add(check);
    check();
  });
}

// One file at a time, as a batch sends them.
let lastResend: Promise<unknown> = Promise.resolve();

/** Sends a kept file again from the tray. A second request for a file that waits or sends does nothing. */
export function sendKeptUploadAgain(owner: string, id: string) {
  const key = rowKey(owner, id);
  const kept = keptUploads.get(key);
  const waiting = () => rows.some((row) => row.owner === owner && row.id === id && row.queued);
  if (!kept?.send || waiting()) return;
  const { send } = kept;
  updateUploadRow(owner, id, { status: "pending", message: undefined, queued: true });
  lastResend = lastResend.then(async () => {
    await ownerIdle(owner, waiting);
    // Staff canceled it, or signed out, while it waited.
    if (keptUploads.get(key) !== kept || !waiting()) return;
    keptUploads.delete(key);
    updateUploadRow(owner, id, { status: "uploading", queued: false, retryIn: undefined, sendAgain: undefined });
    await send().catch(() => undefined);
  });
}

/** Stops a kept file that waits to be sent again. It stays kept. */
export function cancelQueuedUpload(owner: string, id: string) {
  updateUploadRow(owner, id, { status: "failed", message: "The upload was canceled.", queued: false });
}

/** Returns a kept file for a retry. Its row stays until a form accepts the file. */
export function retryKeptUpload(owner: string, id: string): File | null {
  const kept = keptUploads.get(rowKey(owner, id));
  if (!kept) return null;
  retryDetails.set(kept.file, kept.details);
  return kept.file;
}

/** The details kept for a retried file. A read does not consume them: a render can be discarded. */
export function retryDetailsFor(file: File): unknown {
  return retryDetails.get(file);
}

/** A form committed a retried file, so its kept row and details go. */
export function acceptRetriedUpload(file: File) {
  if (!retryDetails.has(file)) return;
  retryDetails.delete(file);
  for (const [key, kept] of keptUploads) {
    if (kept.file !== file) continue;
    keptUploads.delete(key);
    const [owner, id] = key.split("\u0000");
    rows = rows.filter((row) => row.owner !== owner || row.id !== id);
    forgetOwnerIfIdle(owner);
  }
  emit();
}

export function uploadOwnerMounted(owner: string): boolean {
  return owners.get(owner)?.mounted === true;
}

/**
 * An upload finished after its form closed, and no Images list has reloaded for it yet. The
 * list reloads only when no asset is open, because a reload can drop the open asset's page.
 */
export function closedUploadsWaiting(): boolean {
  return closedUploadPending;
}

/** Whether one of these owners had an upload finish after its form closed. */
export function closedUploadFinished(owners: Iterable<string>): boolean {
  for (const owner of owners) if (closedUploadOwners.has(owner)) return true;
  return false;
}

export function markClosedUploadHandled(owner: string) {
  if (closedUploadOwners.delete(owner)) emit();
}

export function markClosedUploadsHandled() {
  if (!closedUploadPending) return;
  closedUploadPending = false;
  emit();
}

export function hasActiveUploads(): boolean {
  return rows.some(inFlight) || videoTransfers.hasRunning();
}

/** A mounted form whose unsaved work its draft store keeps reports it here. */
export function setUploadOwnerDirty(owner: string, dirty: boolean) {
  if (dirtyOwners.has(owner) === dirty) return;
  if (dirty) dirtyOwners.add(owner);
  else dirtyOwners.delete(owner);
  emit();
}

export function routedLibraryFiles(): readonly File[] | null {
  return routedLibrary?.files ?? null;
}

/**
 * Files routed to Media's upload form. An open form applies them at once. Otherwise they join
 * earlier routed files no form has taken yet.
 */
export function setRoutedLibraryFiles(files: readonly File[]) {
  if (routedFormOpen && routedLibrary) {
    routedLibrary = { ...routedLibrary, files };
  } else {
    const waiting = routedLibrary && !routedLibrary.taken ? routedLibrary.files : [];
    routedLibrary = { files: [...waiting, ...files], taken: false, draft: routedLibrary?.draft ?? null };
  }
  emit();
}

/** Staff closed the routed form: its files and draft go. */
export function closeRoutedLibrary() {
  if (!routedLibrary) return;
  routedLibrary = null;
  emit();
}

export interface UploadFormDraftStore {
  /** The saved draft, read while the form first renders. */
  peek: () => unknown;
  /** The mounted form now holds the files and the draft. */
  claim: () => void;
  /**
   * The form closed. A draft keeps its unsaved work. With nothing unsaved (null), the session
   * ends unless the form opens again at once, as a StrictMode remount does.
   */
  release: (draft: unknown) => void;
}

export const routedLibraryDraftStore: UploadFormDraftStore = {
  peek: () => routedLibrary?.draft ?? undefined,
  claim: () => {
    routedClaims += 1;
    routedFormOpen = true;
    if (!routedLibrary) return;
    routedLibrary = { ...routedLibrary, taken: true, draft: null };
    emit();
  },
  release: (draft) => {
    routedFormOpen = false;
    if (!routedLibrary) return;
    if (draft !== null) {
      routedLibrary = { ...routedLibrary, draft };
      emit();
      return;
    }
    const claims = routedClaims;
    queueMicrotask(() => {
      if (routedClaims !== claims || !routedLibrary) return;
      routedLibrary = null;
      uploadRouter.finishLibrary();
      emit();
    });
  },
};

export function connectUploadRouter(router: typeof uploadRouter) {
  uploadRouter = router;
}

// Video transfers run in video-transfer-store, which connects here when it loads, so the reload
// and sign-out warnings and sign-out itself cover them too. The shell imports nothing of that
// store, because it shares chunks with Media and the editor; once it connects, the shell tray
// loads its video rows.
let videoTransfers: {
  hasUnsavedWork: () => boolean;
  hasRunning: () => boolean;
  stopAll: () => void;
  /**
   * Transfers whose panel has closed, as JSON: for each video source, its ID, first file name,
   * and how many are uploading or waiting for staff. Text, so the shell can compare snapshots.
   */
  hiddenTransfers: () => string;
  /** The number of videos that finished in one video source after their panel closed. */
  landedVideos: (sourceId: string) => number;
  /** The shell tray's video rows module, loaded with the store. */
  loadShellRows: () => Promise<typeof import("../components/media/ShellVideoTransfers")>;
} = {
  hasUnsavedWork: () => false,
  hasRunning: () => false,
  stopAll: () => {},
  hiddenTransfers: () => "",
  landedVideos: () => 0,
  loadShellRows: () => Promise.reject(new Error("Video transfers are not loaded.")),
};
let videoConnected = false;

export function connectVideoTransfers(transfers: typeof videoTransfers) {
  videoTransfers = transfers;
  videoConnected = true;
  emit();
}

export function videoTransfersConnected(): boolean {
  return videoConnected;
}

export function hiddenVideoTransfers(): string {
  return videoTransfers.hiddenTransfers();
}

export function landedVideos(sourceId: string): number {
  return videoTransfers.landedVideos(sourceId);
}

export function loadVideoShellRows() {
  return videoTransfers.loadShellRows();
}

/** Video transfer work changed, so the warnings that read this store check again. */
export function uploadWorkChanged() {
  emit();
}

let pendingSaves = 0;
/** Counts a save that must finish before the page may close, such as details for a reused asset. */
export function holdUploadWorkUntil(save: Promise<unknown>) {
  pendingSaves += 1;
  emit();
  void save.finally(() => {
    pendingSaves -= 1;
    emit();
  });
}

function hasUploadWork(kept: boolean): boolean {
  return (
    pendingSaves > 0 ||
    hasActiveUploads() ||
    videoTransfers.hasUnsavedWork() ||
    dirtyOwners.size > 0 ||
    kept ||
    rows.some((row) => row.placement?.state === "failed") ||
    (routedLibrary !== null && (!routedLibrary.taken || routedLibrary.draft !== null)) ||
    uploadRouter.holdsFiles()
  );
}

/** Sign-out loses this work. */
export function hasUnsavedUploadWork(): boolean {
  return hasUploadWork(keptUploads.size > 0);
}

/** A reload loses this work. A file kept in the browser comes back after a reload. */
export function uploadWorkLostByReload(): boolean {
  return hasUploadWork([...keptUploads.values()].some(({ file }) => !uploadFileKept(file)));
}

/** A file in the Uploads list that did not upload stays on this computer. */
export function uploadsKeptOnComputer(): boolean {
  return [...keptUploads.values()].some(({ file }) => uploadFileKept(file));
}

let session = 0;
/** Changes at sign-out, so work that waits for its turn can tell that its account is gone. */
export function uploadSession(): number {
  return session;
}

/** Sign-out ends every upload: the next account must not inherit them. */
export function resetUploadBatches() {
  session += 1;
  videoTransfers.stopAll();
  for (const state of owners.values()) state.controller?.abort();
  owners.clear();
  dirtyOwners.clear();
  keptUploads.clear();
  releaseKeptUploads();
  rows = [];
  routedLibrary = null;
  routedFormOpen = false;
  closedUploadPending = false;
  closedUploadOwners.clear();
  emit();
}

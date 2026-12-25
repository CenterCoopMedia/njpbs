// Opens the one upload dialog (#1490, piece 11). Every upload entry point calls openUploadDialog,
// and the shell mounts the dialog, so a dialog opened on one screen stays open across a move.
import type { MediaAssetSummary } from "./functions";
import type { VideoUploadResult } from "./source-media-upload";

/** A file that matched an asset already in the library, so that asset was used. */
export interface UploadDialogReuse {
  assetId: string;
  fileName: string;
  /**
   * Whether the credit, license and alt text typed for this file are on the existing asset: saved
   * there through the media metadata save, or nothing new was typed. False when the save failed;
   * the dialog's tray row says so, so nothing typed is dropped without a word.
   */
  savedDetails: boolean;
}

export interface UploadDialogResult {
  /** Files that matched an existing asset. Their assets are also in `assets`. */
  reused: readonly UploadDialogReuse[];
}

/**
 * A surface that needs the uploaded files back, such as a post editor picker. Each scope takes one
 * kind of file and refuses the rest. The dialog stays open until the batch ends. `onUploaded` is
 * called once, with every asset that uploaded: when the whole batch has uploaded, or, after a
 * partial batch, when staff close the dialog (discarding the files that failed). A video that still
 * runs then goes on in the Uploads list, and `landedVideos` reports its end. A reused asset
 * carries the details typed for its file, when they could be saved. Its files count as unsaved
 * work until they upload, so leaving the page warns.
 */
export type UploadDialogCaller =
  | {
      scope: "image" | "document";
      onUploaded: (assets: readonly MediaAssetSummary[], result: UploadDialogResult) => void;
    }
  | { scope: "video"; onUploaded: (assets: readonly VideoUploadResult[], result: UploadDialogResult) => void };

export interface UploadDialogRequest {
  /** The video library that videos go to. Defaults to the shared video library. */
  videoSourceId?: string;
  /** The collection that every file goes to, unless staff choose another one or none. */
  collectionId?: string;
  caller?: UploadDialogCaller;
}

let openCollectionId: string | null = null;

/** Media reports the collection page on screen, so every way to upload from it targets that collection. */
export function setOpenUploadCollection(collectionId: string | null) {
  openCollectionId = collectionId;
}

let current: UploadDialogRequest | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeUploadDialog(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function uploadDialogRequest(): UploadDialogRequest | null {
  return current;
}

/** Opens the dialog. An open dialog keeps its request; files chosen later join it. */
export function openUploadDialog(request: UploadDialogRequest = {}) {
  if (current) return;
  current = openCollectionId && !request.caller ? { collectionId: openCollectionId, ...request } : request;
  emit();
}

export function closeUploadDialog() {
  if (!current) return;
  current = null;
  emit();
}

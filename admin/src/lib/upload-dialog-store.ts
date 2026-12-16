// Opens the one upload dialog (#1490, piece 11). Every upload entry point calls openUploadDialog,
// and the shell mounts the dialog, so a dialog opened on one screen stays open across a move.
import type { MediaAssetSummary } from "./functions";
import type { VideoUploadResult } from "./source-media-upload";

/**
 * A surface that needs the uploaded files back, such as a post editor picker. The dialog stays
 * open until the batch ends, then returns what uploaded and closes. Each scope takes one kind of
 * file and refuses the rest.
 */
export type UploadDialogCaller =
  | { scope: "image" | "document"; onUploaded: (assets: readonly MediaAssetSummary[]) => void }
  | { scope: "video"; onUploaded: (assets: readonly VideoUploadResult[]) => void };

export interface UploadDialogRequest {
  /** The video library that videos go to. Defaults to the shared video library. */
  videoSourceId?: string;
  caller?: UploadDialogCaller;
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
  current = request;
  emit();
}

export function closeUploadDialog() {
  if (!current) return;
  current = null;
  emit();
}

// Opens the one upload dialog (#1490, piece 11). Every upload entry point calls openUploadDialog,
// and the shell mounts the dialog, so a dialog opened on one screen stays open across a move.
import type { MediaAssetSummary } from "./functions";

export interface UploadDialogCaller {
  /** Limits the dialog to one kind of library file. Videos are refused in this mode. */
  scope: "image" | "document";
  /** Receives the uploaded files once the batch ends. The dialog stays open until then. */
  onUploaded: (assets: readonly MediaAssetSummary[]) => void;
}

export interface UploadDialogRequest {
  /** The video library that videos go to. Defaults to the shared video library. */
  videoSourceId?: string;
  /** A surface that needs the uploaded files back, such as a post editor picker. */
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

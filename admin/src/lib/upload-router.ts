import { connectUploadRouter, uploadWorkChanged } from "./upload-batch-store";
import { splitUploadFiles } from "./upload-destination";
import { openUploadDialog, type UploadDialogRequest } from "./upload-dialog-store";

type FileHandler = (files: readonly File[]) => void;
type Listener = () => void;

let libraryHandler: FileHandler | null = null;
let videoHandler: FileHandler | null = null;
let heldLibrary: readonly File[] = [];
let heldVideo: readonly File[] = [];
let rejectedNames: readonly string[] = [];
const listeners = new Set<Listener>();
let snapshot = { library: heldLibrary, video: heldVideo, rejected: rejectedNames };

function emit() {
  snapshot = { library: heldLibrary, video: heldVideo, rejected: rejectedNames };
  for (const listener of listeners) listener();
  // Held files count as unsaved work, so the reload and sign-out warnings check again.
  uploadWorkChanged();
}

export function subscribeUploadRouter(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function uploadRouterSnapshot() {
  return snapshot;
}

export function registerLibraryUpload(handler: FileHandler) {
  libraryHandler = handler;
  if (heldLibrary.length > 0) {
    const files = heldLibrary;
    heldLibrary = [];
    handler(files);
    emit();
  }
  return () => {
    if (libraryHandler === handler) libraryHandler = null;
  };
}

export function registerVideoUpload(handler: FileHandler) {
  videoHandler = handler;
  if (heldVideo.length > 0) {
    const files = heldVideo;
    heldVideo = [];
    handler(files);
    emit();
  }
  return () => {
    if (videoHandler === handler) videoHandler = null;
  };
}

export function clearRejectedUploads() {
  if (rejectedNames.length === 0) return;
  rejectedNames = [];
  emit();
}

export function finishLibraryUpload() {
  if (heldLibrary.length === 0) return;
  heldLibrary = [];
  emit();
}

export function finishVideoUpload() {
  if (heldVideo.length === 0) return;
  heldVideo = [];
  emit();
}

/** Staff removed a video that waits here (its library could not be found). */
export function removeHeldVideo(file: File) {
  if (!heldVideo.includes(file)) return;
  heldVideo = heldVideo.filter((held) => held !== file);
  emit();
}

export function resetUploadRouter() {
  heldLibrary = [];
  heldVideo = [];
  rejectedNames = [];
  emit();
}

/** Files from any picker or drop. They wait for the upload dialog, which this opens. */
export function routeChosenFiles(files: Iterable<File>, request?: UploadDialogRequest) {
  const split = splitUploadFiles(files);
  let changed = false;
  if (split.library.length > 0) {
    if (libraryHandler) libraryHandler(split.library);
    else {
      heldLibrary = [...heldLibrary, ...split.library];
      changed = true;
    }
  }
  if (split.video.length > 0) {
    if (videoHandler) videoHandler(split.video);
    else {
      heldVideo = [...heldVideo, ...split.video];
      changed = true;
    }
  }
  if (split.unsupported.length > 0) {
    rejectedNames = [...rejectedNames, ...split.unsupported.map((file) => file.name)];
    changed = true;
  }
  if (!changed) return;
  emit();
  openUploadDialog(request);
}

// A video waits here while its library cannot be reached, so held videos count as unsaved work too.
connectUploadRouter({
  holdsFiles: () => heldLibrary.length > 0 || heldVideo.length > 0,
  finishLibrary: finishLibraryUpload,
});

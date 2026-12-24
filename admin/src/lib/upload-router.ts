import { isHeicPhoto, jpegCopy } from "./heic-photo";
import { connectUploadRouter, uploadWorkChanged } from "./upload-batch-store";
import { splitUploadFiles } from "./upload-destination";
import {
  openUploadDialog,
  subscribeUploadDialog,
  uploadDialogRequest,
  type UploadDialogRequest,
} from "./upload-dialog-store";

type FileHandler = (files: readonly File[]) => void;
type Listener = () => void;

let libraryHandler: FileHandler | null = null;
let videoHandler: FileHandler | null = null;
let heldLibrary: readonly File[] = [];
let heldVideo: readonly File[] = [];
let rejectedNames: readonly string[] = [];
/** Files of a batch that waits for the JPEG copies of its HEIC photos. */
let converting = 0;
let conversionRun = 0;
const listeners = new Set<Listener>();
let snapshot = { library: heldLibrary, video: heldVideo, rejected: rejectedNames, converting };

function emit() {
  snapshot = { library: heldLibrary, video: heldVideo, rejected: rejectedNames, converting };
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
  cancelJpegCopies();
  emit();
}

/** The dialog closed or staff signed out, so a batch that still waits for JPEG copies is dropped. */
function cancelJpegCopies() {
  conversionRun += 1;
  if (converting === 0) return;
  converting = 0;
  emit();
}

// Every way to close the dialog ends the copies, so a closed dialog does not open again by itself.
subscribeUploadDialog(() => {
  if (!uploadDialogRequest()) cancelJpegCopies();
});

/** Files from any picker or drop. They wait for the upload dialog, which this opens. */
export function routeChosenFiles(files: Iterable<File>, request?: UploadDialogRequest) {
  const batch = [...files];
  if (batch.some(isHeicPhoto)) void routeWithJpegCopies(batch, request);
  else routeFiles(batch, request);
}

/** The batch stays together and in order. One photo at a time, so the page stays usable. */
async function routeWithJpegCopies(batch: readonly File[], request?: UploadDialogRequest) {
  const run = conversionRun;
  converting += batch.length;
  emit();
  openUploadDialog(request);
  const ready: File[] = [];
  for (const file of batch) {
    ready.push(isHeicPhoto(file) ? await jpegCopy(file) : file);
    if (run !== conversionRun) return;
  }
  converting -= batch.length;
  emit();
  routeFiles(ready, request);
}

function routeFiles(files: readonly File[], request?: UploadDialogRequest) {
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
  holdsFiles: () => heldLibrary.length > 0 || heldVideo.length > 0 || converting > 0,
  finishLibrary: finishLibraryUpload,
});

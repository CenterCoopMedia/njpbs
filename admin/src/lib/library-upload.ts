// Sends photos, PDFs and audio to the media library, and sends a file again after its form closed or
// after a reload. The shell loads this module only when it has such a file.
import type { MediaAssetSummary, UploadMediaMetadata, UploadMediaResponse } from "./functions";
import {
  AUDIO_UPLOAD_MIME_TYPE,
  markUploadUnanswered,
  reusedUploadMessage,
  uploadMediaReusingDuplicates,
  uploadThroughOutages,
} from "./media-upload";
import {
  keepFailedUpload,
  newUploadOwner,
  publishUploadQueue,
  setUploadController,
  updateUploadRow,
  type UploadCollection,
} from "./upload-batch-store";
import { placeLibraryUpload } from "./upload-collections";
import { uploadFailureMessage, uploadNeedsChanges } from "./upload-failure";
import { dropUploadFile, noteUploadFailure, type RecoveredUpload } from "./upload-file-store";

export type MediaUploader = (
  file: File,
  metadata: UploadMediaMetadata,
  signal: AbortSignal,
  /** Says why a file that is still uploading waits. */
  onWait?: (message: string) => void,
) => Promise<UploadMediaResponse>;

/** Waits for the upload limit and gets past short outages. */
export function libraryUploader(getIdToken: () => Promise<string>): MediaUploader {
  return (file, metadata, signal, onWait) =>
    uploadThroughOutages(
      async () =>
        uploadMediaReusingDuplicates(await getIdToken(), file, metadata, signal, (seconds) =>
          onWait?.(`Waiting ${seconds} seconds for the upload limit.`),
        ),
      signal,
      onWait,
    );
}

/** What the Uploads list says about a file that ended without an asset. */
export function uploadFailure(error: unknown, stopped: boolean): { message: string; needsChanges: boolean } {
  if (stopped) return { message: "The upload was canceled.", needsChanges: false };
  return {
    message: uploadFailureMessage(error, "The upload did not finish. Try again."),
    needsChanges: uploadNeedsChanges(error),
  };
}

export function libraryFileKind(file: File): "image" | "document" | "audio" {
  if (file.type === AUDIO_UPLOAD_MIME_TYPE) return "audio";
  return file.type === "application/pdf" ? "document" : "image";
}

export interface KeptSend {
  owner: string;
  id: string;
  file: File;
  metadata: UploadMediaMetadata;
  details: unknown;
  collection?: UploadCollection;
  upload: MediaUploader;
  place?: (id: string, asset: MediaAssetSummary, collection: UploadCollection) => void;
}

/** Sends a file that no open form holds, and reports to its row in the Uploads list. */
export async function sendKeptFile(kept: KeptSend): Promise<void> {
  const { owner, id, file, metadata, details, collection, upload, place } = kept;
  const controller = new AbortController();
  setUploadController(owner, controller);
  try {
    const { asset, reusedDuplicate } = await upload(file, metadata, controller.signal, (message) =>
      updateUploadRow(owner, id, { message }),
    );
    if (controller.signal.aborted) throw new Error("The upload was canceled.");
    void dropUploadFile(file);
    updateUploadRow(owner, id, {
      status: "succeeded",
      message: reusedDuplicate ? reusedUploadMessage(file.name, asset.name) : undefined,
      asset,
    });
    if (collection) place?.(id, asset, collection);
  } catch (error) {
    const { message, needsChanges } = uploadFailure(error, controller.signal.aborted);
    updateUploadRow(owner, id, { status: "failed", message });
    void noteUploadFailure(file, message, needsChanges);
    keepFailedUpload(owner, id, file, details, needsChanges ? undefined : () => sendKeptFile(kept));
  } finally {
    setUploadController(owner, null);
  }
}

/** Puts files from before a reload in the Uploads list, as files that did not upload. */
export function restoreUploads(recovered: readonly RecoveredUpload[], getIdToken: () => Promise<string>) {
  const owner = newUploadOwner();
  const upload = libraryUploader(getIdToken);
  const rows = recovered.map((record, index) => ({ record, id: `recovered-${index + 1}` }));
  publishUploadQueue(
    owner,
    rows.map(({ record, id }) => ({
      id,
      name: record.file.name,
      status: "failed",
      message: record.message ?? "Boardwalk closed before this file finished uploading.",
      asset: null,
      kind: libraryFileKind(record.file),
    })),
  );
  for (const { record, id } of rows) {
    const { file, metadata, details, collection, needsChanges } = record;
    // The file may have reached the server before the reload. Its own copy there is this upload
    // finishing, not a file that somebody else added.
    markUploadUnanswered(file);
    const send =
      metadata && !needsChanges
        ? () =>
            sendKeptFile({
              owner,
              id,
              file,
              metadata,
              details,
              collection,
              upload,
              place: (rowId, asset, target) => placeLibraryUpload(getIdToken, owner, rowId, asset, target),
            })
        : undefined;
    keepFailedUpload(owner, id, file, details, send);
  }
}

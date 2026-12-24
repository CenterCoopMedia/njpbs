// Sends photos, PDFs and audio to the media library, and sends a file again after its form closed or
// after a reload. The shell loads this module only when it has such a file.
import {
  cmsDeleteMedia,
  cmsListMedia,
  cmsStopUpload,
  type MediaAssetSummary,
  type UploadMediaMetadata,
  type UploadMediaResponse,
} from "./functions";
import {
  AUDIO_UPLOAD_MIME_TYPE,
  binnedDuplicate,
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
import { failureMessage, uploadNeedsChanges, uploadUnanswered } from "./upload-failure";
import { dropUploadFile, noteUploadFailure, type RecoveredUpload } from "./upload-file-store";

export type MediaUploader = (
  file: File,
  metadata: UploadMediaMetadata,
  signal: AbortSignal,
  /** Says why a file that is still uploading waits. */
  onWait?: (message: string) => void,
) => Promise<UploadMediaResponse>;

/**
 * Waits for the upload limit and gets past short outages. When staff stop the upload, or no answer
 * arrives, the server says whether the file was already saved: then this resolves with that file.
 */
export function libraryUploader(getIdToken: () => Promise<string>): MediaUploader {
  return async (file, metadata, signal, onWait) => {
    const uploadId = crypto.randomUUID();
    let failure: unknown;
    try {
      const response = await uploadThroughOutages(
        async () =>
          uploadMediaReusingDuplicates(
            await getIdToken(),
            file,
            metadata,
            signal,
            (seconds) => onWait?.(`Waiting ${seconds} seconds for the upload limit.`),
            uploadId,
          ),
        signal,
        onWait,
      );
      if (!signal.aborted) return response;
    } catch (error) {
      if (!signal.aborted && !uploadUnanswered(error)) throw error;
      failure = error;
    }
    onWait?.("Checking whether the file was saved.");
    const { asset, canDelete } = await stopOnServer(
      getIdToken,
      uploadId,
      signal.aborted ? STOP_UNCHECKED_MESSAGE : ANSWER_UNCHECKED_MESSAGE,
    );
    if (signal.aborted) {
      if (!asset) throw new Error(STOPPED_MESSAGE);
      return {
        success: true,
        asset,
        ...(canDelete
          ? {
              recycle: () =>
                recycle(getIdToken, asset).catch((error) => {
                  throw new Error(failureMessage(error, "Try again."));
                }),
            }
          : {}),
      };
    }
    if (!asset) throw failure;
    return { success: true, asset, answerLost: true };
  };
}

const STOPPED_MESSAGE = "The upload was canceled.";
const STOP_UNCHECKED_MESSAGE =
  "The upload stopped, but Boardwalk could not check whether the file was saved. Try again to finish it.";
const ANSWER_UNCHECKED_MESSAGE =
  "The server did not answer, so Boardwalk does not know whether the file was saved. Try again. A saved file is not added twice.";
export const SAVED_BEFORE_STOP_MESSAGE = "Already saved. The upload finished before it stopped.";
const CHECK_AGAIN_AFTER_SECONDS = [2, 6];

/** The server either finds the saved file, or makes sure that this upload is never saved. */
async function stopOnServer(getIdToken: () => Promise<string>, uploadId: string, uncheckedMessage: string) {
  for (let checks = 0; ; checks += 1) {
    try {
      return await cmsStopUpload(await getIdToken(), uploadId);
    } catch (error) {
      if (checks >= CHECK_AGAIN_AFTER_SECONDS.length || !uploadUnanswered(error)) throw new Error(uncheckedMessage);
      await new Promise((resolve) => setTimeout(resolve, CHECK_AGAIN_AFTER_SECONDS[checks] * 1000));
    }
  }
}

async function recycle(getIdToken: () => Promise<string>, asset: MediaAssetSummary): Promise<void> {
  const token = await getIdToken();
  // The file can have changed since it was saved: its thumbnails are made after that.
  const { records } = await cmsListMedia(token, { assetIds: [asset.id] });
  const latest = records.find((record) => record.id === asset.id);
  // The list leaves out a file that it could not read, so a missing file proves nothing.
  if (!latest) throw new Error("Boardwalk could not read the file. Try again, or look for it in the library.");
  await cmsDeleteMedia(token, latest);
}

/** What the Uploads list says about a file that uploaded, or undefined when there is nothing to add. */
export function uploadSavedMessage(
  fileName: string,
  { answerLost, asset, reusedDuplicate }: Pick<UploadMediaResponse, "answerLost" | "asset" | "reusedDuplicate">,
): string | undefined {
  if (answerLost) return "Already saved. The server saved the file, but its answer did not arrive.";
  return reusedDuplicate ? reusedUploadMessage(fileName, asset.name) : undefined;
}

/** What the Uploads list says about a file that ended without an asset. */
export function uploadFailure(error: unknown, stopped: boolean): { message: string; needsChanges: boolean } {
  if (stopped) {
    // Staff can also press Stop while the server is asked about a lost answer.
    const unchecked =
      error instanceof Error && [STOP_UNCHECKED_MESSAGE, ANSWER_UNCHECKED_MESSAGE].includes(error.message);
    return { message: unchecked ? STOP_UNCHECKED_MESSAGE : STOPPED_MESSAGE, needsChanges: false };
  }
  return {
    message: failureMessage(error, "The upload did not finish. Try again."),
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
    const response = await upload(file, metadata, controller.signal, (message) =>
      updateUploadRow(owner, id, { message }),
    );
    const { asset, recycle } = response;
    void dropUploadFile(file);
    updateUploadRow(owner, id, {
      status: "succeeded",
      asset,
      ...(controller.signal.aborted
        ? { message: SAVED_BEFORE_STOP_MESSAGE, savedBeforeStop: { recycle } }
        : { message: uploadSavedMessage(file.name, response) }),
    });
    if (collection) place?.(id, asset, collection);
  } catch (error) {
    const { message, needsChanges } = uploadFailure(error, controller.signal.aborted);
    updateUploadRow(owner, id, { status: "failed", message, binned: binnedDuplicate(error) });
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

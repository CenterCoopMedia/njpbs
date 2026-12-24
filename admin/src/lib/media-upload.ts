import type { Principal } from "../../../packages/content-core/src/rbac";
import { canUploadMedia } from "./access";
import { IMAGE_UPLOAD_ACTIONS, measureUsage } from "./boardwalk-usage";
import {
  cmsListMedia,
  cmsUploadMedia,
  HttpError,
  type MediaAssetSummary,
  type UploadMediaMetadata,
  type UploadMediaResponse,
} from "./functions";
import { uploadUnanswered } from "./upload-failure";
import { OFFLINE_MESSAGE, RECONNECTING_MESSAGE } from "./upload-wait";

export const MAX_MEDIA_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_AUDIO_UPLOAD_BYTES = 10 * 1024 * 1024;

export const IMAGE_UPLOAD_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);

/** Uncompressed PCM WAV, the voiceover library's format. The server checks the header. */
export const AUDIO_UPLOAD_MIME_TYPE = "audio/wav";

/**
 * An iPhone saves photos as HEIC unless its camera is set to "Most Compatible". A HEIC file gets here
 * only when the browser could not make a JPEG copy of it (heic-photo.ts).
 */
export function heicPhotoMessage(fileName: string): string | null {
  return /\.hei[cf]$/i.test(fileName.trim())
    ? "This is a HEIC photo from an iPhone, and Boardwalk cannot use that format. Save a copy as JPEG and add the copy."
    : null;
}
export const MEDIA_UPLOAD_MIME_TYPES = new Set([...IMAGE_UPLOAD_MIME_TYPES, "application/pdf", AUDIO_UPLOAD_MIME_TYPE]);

export const EMPTY_FILE_MESSAGE = "This file is empty (0 bytes). Export it again from the source, then add it.";

export function validateMediaUploadFile(file: File, imagesOnly = false): string | null {
  const fileName = file.name.trim();
  if (fileName.length === 0) return "Choose a file with a name.";
  if (fileName.length > 255) {
    return "Choose a filename that is 255 characters or fewer.";
  }
  const hasInvalidFileNameCharacter = [...fileName].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return character === "/" || character === "\\" || codePoint <= 31 || (codePoint >= 127 && codePoint <= 159);
  });
  if (hasInvalidFileNameCharacter) {
    return "Choose a filename without control characters, slashes, or backslashes.";
  }
  const acceptedTypes = imagesOnly ? IMAGE_UPLOAD_MIME_TYPES : MEDIA_UPLOAD_MIME_TYPES;
  if (!acceptedTypes.has(file.type)) {
    const heic = heicPhotoMessage(fileName);
    if (heic) return heic;
    return imagesOnly
      ? "Choose a JPEG, PNG, WebP, GIF, or AVIF file."
      : "Choose a JPEG, PNG, WebP, GIF, AVIF, PDF, or WAV file.";
  }
  if (file.size < 1) return EMPTY_FILE_MESSAGE;
  if (file.type === AUDIO_UPLOAD_MIME_TYPE && file.size > MAX_AUDIO_UPLOAD_BYTES) {
    return "Choose a WAV file that is 10 MiB or smaller.";
  }
  if (file.size > MAX_MEDIA_UPLOAD_BYTES) {
    return "Choose a file that is 25 MB or smaller.";
  }
  return null;
}

/** A comma string from a text field, or the tag editor's tokens (one tag each). */
export function normalizeMediaTags(value: string | readonly string[]): {
  tags: string[];
  error: string | null;
} {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const part of typeof value === "string" ? value.split(",") : value) {
    const tag = part.trim();
    if (!tag) continue;
    if (tag.length > 40) {
      return { tags: [], error: "Keep each tag under 41 characters." };
    }
    const key = tag.toLocaleLowerCase("en-US");
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  }
  return tags.length > 20 ? { tags: [], error: "Use 20 tags or fewer." } : { tags, error: null };
}

export function defaultMediaUploadCategory(_principal: Principal): string {
  return "general";
}

export function authorizedMediaUploadCategory(
  principal: Principal,
  categories: readonly { id: string; active: boolean; canUpload: boolean }[],
): string {
  const authorized = categories.filter(
    (category) => category.active && category.canUpload && canUploadMedia(principal, category.id),
  );
  const preferred = defaultMediaUploadCategory(principal);
  return authorized.find((category) => category.id === preferred)?.id ?? authorized[0]?.id ?? "";
}

/**
 * The asset id the server disclosed for a duplicate upload, or null. The server
 * sends `duplicateAssetId: null` when the caller may not see the existing file.
 */
export function duplicateUploadAssetId(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as {
    status?: unknown;
    data?: { duplicateAssetId?: unknown };
  };
  return candidate.status === 409 &&
    typeof candidate.data?.duplicateAssetId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(candidate.data.duplicateAssetId)
    ? candidate.data.duplicateAssetId
    : null;
}

function isHiddenDuplicate(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { status?: unknown; data?: Record<string, unknown> };
  return (
    candidate.status === 409 &&
    candidate.data !== undefined &&
    "duplicateAssetId" in candidate.data &&
    candidate.data.duplicateAssetId === null
  );
}

export const HIDDEN_DUPLICATE_MESSAGE =
  "This file is already in the media library, in a category you cannot open. " +
  "Ask an editor who can open that category to use the existing file.";

export interface BinnedDuplicate {
  show: "images" | "audio";
  asset: string;
}

/** The recycle bin row that may hold the file's copy, when an upload was refused for that reason. */
export function binnedDuplicate(error: unknown): BinnedDuplicate | undefined {
  return error instanceof HttpError ? (error.data.binnedDuplicate as BinnedDuplicate | undefined) : undefined;
}

/** The server named a copy that the library does not list, so staff most likely deleted it. */
function deletedDuplicateError(file: File, asset: string): HttpError {
  if (file.type === "application/pdf") {
    return new HttpError(
      409,
      "This PDF was uploaded before and may have been deleted. A deleted PDF cannot be restored. " +
        "Export the document as a new PDF, then upload that file.",
    );
  }
  return new HttpError(
    409,
    "This file was uploaded before and may be in the recycle bin. Restore it there, or ask a media manager to restore it.",
    { binnedDuplicate: { show: file.type.startsWith("audio/") ? "audio" : "images", asset } },
  );
}

/**
 * Upload one file, and turn a duplicate into reuse of the existing file. When the
 * server discloses the existing asset and the caller can read it, the upload
 * resolves with that asset and `reusedDuplicate: true`, so the form warns
 * instead of failing. A duplicate the caller may not see still fails, with a
 * message that says who can help.
 */
export function uploadMediaReusingDuplicates(
  idToken: string,
  file: File,
  metadata: UploadMediaMetadata,
  signal: AbortSignal,
  onRateLimitWait?: (seconds: number) => void,
  uploadId?: string,
): Promise<UploadMediaResponse> {
  return measureUsage(IMAGE_UPLOAD_ACTIONS, signal, () =>
    uploadOnce(idToken, file, metadata, signal, onRateLimitWait, uploadId),
  );
}

// Files whose upload got no answer, also because staff stopped it. The server may have saved such a file, so its next attempt can find
// it as a duplicate of itself. With the same details, that is this upload finishing, not a reuse.
const unanswered = new WeakSet<File>();

function hasDetails(asset: MediaAssetSummary, metadata: UploadMediaMetadata): boolean {
  return (
    asset.category === metadata.category &&
    (["name", "description", "altText", "license", "credit", "shootLocation"] as const).every(
      (field) => !metadata[field] || metadata[field] === (asset[field] ?? ""),
    ) &&
    (metadata.tags ?? []).every((tag) => asset.tags.includes(tag)) &&
    (metadata.categories ?? []).every((category) => asset.categories.includes(category)) &&
    (!metadata.metadataUpdateRequested || asset.metadataUpdateRequested === true)
  );
}

async function uploadOnce(
  idToken: string,
  file: File,
  metadata: UploadMediaMetadata,
  signal: AbortSignal,
  onRateLimitWait?: (seconds: number) => void,
  uploadId?: string,
): Promise<UploadMediaResponse> {
  try {
    return await uploadPacedByRateLimit(
      () => cmsUploadMedia(idToken, file, metadata, signal, uploadId),
      signal,
      onRateLimitWait,
    );
  } catch (error) {
    if (isHiddenDuplicate(error)) throw new HttpError(409, HIDDEN_DUPLICATE_MESSAGE);
    if (signal.aborted || uploadUnanswered(error)) unanswered.add(file);
    const assetId = duplicateUploadAssetId(error);
    if (!assetId) throw error;
    const asset = await cmsListMedia(idToken, { assetIds: [assetId] }, signal)
      .then((response) => response.records.find((record) => record.id === assetId) ?? null)
      .catch(() => undefined);
    if (signal.aborted) throw new Error("The upload was canceled.");
    if (asset === null) throw deletedDuplicateError(file, assetId);
    if (!asset) throw error;
    if (unanswered.has(file) && hasDetails(asset, metadata)) return { success: true, asset };
    return { success: true, asset, reusedDuplicate: true };
  }
}

// The upload budget refills over time, so a large batch waits for it instead
// of failing. The server says how long to wait; the batch resumes on its own.
export const MAX_RATE_LIMIT_WAITS = 20;
const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 5;
const MAX_RATE_LIMIT_WAIT_SECONDS = 60;

export function rateLimitWaitSeconds(error: unknown): number | null {
  const candidate = error as { status?: unknown; data?: Record<string, unknown> };
  if (candidate?.status !== 429) return null;
  const hinted = Number(candidate.data?.retryAfterSeconds);
  const seconds = Number.isFinite(hinted) && hinted > 0 ? hinted : DEFAULT_RATE_LIMIT_WAIT_SECONDS;
  return Math.min(Math.ceil(seconds), MAX_RATE_LIMIT_WAIT_SECONDS);
}

function waitSeconds(seconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("The upload was canceled."));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, seconds * 1000);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("The upload was canceled."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function uploadPacedByRateLimit<T>(
  send: () => Promise<T>,
  signal: AbortSignal,
  onRateLimitWait?: (seconds: number) => void,
): Promise<T> {
  for (let waits = 0; ; waits += 1) {
    try {
      return await send();
    } catch (error) {
      const seconds = rateLimitWaitSeconds(error);
      if (seconds === null || waits >= MAX_RATE_LIMIT_WAITS) throw error;
      onRateLimitWait?.(seconds);
      await waitSeconds(seconds, signal);
    }
  }
}

function waitUntilOnline(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      window.removeEventListener("online", done);
      signal.removeEventListener("abort", done);
      if (signal.aborted) reject(new Error("The upload was canceled."));
      else resolve();
    };
    window.addEventListener("online", done);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });
}

/** A file from before a reload may have reached the server, and nobody saw the answer. */
export function markUploadUnanswered(file: File) {
  unanswered.add(file);
}

/** A server that stopped on this file can stop on it again, so the rest of a batch soon goes on. */
const SERVER_RESEND_SECONDS = [2, 6];
/** A lost connection fails every file, so the batch stays at this one for two minutes. */
const CONNECTION_RESEND_SECONDS = [2, 6, 15, 15, 15, 15, 15, 15, 15];

/**
 * Sends again after a lost connection or a server that stopped. While the browser is
 * offline it waits for the connection to come back, so one outage does not fail the rest of a batch.
 * The server stores one copy of a file however often it arrives.
 */
export async function uploadThroughOutages<T>(
  send: () => Promise<T>,
  signal: AbortSignal,
  onWait?: (message: string) => void,
): Promise<T> {
  for (let resends = 0; ; resends += 1) {
    try {
      return await send();
    } catch (error) {
      // An upload that ran out of time would take as long again, so staff decide.
      const tooSlow = error instanceof HttpError && error.status === 408;
      if (signal.aborted || tooSlow || !uploadUnanswered(error)) throw error;
      if (navigator.onLine === false) {
        onWait?.(OFFLINE_MESSAGE);
        await waitUntilOnline(signal);
        resends = -1;
        continue;
      }
      const serverStopped = error instanceof HttpError;
      const delays = serverStopped ? SERVER_RESEND_SECONDS : CONNECTION_RESEND_SECONDS;
      if (resends >= delays.length) throw error;
      onWait?.(serverStopped ? "The upload was interrupted. Trying again." : RECONNECTING_MESSAGE);
      await waitSeconds(delays[resends], signal);
    }
  }
}

export function reusedUploadMessage(fileName: string, assetName: string): string {
  return (
    `${fileName} is already in the media library as "${assetName}". ` +
    "The existing file was used. The details entered for this upload were not saved; " +
    "edit the existing file to change them."
  );
}

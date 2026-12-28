import { cmsCreateMediaDownload, cmsGetVoiceoverAudioResponse, type MediaAssetSummary } from "./functions";
import type { SourceMediaAssetSummary } from "./source-media";
import { createVersionedSourceMediaRead, SourceMediaFileChangedError } from "./source-media-read";
import { originalAccessMessage } from "./video-original";

// One download action per media type. The item view's Download menu and each list item's menu
// call the same function, so both save the same file under the same name, after the same
// credit prompt.

export type MediaToken = () => Promise<string>;
export type ImageDownloadVariant = "original" | "web";
export type VideoDownloadAction = "download" | "download_web";
export interface DownloadFailure {
  name: string;
  message: string;
}

/** Adds a failure that storage reports after the download itself has finished. */
export type ReportDownloadFailure = (failure: DownloadFailure) => void;

export const STORAGE_ERROR_MESSAGE = "Storage did not send the file. Try again.";

/** Shown before a selection's first download: browsers ask once before a page saves several files. */
export const MULTIPLE_DOWNLOADS_NOTE = "Your browser may ask to allow multiple downloads.";

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

export async function privateAudio(asset: MediaAssetSummary, getIdToken: MediaToken, signal?: AbortSignal) {
  const response = await cmsGetVoiceoverAudioResponse(
    await getIdToken(),
    { schemaVersion: 1, assetId: asset.id },
    signal,
  );
  const size = Number(response.headers.get("content-length"));
  if (
    response.headers.get("content-type")?.split(";")[0] !== "audio/wav" ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > MAX_AUDIO_BYTES
  ) {
    void response.body?.cancel();
    throw new Error("The audio response is invalid.");
  }
  const blob = await response.blob();
  if (blob.size !== size) throw new Error("The audio response is incomplete.");
  return blob;
}

/**
 * Saves a file from a signed link, or opens it in a new tab. A cross-origin save starts as a page
 * load, and a second save in the same frame cancels the first one while storage has not answered,
 * with no error. Each file therefore loads in its own hidden frame. Nothing tells the page when a
 * save has started, so the empty frame stays until the page closes.
 *
 * An attachment never loads as a document, so the frame sends "load" only when storage answers with
 * an error page. onStorageError then runs, after the caller's own work has finished. The frame's
 * first empty document is readable and is ignored; a page from storage is not readable.
 */
export function saveFile(
  url: string,
  fileName: string,
  { newTab = false, onStorageError }: { newTab?: boolean; onStorageError?: () => void } = {},
) {
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noreferrer";
  link.target = "_blank";
  if (!newTab) {
    const frame = document.createElement("iframe");
    frame.name = `save-${crypto.randomUUID()}`;
    frame.hidden = true;
    frame.addEventListener("load", () => {
      if (frame.contentDocument) return;
      frame.remove();
      onStorageError?.();
    });
    document.body.append(frame);
    link.target = frame.name;
  }
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
}

/** Images with a kept original also offer the smaller web copy. */
export function hasImageWebCopy(asset: MediaAssetSummary) {
  return (
    asset.kind === "image" &&
    asset.source !== "site_seed" &&
    asset.source !== "voiceover" &&
    Boolean(asset.originalAvailable)
  );
}

/** A video offers its web copy once the viewing copy is ready. */
export function hasVideoWebCopy(asset: SourceMediaAssetSummary) {
  return asset.viewingCopy?.state === "ready";
}

/** An item in a media list. Collections and Favorites hold both kinds. */
export type MediaDownloadItem =
  { surface: "video"; asset: SourceMediaAssetSummary } | { surface?: "images"; asset: MediaAssetSummary };

/** The list menu's download entries for one item: the original, plus the web copy where one exists. */
export function mediaTileDownload(item: MediaDownloadItem) {
  return { webCopy: item.surface === "video" ? hasVideoWebCopy(item.asset) : hasImageWebCopy(item.asset) };
}

/** The list menu's Download, and a selection's Download, save the original where a web copy also exists. */
export function imageDownloadVariant(asset: MediaAssetSummary, web = false): ImageDownloadVariant | undefined {
  return web ? "web" : hasImageWebCopy(asset) ? "original" : undefined;
}

/**
 * Saves an image, PDF or voiceover file. The public media domain serves files inline, and a
 * browser ignores the download attribute on a cross-origin link, so library files use a short
 * signed read that answers with an attachment Content-Disposition under the original name.
 * Built-in site images have no stored object, only a public site URL, so they open the file.
 * Voiceovers are private WAV files read with the signed-in token.
 */
export async function downloadMediaAsset(
  asset: MediaAssetSummary,
  getIdToken: MediaToken | undefined,
  variant?: ImageDownloadVariant,
  isCurrent: () => boolean = () => true,
  onStorageError?: () => void,
) {
  if (asset.source === "site_seed") {
    saveFile(asset.url, asset.originalName, { newTab: true });
    return;
  }
  if (!getIdToken) throw new Error("Sign in again to download.");
  if (asset.source === "voiceover") {
    const url = URL.createObjectURL(await privateAudio(asset, getIdToken));
    if (isCurrent()) saveFile(url, asset.originalName);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  const result = variant
    ? await cmsCreateMediaDownload(await getIdToken(), asset.id, variant)
    : await cmsCreateMediaDownload(await getIdToken(), asset.id);
  if (isCurrent()) saveFile(result.url, result.fileName, { onStorageError });
}

/**
 * Saves a video's original or web copy. A video with an on-screen credit asks first, and asks
 * again when the server reports a different credit. Returns "cancelled" when the person
 * declines, "expired" when both signed links outlived their five minutes, and "stale" when
 * the caller stopped being current; throws when the read fails.
 */
export async function downloadSourceVideo(
  asset: SourceMediaAssetSummary,
  getIdToken: MediaToken,
  action: VideoDownloadAction,
  {
    isCurrent = () => true,
    onStart,
    onStorageError,
    creditAcknowledged = false,
  }: {
    isCurrent?: () => boolean;
    onStart?: () => void;
    onStorageError?: () => void;
    /** A selection's Download already asked about this saved credit. */
    creditAcknowledged?: boolean;
  } = {},
): Promise<"saved" | "cancelled" | "expired" | "stale"> {
  // In a selection the prompt names the video, since several are saving.
  const creditConfirmed = (credit: string) =>
    window.confirm(
      `${creditAcknowledged ? asset.name : "This video"} requires an on-screen credit: ${credit}\n\nContinue with the download?`,
    );
  let acknowledgedCredit = asset.credit?.trim();
  if (acknowledgedCredit && !creditAcknowledged && !creditConfirmed(acknowledgedCredit)) return "cancelled";
  onStart?.();
  for (let attempt = 0; attempt < 2; attempt++) {
    const requestedAt = Date.now();
    const token = await getIdToken();
    if (!isCurrent()) return "stale";
    const result = await createVersionedSourceMediaRead(token, asset, action);
    if (!isCurrent()) return "stale";
    const currentCredit = result.credit?.trim();
    if (currentCredit && currentCredit !== acknowledgedCredit && !creditConfirmed(currentCredit)) return "cancelled";
    acknowledgedCredit = currentCredit;
    // Source links last five minutes. Use elapsed time to tolerate client clock skew.
    if (Date.now() - requestedAt >= 299_000) continue;
    saveFile(
      result.url,
      action === "download" ? asset.originalName : asset.originalName.replace(/\.[^.]*$/, "") + ".mp4",
      { onStorageError },
    );
    return "saved";
  }
  return "expired";
}

export function videoDownloadFailure(cause: unknown, action: VideoDownloadAction) {
  return (
    originalAccessMessage(cause) ??
    `${action === "download_web" ? "The web copy" : "The original file"} could not be downloaded. Try again.`
  );
}

/**
 * A list's video download: the failure to show, or null when it saved or the person declined
 * one video's prompt. In a selection, a declined changed credit is listed, so the person can
 * tell which video did not save.
 */
export async function saveSourceVideo(
  asset: SourceMediaAssetSummary,
  getIdToken: MediaToken,
  action: VideoDownloadAction,
  report: ReportDownloadFailure,
  creditAcknowledged = false,
): Promise<DownloadFailure | null> {
  try {
    const result = await downloadSourceVideo(asset, getIdToken, action, {
      creditAcknowledged,
      onStorageError: () => report({ name: asset.name, message: STORAGE_ERROR_MESSAGE }),
    });
    if (result === "expired") return { name: asset.name, message: "The download link expired. Try again." };
    if (result === "cancelled" && creditAcknowledged)
      return { name: asset.name, message: "Not downloaded. Its on-screen credit changed and was not accepted." };
    return null;
  } catch (cause) {
    return {
      name: asset.name,
      message: cause instanceof SourceMediaFileChangedError ? cause.message : videoDownloadFailure(cause, action),
    };
  }
}

/**
 * One list item's download, from any media list. Returns the failure to show, if any. A storage
 * error arrives later, through report().
 */
export async function downloadMediaItem(
  item: MediaDownloadItem,
  getIdToken: MediaToken,
  web: boolean,
  report: ReportDownloadFailure,
): Promise<DownloadFailure[]> {
  if (item.surface === "video") {
    const failure = await saveSourceVideo(item.asset, getIdToken, web ? "download_web" : "download", report);
    return failure ? [failure] : [];
  }
  const { asset } = item;
  try {
    await downloadMediaAsset(asset, getIdToken, imageDownloadVariant(asset, web), undefined, () =>
      report({ name: asset.name, message: STORAGE_ERROR_MESSAGE }),
    );
    return [];
  } catch {
    return [{ name: item.asset.name, message: "Try again." }];
  }
}

/**
 * A selection's Download from any media list: originals, one after another, after start() shows
 * the multiple-downloads note. One prompt names every saved video credit in the set before
 * anything downloads; a credit the server reports differently still asks for that video.
 */
export async function downloadMediaSet(
  items: readonly MediaDownloadItem[],
  getIdToken: MediaToken,
  start: () => Promise<void>,
  report: ReportDownloadFailure,
) {
  const credited = items.flatMap(({ surface, asset }) =>
    surface === "video" && asset.credit?.trim() ? [`${asset.name}: ${asset.credit.trim()}`] : [],
  );
  if (
    credited.length &&
    !window.confirm(
      `${credited.length === 1 ? "This video requires an on-screen credit" : "These videos require an on-screen credit"}:\n${credited.join("\n")}\n\nContinue with the downloads?`,
    )
  )
    return [];
  await start();
  const failed: DownloadFailure[] = [];
  for (const item of items) {
    if (item.surface === "video") {
      const failure = await saveSourceVideo(item.asset, getIdToken, "download", report, true);
      if (failure) failed.push(failure);
      continue;
    }
    // A built-in site image has no stored file to save; its own Download opens it instead.
    if (item.asset.source === "site_seed") {
      failed.push({
        name: item.asset.name,
        message: "Built-in site images open in a new tab. Use Download in its own menu.",
      });
      continue;
    }
    failed.push(...(await downloadMediaItem(item, getIdToken, false, report)));
  }
  return failed;
}

import { cmsCreateMediaDownload, cmsGetVoiceoverAudioResponse, type MediaAssetSummary } from "./functions";
import type { SourceMediaAssetSummary } from "./source-media";
import { createVersionedSourceMediaRead } from "./source-media-read";
import { originalAccessMessage } from "./video-original";

// One download action per media type. The item view's Download menu and each list item's menu
// call the same function, so both save the same file under the same name, after the same
// credit prompt.

export type MediaToken = () => Promise<string>;
export type ImageDownloadVariant = "original" | "web";
export type VideoDownloadAction = "download" | "download_web";

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

export async function privateAudio(asset: MediaAssetSummary, getIdToken: MediaToken, signal?: AbortSignal) {
  const response = await cmsGetVoiceoverAudioResponse(await getIdToken(), { schemaVersion: 1, assetId: asset.id }, signal);
  const size = Number(response.headers.get("content-length"));
  if (response.headers.get("content-type")?.split(";")[0] !== "audio/wav" ||
      !Number.isSafeInteger(size) || size < 1 || size > MAX_AUDIO_BYTES) {
    void response.body?.cancel();
    throw new Error("The audio response is invalid.");
  }
  const blob = await response.blob();
  if (blob.size !== size) throw new Error("The audio response is incomplete.");
  return blob;
}

export function saveFile(url: string, fileName: string, newTab = false) {
  const link = document.createElement("a");
  link.href = url;
  link.rel = "noreferrer";
  if (newTab) link.target = "_blank";
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
}

/** Images with a kept original also offer the smaller web copy. */
export function hasImageWebCopy(asset: MediaAssetSummary) {
  return asset.kind === "image" && asset.source !== "site_seed" && asset.source !== "voiceover" && Boolean(asset.originalAvailable);
}

/** A video offers its web copy once the viewing copy is ready. */
export function hasVideoWebCopy(asset: SourceMediaAssetSummary) {
  return asset.viewingCopy?.state === "ready";
}

/** The list menu's download entries for one item: the original, plus the web copy where one exists. */
export function mediaTileDownload(item: { surface: "video"; asset: SourceMediaAssetSummary } | { surface?: "images"; asset: MediaAssetSummary }) {
  return { webCopy: item.surface === "video" ? hasVideoWebCopy(item.asset) : hasImageWebCopy(item.asset) };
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
) {
  if (asset.source === "site_seed") {
    saveFile(asset.url, asset.originalName, true);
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
  if (isCurrent()) saveFile(result.url, result.fileName);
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
  { isCurrent = () => true, onStart }: { isCurrent?: () => boolean; onStart?: () => void } = {},
): Promise<"saved" | "cancelled" | "expired" | "stale"> {
  let acknowledgedCredit = asset.credit?.trim();
  if (acknowledgedCredit && !window.confirm(
    "This video requires an on-screen credit. Check the Credit field for details.\n\nContinue with the download?",
  )) return "cancelled";
  onStart?.();
  for (let attempt = 0; attempt < 2; attempt++) {
    const requestedAt = Date.now();
    const token = await getIdToken();
    if (!isCurrent()) return "stale";
    const result = await createVersionedSourceMediaRead(token, asset, action);
    if (!isCurrent()) return "stale";
    const currentCredit = result.credit?.trim();
    if (currentCredit && currentCredit !== acknowledgedCredit && !window.confirm(
      `This video requires an on-screen credit: ${currentCredit}\n\nContinue with the download?`,
    )) return "cancelled";
    acknowledgedCredit = currentCredit;
    // Source links last five minutes. Use elapsed time to tolerate client clock skew.
    if (Date.now() - requestedAt >= 299_000) continue;
    saveFile(result.url, action === "download" ? asset.originalName : asset.originalName.replace(/\.[^.]*$/, "") + ".mp4");
    return "saved";
  }
  return "expired";
}

export function videoDownloadFailure(cause: unknown, action: VideoDownloadAction) {
  return originalAccessMessage(cause) ?? `${action === "download_web" ? "The web copy" : "The original file"} could not be downloaded. Try again.`;
}

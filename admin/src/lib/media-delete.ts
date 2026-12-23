import type { MediaUsageSummary } from "../components/media/DeleteMediaDialog";
import { reportClientError } from "./client-error-reports";
import { cmsListMediaUsage, HttpError } from "./functions";
import { mediaUsagePath } from "./media-usage-path";
import { listBinnedVideoUsage } from "./source-media";

// Shared steps for the one media delete dialog and its "moved to the recycle bin" notice (#1490).

function contentPlace(item: Parameters<typeof mediaUsagePath>[0] & { inRecycleBin?: true }) {
  const path = mediaUsagePath(item);
  return { ...(path ? { path } : {}), ...(item.inRecycleBin ? { inRecycleBin: true } : {}) };
}

async function allUsage(idToken: string, assetId: string, state: "published" | "working", signal: AbortSignal) {
  const first = await cmsListMediaUsage(idToken, assetId, state, 1, signal);
  const items = [...first.items];
  // The server reads at most 500 uses of one file, so the pages end.
  for (let page = 2; page <= first.pageCount; page += 1) {
    items.push(...(await cmsListMediaUsage(idToken, assetId, state, page, signal)).items);
  }
  return { items, hidden: first.hidden ?? 0 };
}

/** All published and working usage for an active image or audio file, published first. */
export async function readMediaUsage(
  idToken: string,
  assetId: string,
  signal: AbortSignal,
): Promise<MediaUsageSummary> {
  const [published, working] = await Promise.all([
    allUsage(idToken, assetId, "published", signal),
    allUsage(idToken, assetId, "working", signal),
  ]);
  const seen = new Map<string, MediaUsageSummary["posts"][number]>();
  const posts: MediaUsageSummary["posts"] = [];
  for (const [page, isPublished] of [
    [published, true],
    [working, false],
  ] as const) {
    for (const item of page.items) {
      const key = `${item.collection}/${item.documentId}`;
      const earlierFile = item.fileVersion === "earlier" ? (item.savedFileName ?? "") : undefined;
      const found = seen.get(key);
      if (found) {
        // The published row is listed first; the draft of the same content can hold the older save.
        found.earlierFile ??= earlierFile;
        continue;
      }
      const post = {
        title: item.title || "Untitled",
        published: isPublished,
        ...(earlierFile === undefined ? {} : { earlierFile }),
        ...contentPlace(item),
      };
      seen.set(key, post);
      posts.push(post);
    }
  }
  // The server counts content that is hidden in both lists only as published.
  const count = published.hidden + working.hidden;
  return { posts, more: false, ...(count ? { hidden: { count, published: published.hidden > 0 } } : {}) };
}

/**
 * Usage pages the delete dialog reads for a video. Each page scans up to 200 posts or pages, so
 * this covers 2,000 records; past that the dialog says "and more" and shows the general warning.
 */
export const VIDEO_USAGE_PAGES = 10;

/** The posts and pages that use a video, published first (#1490, piece 9c). */
export async function readVideoUsage(
  idToken: string,
  sourceId: string,
  assetId: string,
  signal: AbortSignal,
): Promise<MediaUsageSummary> {
  const found = new Map<string, MediaUsageSummary["posts"][number]>();
  let cursor: string | undefined;
  let more = false;
  for (let page = 0; ; page += 1) {
    if (page === VIDEO_USAGE_PAGES) {
      more = true;
      break;
    }
    const result = await listBinnedVideoUsage(idToken, sourceId, assetId, cursor, signal);
    for (const item of result.items) {
      const key = `${item.collection}/${item.documentId}`;
      const previous = found.get(key);
      found.set(key, {
        title: item.title || "Untitled",
        published: item.published || Boolean(previous?.published),
        ...contentPlace(item),
        ...(item.webCopy === "earlier" || previous?.earlierWebCopy ? { earlierWebCopy: true } : {}),
      });
    }
    if (result.incomplete) more = true;
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  const posts = [...found.values()];
  return { posts: [...posts.filter((post) => post.published), ...posts.filter((post) => !post.published)], more };
}

/** The dialog's error text for a failed delete. */
/**
 * The delete dialog's kind for a library asset. Documents have no recycle bin: the server keeps the
 * original for audit but cannot restore it, so their delete offers no Undo or bin.
 */
export function deleteKindFor(asset: { kind: string }): "image" | "audio" | "document" {
  return asset.kind === "audio" ? "audio" : asset.kind === "document" ? "document" : "image";
}

export function deleteFailureMessage(failure: unknown, item: "image" | "audio file" | "video" | "document"): string {
  // A photo or audio delete reports a version conflict as 412; its 409s are other refusals (still
  // in use, a replacement running) whose server text says what to do. A video's 409 is its
  // version conflict.
  const conflict =
    failure instanceof HttpError && (failure.status === 412 || (item === "video" && failure.status === 409));
  if (conflict) return `This ${item} changed. Reload it before deleting.`;
  if (failure instanceof HttpError && failure.status >= 400 && failure.status < 500) return failure.message;
  return "Could not confirm deletion. Try again to check its status.";
}

/** The notice after a video Undo, with the bin's notes about the original and viewing copy. */
export function videoRestoredMessage(
  name: string,
  {
    originalState,
    viewingCopyUnavailable,
  }: { originalState?: "archived" | "restoring"; viewingCopyUnavailable?: boolean },
): string {
  const original =
    originalState === "archived"
      ? " The original is archived. You can request it from the video details."
      : originalState === "restoring"
        ? " The archived original is still being retrieved."
        : "";
  const viewing = viewingCopyUnavailable ? " The viewing copy is unavailable because processing stopped." : "";
  return `${name} restored.${original}${viewing}`;
}

/**
 * A failed usage read leaves the dialog with only its general text (coordinator ruling on #1490):
 * staff see no "could not check" line, so the failure goes to the client error reports instead.
 */
export function logDeleteUsageError(
  error: unknown,
  path: "cmsListMediaUsage" | "cmsSourceVideoBin" = "cmsListMediaUsage",
): void {
  if (error instanceof DOMException && error.name === "AbortError") return;
  reportClientError({
    kind: "request_failed",
    message: "Boardwalk could not read media usage",
    error,
    ...(error instanceof HttpError ? { status: error.status } : {}),
    path,
  });
}

export function logVideoDeleteUsageError(error: unknown): void {
  logDeleteUsageError(error, "cmsSourceVideoBin");
}

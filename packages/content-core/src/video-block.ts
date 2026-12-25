import { escapeHtml } from "./safe-href.ts";
import { CMS_MEDIA_ORIGIN, cmsMediaOrigin, isCmsMediaUrl } from "./media-origin.ts";

// The video block (#2751) plays the 1080p web copy of a video-library item. Staff pick
// the item; the server owns `public`. Publishing copies the exact web MP4 and poster
// versions to R2 under cms-media/video/ and stamps their URLs into the published
// snapshot only. A working draft never carries `public`, so a video is public only
// while published content uses it.
//
// Approved captions are a WebVTT file beside the MP4. A browser refuses a caption file of another
// site, and the media host allows no other site, so readers get the file at /captions/ on this
// site (workers/src/public-captions.ts). `public` keeps the stored address, which withdrawal deletes.

export const VIDEO_BLOCK_SOURCE_ID = "video-library";
export const VIDEO_PUBLIC_PREFIX = `${CMS_MEDIA_ORIGIN}/cms-media/video/`;
export const VIDEO_BLOCK_LIMITS = Object.freeze({
  assetId: 200,
  title: 200,
  caption: 600,
  url: 2000,
});

/** The languages a transcript can have, each with its own name for the captions menu. */
export const CAPTION_LANGUAGES = { "en-US": "English", "es-US": "Español" } as const;

export interface PublicVideoCaptions {
  /** The stored WebVTT file. Each approval has its own address. */
  url: string;
  language: keyof typeof CAPTION_LANGUAGES;
}

export interface PublicVideoData {
  url: string;
  posterUrl: string;
  width: number;
  height: number;
  mimeType: "video/mp4";
  /** Whole seconds. Absent when the viewing copy states no run time, and in older snapshots (#1197). */
  durationSeconds?: number;
  /** Approved captions, one file for each language. Absent when there are none. */
  captions?: PublicVideoCaptions[];
}

export interface VideoBlockData {
  sourceId: typeof VIDEO_BLOCK_SOURCE_ID;
  assetId: string;
  title: string;
  caption?: string;
  /** Server-owned. Present only in a published snapshot. */
  public?: PublicVideoData;
}

const DATA_FIELDS = new Set(["sourceId", "assetId", "title", "caption", "public"]);
export const PUBLIC_VIDEO_FIELDS = [
  "url",
  "posterUrl",
  "width",
  "height",
  "mimeType",
  "durationSeconds",
  "captions",
] as const;
const PUBLIC_FIELDS: ReadonlySet<string> = new Set(PUBLIC_VIDEO_FIELDS);

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

/** An exact object URL on a media origin admitted by this build. */
export function isPublicVideoUrl(value: unknown, extension: "mp4" | "jpg" | "vtt"): value is string {
  if (!boundedString(value, VIDEO_BLOCK_LIMITS.url)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.href === value &&
    isCmsMediaUrl(url) &&
    /^\/cms-media\/video\/[A-Za-z0-9_-]+\/[a-f0-9]{64}\.(mp4|jpg|vtt)$/.test(url.pathname) &&
    url.pathname.endsWith(`.${extension}`)
  );
}

const CAPTIONS_FILE = /^\/captions\/([a-z0-9.-]+)\/([A-Za-z0-9_-]{1,128}\/[a-f0-9]{64}\.vtt)$/;

/** The address where a reader's player gets a stored caption file. It names the media host, because the
 * development site also shows videos from the production host. */
function captionsPath(stored: string): string {
  const url = new URL(stored);
  return `/captions/${url.host}/${url.pathname.slice("/cms-media/video/".length)}`;
}

/** The stored file of a captions address on the site of this environment, or null for any other address. */
export function captionsSource(pathname: string, environment: string | undefined): string | null {
  const [, host, file] = CAPTIONS_FILE.exec(pathname) ?? [];
  const origin = `https://${host}`;
  return file && [cmsMediaOrigin(environment), cmsMediaOrigin("production")].includes(origin)
    ? `${origin}/cms-media/video/${file}`
    : null;
}

function isPublicCaptions(value: unknown): value is PublicVideoCaptions[] {
  if (!Array.isArray(value) || !value.length) return false;
  return (
    new Set(value.map((item) => plainObject(item) && item.language)).size === value.length &&
    value.every(
      (item) =>
        plainObject(item) &&
        Object.keys(item).length === 2 &&
        isPublicVideoUrl(item.url, "vtt") &&
        typeof item.language === "string" &&
        Object.hasOwn(CAPTION_LANGUAGES, item.language),
    )
  );
}

/** Every stored file of a public video. A withdrawal deletes all of them. */
export function publicVideoUrls(media: PublicVideoData): string[] {
  return [media.url, media.posterUrl, ...(media.captions ?? []).map(({ url }) => url)];
}

export function isPublicVideoData(value: unknown): value is PublicVideoData {
  if (!plainObject(value) || !Object.keys(value).every((key) => PUBLIC_FIELDS.has(key))) return false;
  return (
    isPublicVideoUrl(value.url, "mp4") &&
    isPublicVideoUrl(value.posterUrl, "jpg") &&
    Number.isSafeInteger(value.width) &&
    (value.width as number) > 0 &&
    Number.isSafeInteger(value.height) &&
    (value.height as number) > 0 &&
    value.mimeType === "video/mp4" &&
    (value.durationSeconds === undefined ||
      (Number.isSafeInteger(value.durationSeconds) && (value.durationSeconds as number) > 0)) &&
    (value.captions === undefined || isPublicCaptions(value.captions))
  );
}

/**
 * Shape check. A draft may hold an empty pick; a publishable block needs an item and
 * a title. `public` is accepted only in a well-formed server shape.
 */
export function isVideoBlockData(value: unknown, publishable = true): value is VideoBlockData {
  if (!plainObject(value) || !Object.keys(value).every((key) => DATA_FIELDS.has(key))) return false;
  if (value.sourceId !== VIDEO_BLOCK_SOURCE_ID) return false;
  if (!boundedString(value.assetId, VIDEO_BLOCK_LIMITS.assetId)) return false;
  if (!boundedString(value.title, VIDEO_BLOCK_LIMITS.title)) return false;
  if (value.caption !== undefined && !boundedString(value.caption, VIDEO_BLOCK_LIMITS.caption)) return false;
  if (value.public !== undefined && !isPublicVideoData(value.public)) return false;
  if (publishable && (!value.assetId.trim() || !value.title.trim())) return false;
  return true;
}

/** Video selections in one block, in reading order. Callers apply layout visibility. */
export function blockVideoSelections(block: unknown): Record<string, unknown>[] {
  if (!plainObject(block) || !plainObject(block.data)) return [];
  if (block.type === "video") return [block.data];
  if (block.type !== "scroll_story" || !Array.isArray(block.data.steps)) return [];
  return block.data.steps.flatMap((step) =>
    plainObject(step) && typeof step.text === "string" && step.text.trim() && plainObject(step.video)
      ? [step.video]
      : [],
  );
}

export function mapBlockVideoData<T>(block: T, map: (data: Record<string, unknown>) => Record<string, unknown>): T {
  if (!plainObject(block) || !plainObject(block.data)) return block;
  if (block.type === "video") {
    const data = map(block.data);
    return data === block.data ? block : { ...block, data };
  }
  if (block.type !== "scroll_story" || !Array.isArray(block.data.steps)) return block;
  let changed = false;
  const steps = block.data.steps.map((step) => {
    if (!plainObject(step) || !plainObject(step.video)) return step;
    const video = map(step.video);
    if (video === step.video) return step;
    changed = true;
    return { ...step, video };
  });
  return changed ? { ...block, data: { ...block.data, steps } } : block;
}

/**
 * True when the page plays a video: a video block that carries `public`, the same
 * condition `renderVideoBlock` uses. Publishing stamps `public` only on visible
 * blocks, so a hidden video does not turn off analytics. Any `public` value counts,
 * so a page that renders a player is never missed (VPPA).
 */
export function containsVideo(blocks: unknown): boolean {
  return (
    Array.isArray(blocks) && blocks.some((block) => blockVideoSelections(block).some((data) => Boolean(data.public)))
  );
}

/** The block list without any client-supplied `public` on video blocks. */
export function withoutPublicVideoData<T>(blocks: T): T {
  if (!Array.isArray(blocks)) return blocks;
  return blocks.map((block) =>
    mapBlockVideoData(block, (data) => {
      if (!("public" in data)) return data;
      const { public: _ignored, ...authored } = data;
      return authored;
    }),
  ) as T;
}

export interface RenderVideoBlockOptions {
  /**
   * Private draft previews only. A block without a published copy renders a
   * placeholder that holds the player's space; public output renders nothing.
   */
  placeholder?: boolean;
}

/** Public markup. A block without a published copy renders nothing. */
export function renderVideoBlock(data: VideoBlockData, options: RenderVideoBlockOptions = {}): string {
  const media = data.public;
  const title = escapeHtml(data.title);
  const caption = data.caption?.trim()
    ? `<figcaption class="cms-video__caption">${escapeHtml(data.caption.trim())}</figcaption>`
    : "";
  if (!media) {
    if (!options.placeholder) return "";
    return (
      `<figure class="cms-video cms-video--pending">` +
      `<div class="cms-video__placeholder">` +
      `<span class="cms-video__placeholder-title">${title}</span>` +
      `<span class="cms-video__placeholder-note">Video appears after publishing</span>` +
      `</div>${caption}</figure>`
    );
  }
  // The reader turns captions on in the player. A preview is on another address, which has no caption files.
  const tracks = options.placeholder
    ? ""
    : (media.captions ?? [])
        .map(
          ({ url, language }) =>
            `<track kind="captions" src="${escapeHtml(captionsPath(url))}" srclang="${language}" label="${CAPTION_LANGUAGES[language]}">`,
        )
        .join("");
  return (
    `<figure class="cms-video">` +
    `<video class="cms-video__player" controls preload="none" playsinline` +
    ` poster="${escapeHtml(media.posterUrl)}" width="${media.width}" height="${media.height}"` +
    ` title="${title}" aria-label="${title}">` +
    `<source src="${escapeHtml(media.url)}" type="video/mp4">${tracks}` +
    `</video>${caption}</figure>`
  );
}

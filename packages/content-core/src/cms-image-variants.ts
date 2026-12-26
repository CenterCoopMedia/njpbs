import { escapeHtml } from "./safe-href.ts";
import { isCmsMediaUrl } from "./media-origin.ts";
import { spotlightCardThumbnail, spotlightCopyImageUrl } from "./spotlight-image.mjs";

export interface CmsImageThumbnail {
  url: string;
  width: number;
  height: number;
}
/** PBS's picture host makes a copy of any width and caches it for a year. `640x` keeps the picture's shape. */
const PBS_ART_WIDTHS = [320, 480, 640, 768, 960, 1280, 1600];

export function pbsArtAtWidth(url: string, width: number): string {
  const image = new URL(url);
  image.search = `?format=webp&resize=${width}x`;
  return image.href;
}

/** The small copies of a PBS picture. `src` stays the full file, which the page loads when a copy fails. */
function pbsArtSrcset(url: unknown): string | undefined {
  if (typeof url !== "string" || !/^https:\/\/image\.pbs\.org\/[^\s?#,]+$/.test(url)) return undefined;
  return PBS_ART_WIDTHS.map((width) => `${pbsArtAtWidth(url, width)} ${width}w`).join(", ");
}

interface ImageInput {
  url?: unknown;
  width?: unknown;
  height?: unknown;
  mimeType?: unknown;
  animated?: unknown;
  thumbnails?: unknown;
}

/** Only recorded derivatives of this immutable public original may be advertised. */
export function cmsImageThumbnails(image: ImageInput): CmsImageThumbnail[] {
  if (
    typeof image.url !== "string" ||
    image.mimeType === "image/gif" ||
    image.animated === true ||
    !Array.isArray(image.thumbnails) ||
    !Number.isSafeInteger(image.width) ||
    Number(image.width) < 1 ||
    !Number.isSafeInteger(image.height) ||
    Number(image.height) < 1
  )
    return [];
  if (spotlightCopyImageUrl(image.url)) {
    const thumbnail = spotlightCardThumbnail(image.url, image.width, image.height, image.thumbnails[0]);
    return thumbnail ? [thumbnail] : [];
  }
  let original: URL;
  try {
    original = new URL(image.url);
  } catch {
    return [];
  }
  const match = /^(\/cms-media\/[a-z0-9]+(?:-[a-z0-9]+)*\/[A-Za-z0-9_-]+\/)([a-f0-9]{64})\.(?:jpg|png|webp|avif)$/.exec(
    original.pathname,
  );
  if (!isCmsMediaUrl(original) || !match) return [];
  const sourceWidth = Number(image.width);
  const widths = sourceWidth < 480 ? [sourceWidth] : [480, 960, 1600].filter((width) => width <= sourceWidth);
  const output = new Map<number, CmsImageThumbnail>();
  for (const item of image.thumbnails.slice(0, 3)) {
    if (!item || typeof item !== "object") continue;
    const { url, width, height } = item as CmsImageThumbnail;
    if (
      !Number.isSafeInteger(width) ||
      !widths.includes(width) ||
      !Number.isSafeInteger(height) ||
      height < 1 ||
      Math.abs(height - (Number(image.height) * width) / Number(image.width)) > 1 ||
      url !== `${original.origin}${match[1]}thumbs/${match[2]}-w${width}.webp`
    )
      continue;
    output.set(width, { url, width, height });
  }
  return [...output.values()].sort((a, b) => a.width - b.width);
}

export function cmsImageSources(image: ImageInput, sizes: string): { srcset?: string; sizes?: string } {
  const pbsArt = pbsArtSrcset(image.url);
  if (pbsArt) return { srcset: pbsArt, sizes };
  const thumbnails = cmsImageThumbnails(image);
  if (!thumbnails.length) return {};
  const candidates = thumbnails.map((item) => `${item.url} ${item.width}w`);
  const originalWidth = Number(image.width);
  if (originalWidth > thumbnails[thumbnails.length - 1].width) {
    candidates.push(`${image.url} ${originalWidth}w`);
  }
  return { srcset: candidates.join(", "), sizes };
}

export function cmsImageSourceAttributes(image: ImageInput, sizes: string): string {
  const sources = cmsImageSources(image, sizes);
  return sources.srcset ? ` srcset="${escapeHtml(sources.srcset)}" sizes="${escapeHtml(sizes)}"` : "";
}

/** The largest place where a page shows a photo, under one media condition. The last frame has none. */
export interface ImageFrame {
  media?: string;
  /** A CSS length, such as "22rem" or "calc(100vw - 2rem)". */
  width: string;
  /** Pixels. A frame that crops a wide photo to its height shows a part of a much wider picture. */
  height?: number;
}

function frameSizes(image: ImageInput, frames: readonly ImageFrame[]): string {
  const ratio = Number(image.width) / Number(image.height);
  return frames
    .map(({ media, width, height }) => {
      const shown = height ? `max(${width}, ${Math.ceil(height * ratio)}px)` : width;
      return media ? `${media} ${shown}` : shown;
    })
    .join(", ");
}

/** The image attributes of a card, tile, portrait or backdrop. They name the recorded small files.
 * They name the original only when it is under 960 px wide or has no small file. Every such image on a
 * public page uses this function, so a card cannot load a 6000 px photo (#2241). */
export function cardImage(
  image: ImageInput & { url: string; width: number; height: number },
  frames: readonly ImageFrame[],
): { src: string; srcset?: string; sizes?: string; width: number; height: number } {
  const { url, width, height } = image;
  const pbsArt = pbsArtSrcset(url);
  if (pbsArt) return { src: url, srcset: pbsArt, sizes: frameSizes(image, frames), width, height };
  const thumbnails = cmsImageThumbnails(image);
  if (!thumbnails.length) return { src: url, width, height };
  const files = thumbnails.map((item) => ({ url: item.url, width: item.width }));
  if (width < 960 && width > files[files.length - 1].width) files.push({ url, width });
  return {
    src: (files.filter((file) => file.width <= 960).pop() ?? files[0]).url,
    srcset: files.map((file) => `${file.url} ${file.width}w`).join(", "),
    sizes: frameSizes(image, frames),
    width,
    height,
  };
}

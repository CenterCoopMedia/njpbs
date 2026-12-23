import { cmsImageThumbnails } from "./cms-image-variants.ts";
import type { StandardHomepageBannerArtwork } from "./cms-settings.ts";
import { resolveNjDecidesImage } from "./nj-decides-brand.ts";

export interface HomepageBannerArtwork {
  assetId: string;
  url: string;
  width: number;
  height: number;
  alt: string;
}

/** The artwork a banner shows, or nothing when its image is not available. The banner text never depends on it. */
export function homepageBannerArtwork(
  { artworkAssetId, artworkAlt, artworkAltDecorative }: StandardHomepageBannerArtwork,
  assets: ReadonlyMap<string, unknown>,
): HomepageBannerArtwork | undefined {
  if (!artworkAssetId) return undefined;
  const asset = assets.get(artworkAssetId);
  const image = resolveNjDecidesImage(asset);
  if (!image) return undefined;
  // The banner shows artwork at most 160 pixels wide, so the smallest stored copy is enough.
  const { url, width, height } = cmsImageThumbnails(asset as object)[0] ?? image;
  return { assetId: artworkAssetId, url, width, height, alt: artworkAltDecorative ? "" : (artworkAlt ?? "").trim() };
}

export function isHomepageBannerArtwork(value: unknown): value is HomepageBannerArtwork {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    Object.keys(row).length === 5 &&
    typeof row.assetId === "string" &&
    row.assetId !== "" &&
    typeof row.alt === "string" &&
    resolveNjDecidesImage({ ...row, mimeType: "image/webp" }) !== undefined
  );
}

import { cmsImageThumbnails } from "./cms-image-variants.ts";
import {
  DEFAULT_STANDARD_HOMEPAGE_BANNER_COLORS,
  contrastRatio,
  type StandardHomepageBannerArtwork,
  type StandardHomepageBannerColors,
} from "./cms-settings.ts";
import { resolveNjDecidesImage } from "./nj-decides-brand.ts";

export interface HomepageBannerArtwork {
  /** The image in Media. The built-in NJ PBS logo has none. */
  assetId?: string;
  url: string;
  width: number;
  height: number;
  alt: string;
}

/**
 * The official NJ PBS logo files. Both have a transparent background: the white
 * one is for dark backgrounds, the navy and blue one for light backgrounds.
 */
export const NJ_PBS_LOGO = {
  white: { url: "/brand/njpbs-horizontal-white.svg", width: 785, height: 215, alt: "NJ PBS" },
  color: { url: "/brand/njpbs-horizontal-color.png", width: 640, height: 177, alt: "NJ PBS" },
} as const;

/** The logo that is easier to see on the background. The PBS blue is the fainter color of the color logo on white. */
export function njPbsLogoFor(backgroundColor: string) {
  const color = Math.min(contrastRatio("#0a145a", backgroundColor), contrastRatio("#2638c4", backgroundColor));
  return color > contrastRatio("#ffffff", backgroundColor) ? NJ_PBS_LOGO.color : NJ_PBS_LOGO.white;
}

/** The artwork a banner shows, or nothing when its image is not available. The banner text never depends on it. */
export function homepageBannerArtwork(
  {
    artworkAssetId,
    artworkAlt,
    artworkAltDecorative,
    artworkNjPbsLogo,
    backgroundColor,
  }: StandardHomepageBannerArtwork & Partial<StandardHomepageBannerColors>,
  assets: ReadonlyMap<string, unknown>,
): HomepageBannerArtwork | undefined {
  if (artworkNjPbsLogo) {
    return { ...njPbsLogoFor(backgroundColor || DEFAULT_STANDARD_HOMEPAGE_BANNER_COLORS.backgroundColor) };
  }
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
  if (row.assetId === undefined) {
    return Object.values(NJ_PBS_LOGO).some(
      (logo) =>
        Object.keys(row).length === 4 &&
        (Object.keys(logo) as (keyof typeof logo)[]).every((field) => row[field] === logo[field]),
    );
  }
  return (
    Object.keys(row).length === 5 &&
    typeof row.assetId === "string" &&
    row.assetId !== "" &&
    typeof row.alt === "string" &&
    resolveNjDecidesImage({ ...row, mimeType: "image/webp" }) !== undefined
  );
}

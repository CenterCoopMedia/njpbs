import { resolveNjDecidesImage } from "../../../packages/content-core/src/nj-decides-brand.ts";
import {
  UNDERWRITING_CREATIVE_SIZES, UNDERWRITING_OPTIONAL_CREATIVES, UNDERWRITING_SPOT_CREATIVES, selectUnderwriting,
  type UnderwritingCreativeSize, type UnderwritingSite, type UnderwritingSpot,
} from "../../../packages/content-core/src/public-underwriting.ts";
import type { UnderwritingBuildData } from "./underwriting-settings.ts";

export interface UnderwritingImage { url: string; width: number; height: number; alt: string }
export interface UnderwritingPlacement {
  label: string;
  labelHref?: string;
  href: string;
  startsAt: string;
  endsAt: string;
  images: Partial<Record<UnderwritingCreativeSize, UnderwritingImage>>;
}

/** One booking for one spot, or null when none is live or an image is unavailable. */
export function underwritingPlacement(data: UnderwritingBuildData | undefined, spot: UnderwritingSpot,
  { site, tags = [], now = Date.now() }: { site: UnderwritingSite; tags?: readonly string[]; now?: number }): UnderwritingPlacement | null {
  if (!data) return null;
  const item = selectUnderwriting(data.items, { spot, site, tags, now });
  if (!item) return null;
  const resolve = (size: UnderwritingCreativeSize): UnderwritingImage | undefined => {
    const creative = item.creatives[size];
    const image = creative ? resolveNjDecidesImage(data.assets[creative.assetId]) : undefined;
    const { width, height } = UNDERWRITING_CREATIVE_SIZES[size];
    return creative && image && image.width * height === image.height * width ? { url: image.url, width, height, alt: creative.alt } : undefined;
  };
  const images: UnderwritingPlacement["images"] = {};
  for (const size of UNDERWRITING_SPOT_CREATIVES[spot]) {
    const image = resolve(size);
    if (!image) return null;
    images[size] = image;
  }
  for (const size of UNDERWRITING_OPTIONAL_CREATIVES[spot]) {
    const image = resolve(size);
    if (image) images[size] = image;
  }
  return { label: data.label, ...(data.labelHref ? { labelHref: data.labelHref } : {}), href: item.href,
    startsAt: item.startsAt, endsAt: item.endsAt, images };
}

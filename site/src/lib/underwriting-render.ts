import { resolveNjDecidesImage } from "../../../packages/content-core/src/nj-decides-brand.ts";
import {
  UNDERWRITING_CREATIVE_SIZES,
  UNDERWRITING_OPTIONAL_CREATIVES,
  UNDERWRITING_SPOT_CREATIVES,
  underwritingSchedule,
  type UnderwritingCreativeSize,
  type UnderwritingSite,
  type UnderwritingSpot,
} from "../../../packages/content-core/src/public-underwriting.ts";
import type { UnderwritingBuildData } from "./underwriting-settings.ts";

export interface UnderwritingImage {
  url: string;
  width: number;
  height: number;
  alt: string;
}
export interface UnderwritingPlacement {
  id: string;
  spot: UnderwritingSpot;
  site: UnderwritingSite;
  label: string;
  labelHref?: string;
  href: string;
  startsAt: string;
  endsAt: string;
  /** False for a later booking the browser reveals at its start. */
  live: boolean;
  images: Partial<Record<UnderwritingCreativeSize, UnderwritingImage>>;
}

/**
 * The bookings for one spot that this render must carry, oldest first. A booking
 * whose required image is unavailable is left out; `live` marks the one showing now.
 */
export function underwritingPlacements(
  data: UnderwritingBuildData | undefined,
  spot: UnderwritingSpot,
  { site, tags = [], now = Date.now() }: { site: UnderwritingSite; tags?: readonly string[]; now?: number },
): UnderwritingPlacement[] {
  if (!data) return [];
  return underwritingSchedule(data.items, { spot, site, tags, now }).flatMap((item) => {
    const resolve = (size: UnderwritingCreativeSize): UnderwritingImage | undefined => {
      const creative = item.creatives[size];
      const image = creative ? resolveNjDecidesImage(data.assets[creative.assetId]) : undefined;
      const { width, height } = UNDERWRITING_CREATIVE_SIZES[size];
      return creative && image && image.width * height === image.height * width
        ? { url: image.url, width, height, alt: creative.alt }
        : undefined;
    };
    const images: UnderwritingPlacement["images"] = {};
    for (const size of UNDERWRITING_SPOT_CREATIVES[spot]) {
      const image = resolve(size);
      if (!image) return [];
      images[size] = image;
    }
    for (const size of UNDERWRITING_OPTIONAL_CREATIVES[spot]) {
      const image = resolve(size);
      if (image) images[size] = image;
    }
    return [
      {
        id: item.id,
        spot,
        site,
        label: data.label,
        ...(data.labelHref ? { labelHref: data.labelHref } : {}),
        href: item.href,
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        live: Date.parse(item.startsAt) <= now,
        images,
      },
    ];
  });
}

export interface UnderwritingSlotProps {
  readonly placements: readonly UnderwritingPlacement[];
  readonly variant: "banner" | "rail" | "inline";
  /** Load every image lazily, for a slot that starts out of view or hidden. */
  readonly lazy?: boolean;
}
/**
 * UnderwritingSlot's typed props, with the image links each booking shows: the
 * spot's image and, on a banner, the phone image. The component's frontmatter
 * holds no TypeScript syntax, so the types live here.
 */
export function underwritingSlot(props: Record<string, unknown>) {
  const { placements, variant, lazy = false } = props as unknown as UnderwritingSlotProps;
  return {
    variant,
    lazy,
    placements: placements.flatMap((placement) => {
      const image = variant === "banner" ? placement.images.billboard : placement.images.rectangle;
      const phone = variant === "banner" ? placement.images.mobile : undefined;
      if (!image) return [];
      const links = phone
        ? [
            { image, className: "underwriting__link--wide" },
            { image: phone, className: "underwriting__link--phone" },
          ]
        : [{ image, className: "" }];
      return [{ ...placement, phone: Boolean(phone), links }];
    }),
  };
}

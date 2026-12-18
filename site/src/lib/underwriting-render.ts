import { resolveNjDecidesImage } from "../../../packages/content-core/src/nj-decides-brand.ts";
import {
  UNDERWRITING_CREATIVE_SIZES,
  UNDERWRITING_OPTIONAL_CREATIVES,
  splitBlocksAtParagraphs,
  underwritingAfterParagraph,
  underwritingSchedule,
  underwritingSpotCreatives,
  type UnderwritingCreativeSize,
  type UnderwritingSite,
  type UnderwritingSpot,
} from "../../../packages/content-core/src/public-underwriting.ts";
import type { PageBlock } from "../../../packages/content-core/src/content-model.ts";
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
  /** The booking's own label, or the site-wide one. */
  label: string;
  labelHref?: string;
  advertiser: string;
  credit?: string;
  href: string;
  /** The in-article creative and the paragraph it follows. */
  inArticleSize: UnderwritingCreativeSize;
  afterParagraph: number;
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
    for (const size of underwritingSpotCreatives(item, spot)) {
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
        label: item.label ?? data.label,
        ...(data.labelHref ? { labelHref: data.labelHref } : {}),
        advertiser: item.advertiser,
        ...(item.credit ? { credit: item.credit } : {}),
        href: item.href,
        inArticleSize: item.inArticleSize ?? "rectangle",
        afterParagraph: underwritingAfterParagraph(item),
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        live: Date.parse(item.startsAt) <= now,
        images,
      },
    ];
  });
}

/**
 * The story body split for its in-article bookings: each slot sits after the
 * paragraph its bookings name. A booking whose paragraph the story does not
 * reach has no slot on this page.
 */
export function placeInArticleUnderwriting(
  blocks: readonly PageBlock[],
  placements: readonly UnderwritingPlacement[],
): { blocks: PageBlock[]; slots: { at: number; placements: UnderwritingPlacement[] }[] } {
  if (!placements.length) return { blocks: [...blocks], slots: [] };
  const split = splitBlocksAtParagraphs(
    blocks,
    placements.map((placement) => placement.afterParagraph),
  );
  return {
    blocks: split.blocks,
    slots: split.inserts.map(({ at, paragraph }) => ({
      at,
      placements: placements.filter((placement) => placement.afterParagraph === paragraph),
    })),
  };
}

/** The story's blocks cut at each slot, for templates that render the pieces in turn. */
export function inArticleSegments(
  blocks: readonly PageBlock[],
  slots: readonly { at: number; placements: UnderwritingPlacement[] }[],
): { start: number; blocks: PageBlock[]; after: UnderwritingPlacement[] }[] {
  const cuts = [0, ...slots.map((slot) => slot.at), blocks.length];
  return cuts.slice(0, -1).map((start, index) => ({
    start,
    blocks: blocks.slice(start, cuts[index + 1]),
    after: slots[index]?.placements ?? [],
  }));
}

export interface UnderwritingSlotProps {
  readonly placements: readonly UnderwritingPlacement[];
  readonly variant: "banner" | "rail" | "inline" | "in-article";
  /** Load every image lazily, for a slot that starts out of view or hidden. */
  readonly lazy?: boolean;
}
/**
 * UnderwritingSlot's typed props, with the image links each booking shows: the
 * spot's image and, on a banner, the phone image. The in-article module shows
 * the size its booking chose. The component's frontmatter holds no TypeScript
 * syntax, so the types live here.
 */
export function underwritingSlot(props: Record<string, unknown>) {
  const { placements, variant, lazy = false } = props as unknown as UnderwritingSlotProps;
  return {
    variant,
    lazy,
    placements: placements.flatMap((placement) => {
      const size: UnderwritingCreativeSize =
        variant === "banner" ? "billboard" : variant === "in-article" ? placement.inArticleSize : "rectangle";
      const image = placement.images[size];
      const phone = variant === "banner" ? placement.images.mobile : undefined;
      if (!image) return [];
      const links = phone
        ? [
            { image, className: "underwriting__link--wide" },
            { image: phone, className: "underwriting__link--phone" },
          ]
        : [{ image, className: "" }];
      return [{ ...placement, size, phone: Boolean(phone), links }];
    }),
  };
}

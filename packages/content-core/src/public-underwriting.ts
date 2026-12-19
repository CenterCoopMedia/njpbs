import { visibleLayoutBlocks } from "./content-layout.ts";
import { isTextParagraph, type PageBlock } from "./content-model.ts";
import { safeHref } from "./safe-href.ts";

// Direct-sold underwriting placements. One published settings document holds
// every booking; the public renderers pick at most one booking per spot.
export const MAX_UNDERWRITING_ITEMS = 50;
export const MAX_UNDERWRITING_EXCLUDED_TAGS = 20;
// Saving refuses a settings document that uses more than 100 media assets
// (functions/lib/media-usage.js), so the bookings say so first.
export const MAX_UNDERWRITING_CREATIVE_ASSETS = 100;
// The in-article module follows this paragraph unless a booking names another.
export const UNDERWRITING_IN_ARTICLE_AFTER_PARAGRAPH = 3;
export const MAX_UNDERWRITING_IN_ARTICLE_PARAGRAPH = 20;
// Per-booking text shown with the creative. The label matches the site-wide
// label's limit; the credit is one broadcast-style line ("NJEA, representing
// 200,000 educators").
export const MAX_UNDERWRITING_LABEL_BYTES = 40;
export const MAX_UNDERWRITING_CREDIT_BYTES = 160;
export const UNDERWRITING_SPOTS = ["banner", "rail", "in-article"] as const;
export const UNDERWRITING_SITES = ["njpbs", "spotlight"] as const;
// The rate guide asks for one static creative per flight, so each spot needs
// one image and scales it. The banner may add a phone image. The in-article
// module takes any of the three sizes, chosen per booking; the 300x250
// rectangle is the default so one creative serves both rail and mid-article.
export const UNDERWRITING_CREATIVE_SIZES = Object.freeze({
  billboard: Object.freeze({ width: 970, height: 250 }),
  mobile: Object.freeze({ width: 320, height: 100 }),
  rectangle: Object.freeze({ width: 300, height: 250 }),
});
export const UNDERWRITING_SPOT_CREATIVES = Object.freeze({
  banner: Object.freeze(["billboard"] as const),
  rail: Object.freeze(["rectangle"] as const),
  "in-article": Object.freeze(["rectangle"] as const),
});
export const UNDERWRITING_OPTIONAL_CREATIVES = Object.freeze({
  banner: Object.freeze(["mobile"] as const),
  rail: Object.freeze([] as const),
  "in-article": Object.freeze([] as const),
});

export type UnderwritingSpot = (typeof UNDERWRITING_SPOTS)[number];
export type UnderwritingSite = (typeof UNDERWRITING_SITES)[number];
export type UnderwritingCreativeSize = keyof typeof UNDERWRITING_CREATIVE_SIZES;
export interface UnderwritingCreative {
  readonly assetId: string;
  readonly alt: string;
}
export interface UnderwritingItem {
  readonly id: string;
  readonly advertiser: string;
  readonly href: string;
  readonly spots: readonly UnderwritingSpot[];
  readonly sites: readonly UnderwritingSite[];
  readonly startsAt: string;
  readonly endsAt: string;
  readonly paused: boolean;
  readonly excludedTags: readonly string[];
  readonly creatives: Readonly<Partial<Record<UnderwritingCreativeSize, UnderwritingCreative>>>;
  /** Replaces the site-wide label on this booking's spots. */
  readonly label?: string;
  /** One plain-text line under the sponsor name. */
  readonly credit?: string;
  /** The creative the in-article module shows; the rectangle when absent. */
  readonly inArticleSize?: UnderwritingCreativeSize;
  /** The paragraph the in-article module follows; 3 when absent. */
  readonly inArticleAfterParagraph?: number;
}

/** The images a booking needs for one spot; the in-article size is the booking's choice. */
export function underwritingSpotCreatives(
  item: Pick<UnderwritingItem, "inArticleSize">,
  spot: UnderwritingSpot,
): readonly UnderwritingCreativeSize[] {
  return spot === "in-article" ? [item.inArticleSize ?? "rectangle"] : UNDERWRITING_SPOT_CREATIVES[spot];
}

export function underwritingAfterParagraph(item: Pick<UnderwritingItem, "inArticleAfterParagraph">): number {
  return item.inArticleAfterParagraph ?? UNDERWRITING_IN_ARTICLE_AFTER_PARAGRAPH;
}
export interface PublicUnderwritingSettingsValues {
  readonly label: string;
  /** Optional page that explains underwriting; the label links to it. */
  readonly labelHref?: string;
  /** Staff contact shown in Boardwalk only. */
  readonly contact?: string;
  readonly items: readonly UnderwritingItem[];
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const only = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const bytes = (value: string) => new TextEncoder().encode(value).length;
// eslint-disable-next-line no-control-regex -- Staff text must reject ASCII control characters.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const plainText = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value === value.trim() &&
  bytes(value) <= max &&
  !CONTROL_CHARACTERS.test(value);
const instant = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 64 &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const subset = (value: unknown, allowed: readonly string[]) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((item) => allowed.includes(item)) &&
  new Set(value).size === value.length;
const assetId = (value: unknown) =>
  typeof value === "string" && value.length > 0 && bytes(value) <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
const tagKey = (tag: string) => tag.trim().toLowerCase();

function httpsHref(value: unknown): value is string {
  if (typeof value !== "string" || bytes(value) > 2_048 || safeHref(value) !== value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Two live bookings may not share a spot on the same site at the same time. */
export function underwritingOverlap(items: readonly UnderwritingItem[]): string | null {
  for (let a = 0; a < items.length; a += 1) {
    for (let b = a + 1; b < items.length; b += 1) {
      const first = items[a];
      const second = items[b];
      if (first.paused || second.paused) continue;
      if (
        Date.parse(first.startsAt) >= Date.parse(second.endsAt) ||
        Date.parse(second.startsAt) >= Date.parse(first.endsAt)
      )
        continue;
      const spot = first.spots.find((value) => second.spots.includes(value));
      const site = first.sites.find((value) => second.sites.includes(value));
      if (spot && site)
        return `${first.advertiser} and ${second.advertiser} overlap in the ${spot} spot on ${site === "njpbs" ? "NJ PBS" : "NJ Spotlight News"}.`;
    }
  }
  return null;
}

export function validateUnderwritingItems(value: unknown): string | null {
  if (!Array.isArray(value) || value.length > MAX_UNDERWRITING_ITEMS)
    return `Use at most ${MAX_UNDERWRITING_ITEMS} underwriting bookings.`;
  const ids = new Set<string>();
  for (const item of value) {
    if (
      !object(item) ||
      !only(item, [
        "id",
        "advertiser",
        "href",
        "spots",
        "sites",
        "startsAt",
        "endsAt",
        "paused",
        "excludedTags",
        "creatives",
        "label",
        "credit",
        "inArticleSize",
        "inArticleAfterParagraph",
      ]) ||
      typeof item.id !== "string" ||
      !/^[a-z0-9][a-z0-9-]{0,39}$/.test(item.id) ||
      ids.has(item.id)
    )
      return "Each booking needs a unique valid id.";
    ids.add(item.id);
    if (!plainText(item.advertiser, 120)) return "Give each booking an advertiser name of at most 120 bytes.";
    if (!httpsHref(item.href)) return `${item.advertiser}: the link must be an https web address.`;
    if (!subset(item.spots, UNDERWRITING_SPOTS)) return `${item.advertiser}: choose at least one spot.`;
    if (!subset(item.sites, UNDERWRITING_SITES))
      return `${item.advertiser}: choose NJ PBS, NJ Spotlight News, or both.`;
    if (!instant(item.startsAt) || !instant(item.endsAt) || Date.parse(item.startsAt) >= Date.parse(item.endsAt))
      return `${item.advertiser}: the end must come after the start.`;
    if (typeof item.paused !== "boolean") return "Booking paused must be a boolean.";
    if (
      !Array.isArray(item.excludedTags) ||
      item.excludedTags.length > MAX_UNDERWRITING_EXCLUDED_TAGS ||
      !item.excludedTags.every((tag) => plainText(tag, 80)) ||
      new Set(item.excludedTags.map((tag) => tagKey(tag as string))).size !== item.excludedTags.length
    )
      return `${item.advertiser}: use at most ${MAX_UNDERWRITING_EXCLUDED_TAGS} different story tags.`;
    if (!object(item.creatives) || !only(item.creatives, Object.keys(UNDERWRITING_CREATIVE_SIZES)))
      return `${item.advertiser}: the creatives are invalid.`;
    for (const creative of Object.values(item.creatives)) {
      if (
        !object(creative) ||
        !only(creative, ["assetId", "alt"]) ||
        !assetId(creative.assetId) ||
        !plainText(creative.alt, 250)
      ) {
        return `${item.advertiser}: every image needs alt text of at most 250 bytes.`;
      }
    }
    if (item.label !== undefined && !plainText(item.label, MAX_UNDERWRITING_LABEL_BYTES))
      return `${item.advertiser}: use a label of at most ${MAX_UNDERWRITING_LABEL_BYTES} bytes, or leave it empty.`;
    if (item.credit !== undefined && !plainText(item.credit, MAX_UNDERWRITING_CREDIT_BYTES))
      return `${item.advertiser}: use a credit line of at most ${MAX_UNDERWRITING_CREDIT_BYTES} bytes, or leave it empty.`;
    if (
      item.inArticleSize !== undefined &&
      !Object.keys(UNDERWRITING_CREATIVE_SIZES).includes(item.inArticleSize as string)
    )
      return `${item.advertiser}: choose an in-article image size.`;
    if (
      item.inArticleAfterParagraph !== undefined &&
      !(
        Number.isSafeInteger(item.inArticleAfterParagraph) &&
        (item.inArticleAfterParagraph as number) >= 1 &&
        (item.inArticleAfterParagraph as number) <= MAX_UNDERWRITING_IN_ARTICLE_PARAGRAPH
      )
    )
      return `${item.advertiser}: place the in-article spot after paragraph 1 to ${MAX_UNDERWRITING_IN_ARTICLE_PARAGRAPH}.`;
    const creatives = item.creatives;
    for (const spot of item.spots as UnderwritingSpot[]) {
      const missing = underwritingSpotCreatives(item, spot).find((size) => !object(creatives[size]));
      if (missing) {
        const { width, height } = UNDERWRITING_CREATIVE_SIZES[missing];
        const spotName = spot === "in-article" ? "in-article spot" : spot;
        return `${item.advertiser}: add the ${width}x${height} image for the ${spotName}.`;
      }
    }
  }
  if (underwritingCreativeAssetIds(value as UnderwritingItem[]).length > MAX_UNDERWRITING_CREATIVE_ASSETS) {
    return `Use at most ${MAX_UNDERWRITING_CREATIVE_ASSETS} different underwriting images.`;
  }
  return underwritingOverlap(value as UnderwritingItem[]);
}

export interface UnderwritingContext {
  readonly spot: UnderwritingSpot;
  readonly site: UnderwritingSite;
  readonly tags?: readonly string[];
  readonly now: number;
}

/**
 * Bookings a page rendered at `now` must carry for one spot: the live one and
 * every later one, oldest first. A cached page keeps them hidden until their
 * start, so a flight begins on time without a new render. Validation refuses
 * overlaps, so at most one is visible at a time.
 */
export function underwritingSchedule(
  items: readonly UnderwritingItem[],
  { spot, site, tags = [], now }: UnderwritingContext,
): UnderwritingItem[] {
  if (!Number.isFinite(now)) return [];
  const storyTags = new Set(tags.map(tagKey));
  return items
    .filter(
      (item) =>
        !item.paused &&
        item.spots.includes(spot) &&
        item.sites.includes(site) &&
        now < Date.parse(item.endsAt) &&
        !item.excludedTags.some((tag) => storyTags.has(tagKey(tag))),
    )
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

export function underwritingCreativeAssetIds(items: readonly UnderwritingItem[]): string[] {
  return [...new Set(items.flatMap((item) => Object.values(item.creatives).map((creative) => creative!.assetId)))];
}

/**
 * Split story body blocks after the Nth visible prose paragraph (matching
 * story-cta-rules.ts paragraph counting) so an in-article underwriting slot
 * can render between the two halves. Stories with fewer than N paragraphs
 * return `insertAt: null`. When the Nth paragraph sits inside a multi-column
 * row, the split lands after that row so the row stays intact.
 */
export function splitBlocksAfterParagraph(
  blocks: readonly PageBlock[],
  afterParagraph = UNDERWRITING_IN_ARTICLE_AFTER_PARAGRAPH,
  /** Ids used elsewhere on the page, so a new half never repeats one. */
  reservedIds: Iterable<string> = [],
): { blocks: PageBlock[]; insertAt: number | null } {
  if (!Number.isSafeInteger(afterParagraph) || afterParagraph < 1) {
    return { blocks: [...blocks], insertAt: null };
  }
  const visibleIds = new Set(visibleLayoutBlocks(blocks).map((block) => block.id));
  const ids = new Set([...blocks.map((block) => block.id), ...reservedIds]);
  const uniqueId = (base: string) => {
    let candidate = base;
    while (ids.has(candidate)) candidate += "-uw";
    ids.add(candidate);
    return candidate;
  };
  let paragraphs = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block.type !== "prose" || !visibleIds.has(block.id)) continue;
    const nodes = block.data.content.content;
    for (let n = 0; n < nodes.length; n += 1) {
      if (!isTextParagraph(nodes[n])) continue;
      paragraphs += 1;
      if (paragraphs !== afterParagraph) continue;
      if (block.layout?.rowId) {
        const rowId = block.layout.rowId;
        const row = blocks.find((candidate) => candidate.type === "row" && candidate.id === rowId);
        const columns = (row?.data as { columns?: readonly number[] } | undefined)?.columns;
        let end = i;
        while (end + 1 < blocks.length && blocks[end + 1].layout?.rowId === rowId) end += 1;
        if (!row || !columns || columns.length > 1) {
          return { blocks: [...blocks], insertAt: end + 1 };
        }
        const beforeNodes = nodes.slice(0, n + 1);
        const afterNodes = nodes.slice(n + 1);
        const trailingRowBlocks = blocks.slice(i + 1, end + 1);
        if (!afterNodes.length && !trailingRowBlocks.length) {
          return { blocks: [...blocks], insertAt: i + 1 };
        }
        const afterRowId = uniqueId(`${rowId}-uw-after`);
        const afterRow: PageBlock = { ...row, id: afterRowId };
        const firstHalf: PageBlock = {
          ...block,
          data: { ...block.data, content: { ...block.data.content, content: beforeNodes } },
        };
        const secondHalf: PageBlock[] = afterNodes.length
          ? [
              {
                ...block,
                id: uniqueId(`${block.id}-uw-after`),
                layout: { rowId: afterRowId, column: 0 },
                data: { ...block.data, content: { ...block.data.content, content: afterNodes } },
              },
            ]
          : [];
        const movedTrailing = trailingRowBlocks.map((item) => ({
          ...item,
          layout: { rowId: afterRowId, column: 0 },
        }));
        const next = [
          ...blocks.slice(0, i),
          firstHalf,
          afterRow,
          ...secondHalf,
          ...movedTrailing,
          ...blocks.slice(end + 1),
        ].map((item, order) => ({ ...item, order }));
        return { blocks: next, insertAt: i + 1 };
      }
      const beforeNodes = nodes.slice(0, n + 1);
      const afterNodes = nodes.slice(n + 1);
      if (!afterNodes.length) {
        return { blocks: [...blocks], insertAt: i + 1 };
      }
      const firstHalf: PageBlock = {
        ...block,
        data: { ...block.data, content: { ...block.data.content, content: beforeNodes } },
      };
      const secondHalf: PageBlock = {
        ...block,
        id: uniqueId(`${block.id}-uw-after`),
        data: { ...block.data, content: { ...block.data.content, content: afterNodes } },
      };
      const next = [...blocks.slice(0, i), firstHalf, secondHalf, ...blocks.slice(i + 1)].map((item, order) => ({
        ...item,
        order,
      }));
      return { blocks: next, insertAt: i + 1 };
    }
  }
  return { blocks: [...blocks], insertAt: null };
}

/**
 * Split once for each paragraph number, so bookings scheduled on one page can
 * each follow their own paragraph. It splits the last paragraph first and then
 * the part before it, so earlier split points never move later ones. Numbers
 * past the story's last paragraph are left out of `inserts`.
 */
export function splitBlocksAtParagraphs(
  blocks: readonly PageBlock[],
  paragraphs: readonly number[],
): { blocks: PageBlock[]; inserts: { at: number; paragraph: number }[] } {
  const reserved = new Set(blocks.map((block) => block.id));
  let head: PageBlock[] = [...blocks];
  const tails: { paragraph: number; blocks: PageBlock[] }[] = [];
  for (const paragraph of [...new Set(paragraphs)].sort((a, b) => b - a)) {
    const split = splitBlocksAfterParagraph(head, paragraph, reserved);
    if (split.insertAt === null) continue;
    for (const block of split.blocks) reserved.add(block.id);
    tails.unshift({ paragraph, blocks: split.blocks.slice(split.insertAt) });
    head = split.blocks.slice(0, split.insertAt);
  }
  const inserts: { at: number; paragraph: number }[] = [];
  const all = [...head];
  for (const tail of tails) {
    inserts.push({ at: all.length, paragraph: tail.paragraph });
    all.push(...tail.blocks);
  }
  return { blocks: all.map((block, order) => ({ ...block, order })), inserts };
}

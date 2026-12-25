import { leadMediaAssetIds } from "../../../packages/content-core/src/post-lead-media";
import { liveBlogMediaAssetIds } from "../../../packages/content-core/src/live-blog";
import type { AdminBlock } from "./block-factory";

// The block types whose files functions/lib/media-usage.js counts when it saves a post or page.
const COUNTED_BLOCKS = new Set([
  "bio_card",
  "card_grid",
  "document_list",
  "election_results",
  "image",
  "image_gallery",
  "promotion_playlist",
  "scroll_story",
]);

function addAssetIds(ids: Set<string>, value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) addAssetIds(ids, item);
  } else if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (!/assetId$/i.test(key)) addAssetIds(ids, entry);
      else if (typeof entry === "string" && entry) ids.add(entry);
    }
  }
}

/** The files of one block. A video in a scroll story step is in the video library, which has no such count. */
function countedData({ type, data }: AdminBlock): unknown {
  if (!COUNTED_BLOCKS.has(type)) return { assetId: data.backgroundImageAssetId };
  if (type === "scroll_story" && Array.isArray(data.steps)) return data.steps.map(({ assetId }) => ({ assetId }));
  return data;
}

/** The different library files one post or page uses, in its blocks and its fields, in a stable order. */
export function contentMediaIds(blocks: readonly AdminBlock[], fields: Record<string, unknown> = {}): string[] {
  const ids = new Set<string>();
  for (const block of blocks) {
    addAssetIds(ids, countedData(block));
  }
  addAssetIds(ids, [
    fields.social,
    fields.homeHero,
    { assetId: fields.heroBackgroundImage },
    { assetId: fields.leadMedia === undefined ? fields.heroImage : undefined },
    ...[...leadMediaAssetIds(fields.leadMedia), ...liveBlogMediaAssetIds(fields.liveBlog)].map((assetId) => ({
      assetId,
    })),
  ]);
  return [...ids].sort();
}

import { ARCHIVE_LEAD_MIN_WIDTH, isPostLeadMedia } from "../../../packages/content-core/src/post-lead-media";
import { publicPostTopics } from "./post-formats";

export type PostLayout = "visual" | "mixed" | "text";

export interface PostLayoutBlock {
  type: string;
  visible?: boolean;
}

export interface PostLayoutSource {
  heroImage: unknown | null;
  leadMedia?: unknown;
  blocks: readonly PostLayoutBlock[];
}

export interface PostEyebrow {
  category: string;
  tag: string | null;
}

const MIXED_LAYOUT_BLOCKS = new Set([
  "image",
  "image_gallery",
  "scroll_story",
  "embed",
  "html",
  "data_table",
  "card_grid",
  "content_shelf",
  "promotion_playlist",
  "topic_shelf",
  "video_playlist",
  "cta_row",
  "link_card",
]);

/** The Post as its own page shows it. Lists keep the small archive photo that the page leaves out. */
export function pagePost<T extends { heroImage: { assetId: string; width: number } | null; leadMedia?: unknown }>(
  post: T,
): T {
  const { heroImage, leadMedia } = post;
  const small =
    isPostLeadMedia(leadMedia) &&
    leadMedia.kind === "image" &&
    heroImage?.assetId.startsWith("archive-") &&
    heroImage.width < ARCHIVE_LEAD_MIN_WIDTH;
  return small ? { ...post, heroImage: null, leadMedia: null } : post;
}

/**
 * Choose one deterministic public composition from the published snapshot.
 *
 * Editors do not have to understand or maintain a separate layout toggle. A
 * lead image is the strongest visual signal. Without one, admitted wide/visual
 * blocks select the mixed layout; prose-led Posts retain the quieter text
 * layout. Hidden blocks cannot change the public composition.
 */
export function choosePostLayout(post: PostLayoutSource): PostLayout {
  if (post.leadMedia || post.heroImage) return "visual";

  const hasVisibleWideBlock = post.blocks.some(
    (block) => block.visible !== false && MIXED_LAYOUT_BLOCKS.has(block.type),
  );

  return hasVisibleWideBlock ? "mixed" : "text";
}

function firstNonEmpty(values: readonly string[]): string | null {
  return values.map((value) => value.trim()).find(Boolean) ?? null;
}

/**
 * The main category and first reader-facing tag shown above a Post headline.
 *
 * Snapshots published before categories existed used their first tag in the
 * category position. Keep that presentation and use the second tag beside it,
 * without writing inferred categories back into stored content.
 */
export function postEyebrow(categories: readonly string[], tags: readonly string[]): PostEyebrow {
  const visibleTags = publicPostTopics(tags);
  const category = firstNonEmpty(categories);
  if (category) {
    return { category, tag: firstNonEmpty(visibleTags) };
  }
  const legacyCategory = firstNonEmpty(visibleTags);
  if (!legacyCategory) return { category: "NJ PBS", tag: null };
  const categoryIndex = visibleTags.findIndex((tag) => tag.trim() === legacyCategory);
  return {
    category: legacyCategory,
    tag: firstNonEmpty(visibleTags.slice(categoryIndex + 1)),
  };
}

/** True for a story that came from the NJ Spotlight WordPress site, in the archive or as a Post. */
export const isWordPressStory = (post: { postId: string }) => post.postId.startsWith("wp-njspotlight-news-");

/**
 * The line above the headline on a Post's own page. An archive story from WordPress has its
 * tags in alphabetical order, so the first one says little: show only the Area, or nothing.
 */
export function pageEyebrow(post: {
  postId: string;
  categories: readonly string[];
  tags: readonly string[];
}): PostEyebrow | null {
  if (!isWordPressStory(post)) return postEyebrow(post.categories, post.tags);
  const category = firstNonEmpty(post.categories);
  return category ? { category, tag: null } : null;
}

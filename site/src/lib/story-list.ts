import {
  isStoryListItems,
  STORY_LIST_NAME_MAX,
  type StoryListItem,
} from "../../../packages/content-core/src/story-list.ts";
import { resolveImage, type CmsPublicImage } from "./cms-posts-projection.ts";

export interface StoryListView {
  readonly name: string;
  readonly items: readonly (StoryListItem & { readonly image?: { url: string; width: number; height: number } })[];
}

/** The list for one story page. The page is complete without it, so unusable data gives no list. */
export function projectStoryList(value: unknown, ownPath: string): StoryListView | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { name, items, assets } = value as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim() || name.length > STORY_LIST_NAME_MAX || !isStoryListItems(items))
    return undefined;
  if (items.find((item) => item.current)?.path !== ownPath) return undefined;
  const available = new Map<string, Record<string, unknown>>(
    (Array.isArray(assets) ? assets : []).flatMap((asset) =>
      typeof asset === "object" && asset !== null && typeof asset.id === "string" ? [[asset.id, asset] as const] : [],
    ),
  );
  return {
    name,
    items: items.map((item) => {
      const image = listImage((item as { assetId?: unknown }).assetId, available);
      return {
        title: item.title,
        path: item.path,
        ...(item.date ? { date: item.date } : {}),
        ...(item.current ? { current: true as const } : {}),
        ...(image ? { image } : {}),
      };
    }),
  };
}

/** The smallest copy that is sharp at the list's picture width. */
function listImage(assetId: unknown, available: ReadonlyMap<string, Record<string, unknown>>) {
  if (typeof assetId !== "string" || !available.has(assetId)) return undefined;
  let image: CmsPublicImage;
  try {
    image = resolveImage(assetId, available);
  } catch {
    return undefined;
  }
  const small = [...(image.thumbnails ?? [])].sort((a, b) => a.width - b.width).find((copy) => copy.width >= 300);
  const { url, width, height } = small ?? image;
  return { url, width, height };
}

const COUNT_WORDS = ["", "", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
export function storyCount(count: number): string {
  return `${COUNT_WORDS[count] || count} stories`;
}

/** The typed `list` prop of the two list components, whose frontmatter is plain JavaScript. */
export function storyListProp(props: { list?: StoryListView }): StoryListView | undefined {
  return props.list;
}

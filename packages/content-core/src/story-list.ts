// Story lists (#351): a named, ordered set of Posts that every member story shows.
// A list stores Post ids, never titles or addresses. Each public read resolves
// the ids against the Posts that are live at that moment, so a draft or an
// unpublished story drops out, and the numbers count published stories only.
import { postSlugForPath } from "./post-slugs.ts";

export const STORY_LISTS_COLLECTION = "cmsStoryLists";
export const STORY_LIST_MAX = 30;
export const STORY_LIST_NAME_MAX = 120;

export interface StoryListContent {
  name: string;
  postIds: string[];
}

export interface StoryListItem {
  title: string;
  path: string;
  /** Calendar day, station time. */
  date?: string;
  current?: true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Null when the content is valid; otherwise the problem in staff words. */
export function storyListError(value: unknown): string | null {
  if (!isRecord(value)) return "The list is not valid.";
  const { name, postIds } = value;
  if (typeof name !== "string" || !name.trim()) return "Enter a name for the list.";
  if (name !== name.trim() || name.length > STORY_LIST_NAME_MAX)
    return `A list name holds up to ${STORY_LIST_NAME_MAX} characters.`;
  if (
    !Array.isArray(postIds) ||
    postIds.length > STORY_LIST_MAX ||
    !postIds.every((id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id) && !/^__.*__$/.test(id))
  )
    return `A list holds up to ${STORY_LIST_MAX} stories.`;
  if (new Set(postIds).size !== postIds.length) return "Each story can appear once in a list.";
  return null;
}

/** The published content of a stored list, or null when it has none that a reader can use. */
export function publishedStoryList(document: unknown): StoryListContent | null {
  if (!isRecord(document) || storyListError(document.published) !== null) return null;
  const { name, postIds } = document.published as StoryListContent;
  return { name, postIds: [...postIds] };
}

/** The live members as the reader sends them. One story alone is not a list. */
export function isStoryListItems(value: unknown): value is StoryListItem[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= STORY_LIST_MAX &&
    value.every(
      (item) =>
        isRecord(item) &&
        typeof item.title === "string" &&
        item.title.trim() !== "" &&
        typeof item.path === "string" &&
        postSlugForPath(item.path) !== undefined &&
        (item.date === undefined || (typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date))) &&
        (item.current === undefined || item.current === true),
    ) &&
    value.filter((item) => item.current).length === 1 &&
    new Set(value.map((item) => item.path)).size === value.length
  );
}

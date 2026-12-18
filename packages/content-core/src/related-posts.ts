// Related links on a Post (#364). The Post stores the ids of other Posts, never
// their titles or addresses. Each public read resolves the ids against the
// Posts that are live at that moment, so a withdrawn or unpublished Post drops
// out of every list that names it without a new publish.
import { postSlugForPath } from "./post-slugs";

export const RELATED_POSTS_MAX = 5;

export interface RelatedPostLink {
  title: string;
  path: string;
}

function isPostId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    value === value.trim() &&
    !value.includes("/") &&
    !/^__.*__$/.test(value) &&
    value !== "." &&
    value !== ".."
  );
}

/** Null when the saved list is absent or valid; otherwise the editor-facing problem. */
export function relatedPostIdsError(value: unknown, ownId?: string): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > RELATED_POSTS_MAX || !value.every(isPostId))
    return `Related links hold up to ${RELATED_POSTS_MAX} published Posts.`;
  if (new Set(value).size !== value.length) return "Each related Post can appear once.";
  if (ownId !== undefined && value.includes(ownId)) return "A Post cannot list itself as a related link.";
  return null;
}

/** The ids a public read resolves, ignoring a malformed historical value. */
export function relatedPostIds(value: unknown): string[] {
  return relatedPostIdsError(value) === null && Array.isArray(value) ? value : [];
}

/** Resolved links as a renderer receives them: live Post titles and addresses only. */
export function isRelatedPostLinks(value: unknown): value is RelatedPostLink[] {
  return (
    Array.isArray(value) &&
    value.length <= RELATED_POSTS_MAX &&
    value.every(
      (link) =>
        typeof link === "object" &&
        link !== null &&
        Object.keys(link).length === 2 &&
        typeof link.title === "string" &&
        link.title.trim() !== "" &&
        link.title.length <= 300 &&
        typeof link.path === "string" &&
        postSlugForPath(link.path) !== undefined,
    ) &&
    new Set(value.map((link) => link.path)).size === value.length
  );
}

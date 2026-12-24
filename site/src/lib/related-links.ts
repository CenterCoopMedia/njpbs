import { contentLink } from "../../../packages/content-core/src/content-link.ts";
import { relatedPostIds, type RelatedPostLink } from "../../../packages/content-core/src/related-posts.ts";
import type { CmsPostBuildData } from "./cms-posts-projection.ts";

/** Related links that resolve to a live Post. Built and preview Post sets hold only
 * live Posts besides the previewed draft, so an unpublished target has no entry. */
export function liveRelatedLinks(
  post: Pick<CmsPostBuildData, "postId" | "relatedPostIds">,
  postById: ReadonlyMap<string, CmsPostBuildData>,
): RelatedPostLink[] {
  return relatedPostIds(post.relatedPostIds).flatMap((id) => {
    const related = id === post.postId ? undefined : postById.get(id);
    return related && !contentLink(related, related.path).external
      ? [{ title: related.title, path: related.path }]
      : [];
  });
}

/** The typed props of PostRelatedLinks.astro, whose frontmatter is plain JavaScript. */
export function relatedLinksProps(props: { links?: readonly RelatedPostLink[]; heading?: string }) {
  return { links: props.links ?? [], heading: props.heading ?? "Related links" };
}

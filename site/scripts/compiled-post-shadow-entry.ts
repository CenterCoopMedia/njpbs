import { createApp } from "astro/app/entrypoint";
import type { PublishedPostContent } from "../src/lib/published-post-shadow";
import type { PublishedPostIndexContent } from "../src/lib/published-post-index";
import { authorPublicPath } from "../../packages/content-core/src/author-profiles";
import type { HomeSourceSnapshot } from "../src/lib/home-sources";

declare const __CMS_RENDERER_SHA__: string;
export const rendererSha = __CMS_RENDERER_SHA__;
const app = createApp({ streaming: false });

/** Callable compiled Post template. Only published-snapshot admission supplies
 * locals; private-preview input cannot enter this separate server entry.
 */
export async function renderPublishedPost(content: PublishedPostContent): Promise<string> {
  if (
    content.kind !== "public-post-shadow" ||
    content.target.rendererSha !== rendererSha ||
    content.posts.length !== 1 ||
    content.posts[0].postId !== content.target.documentId ||
    content.posts[0].sourceVersion !== content.target.sourceVersion ||
    content.posts[0].path !== content.target.pagePath
  )
    throw new Error("Invalid published Post target");
  return renderRoute(content);
}

/** The list of accepted Posts, or the page of one of its authors, while the prepared one is older. */
export async function renderPublishedPostIndex(content: PublishedPostIndexContent): Promise<string> {
  const target = content.target;
  if (
    content.kind !== "public-post-index" ||
    target.rendererSha !== rendererSha ||
    (target.pagePath !== "/posts/" &&
      !content.authors.some((author) => authorPublicPath(author.slug) === target.pagePath)) ||
    target.documentId !== null
  )
    throw new Error("Invalid published Post list target");
  return renderRoute(content);
}

async function renderRoute(content: PublishedPostContent | PublishedPostIndexContent): Promise<string> {
  const request = new Request(new URL(content.target.pagePath, "https://njpbs.org"));
  // Only the Post routes are compiled. Home sources have no consumer here.
  const response = await app.render(request, {
    locals: {
      cmsRender: {
        content,
        homeSources: {
          schemaVersion: 1,
          publication: null,
          heroCatalog: [],
          pbs: { source: "manual", checkedAt: null, featured: [], more: [] },
          spotlight: { source: "spotlight-rss", checkedAt: null, cards: [] },
        } satisfies HomeSourceSnapshot,
      },
    },
  });
  if (response.status !== 200) throw new Error("Published Post rendering failed");
  return response.text();
}

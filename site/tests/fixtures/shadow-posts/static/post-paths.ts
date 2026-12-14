// Test-only static paths for the unchanged production Post routes. A Spotlight-labeled
// Post renders under /njspotlight/, as in the production build.
import { isSpotlightPostRoute } from "../../../../../packages/content-core/src/post-slugs";
import { projectCmsPost } from "../../../../src/lib/cms-posts-projection";
import { projectAuthorSnapshot } from "../../../../src/lib/cms-authors-projection";
import { resolvePublicCreditLinks } from "../../../../src/lib/public-author-links";
import {
  prose,
  video,
  spotlight,
  spotlightArchivePost,
  unlistedArchivePost,
  registeredAuthor,
  withdrawnAuthor,
  uploadedImages,
  uploadedAuthors,
} from "../fixtures";
import { catalogFixtures } from "../block-catalog";
export function shadowPostPaths(labeled: boolean) {
  return [
    prose,
    video,
    ...spotlight,
    spotlightArchivePost,
    unlistedArchivePost,
    registeredAuthor,
    withdrawnAuthor,
    ...uploadedImages,
    ...uploadedAuthors,
    ...catalogFixtures,
  ]
    .filter((read) => isSpotlightPostRoute(read.document.published.metadata) === labeled)
    .map((read) => {
      const post = projectCmsPost(read.document, {
        now: new Date("2026-10-07T13:00:00Z"),
        assets: new Map(read.assets.map((asset) => [asset.id, asset])),
      })!;
      const authors =
        "authors" in read && Array.isArray(read.authors)
          ? read.authors.flatMap((snapshot: (typeof registeredAuthor.authors)[number]) => {
              const author = projectAuthorSnapshot(snapshot.id, snapshot);
              return author ? [author] : [];
            })
          : [];
      return {
        params: { slug: post.slug },
        props: {
          entry: {
            id: post.postId,
            collection: "cmsPosts" as const,
            data: {
              ...post,
              heroImageCaption: post.heroImageCaption ?? "",
              seo: post.seo ? { ...post.seo } : undefined,
              social: post.social ? { ...post.social } : undefined,
            },
          },
          credits: resolvePublicCreditLinks(post.credits, authors),
        },
      };
    });
}

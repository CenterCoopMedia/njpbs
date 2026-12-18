import { getCollection, type CollectionEntry } from "astro:content";
import { contentLink } from "../../../packages/content-core/src/content-link";
import { cmsRoutedContentEnabled } from "./build-target";
import { isSpanishPostSlug, isSpotlightPostRoute } from "./public-content-routes";
import { resolvePublicCreditLinks } from "./public-author-links";
import { relatedPostIds, type RelatedPostLink } from "../../../packages/content-core/src/related-posts";

type PostEntry = CollectionEntry<"cmsPosts">;
export type PublicPostProps =
  | { index: true }
  | {
      entry: PostEntry;
      credits: PostEntry["data"]["credits"];
      redirectFrom?: string;
      alternatePath?: string;
      relatedLinks?: readonly RelatedPostLink[];
    };

// `section` is the route folder: "posts" or the NJ Spotlight "njspotlight". A
// labeled English Post renders under /njspotlight/, and its /posts/ address
// keeps a permanent redirect page (post-slugs.ts).
export async function postStaticPaths(locale: "en" | "es", section: "posts" | "njspotlight" = "posts") {
  if (!cmsRoutedContentEnabled(process.env)) return [];
  const [posts, authors] = await Promise.all([getCollection("cmsPosts"), getCollection("cmsAuthorsPublic")]);
  const originalById = new Map(posts.filter(({ data }) => !data.editionOf).map(({ data }) => [data.postId, data]));
  const postById = new Map(posts.map(({ data }) => [data.postId, data]));
  const editionsByOriginal = new Map(
    posts.flatMap(({ data }) => (data.editionOf ? [[data.editionOf, data] as const] : [])),
  );
  const publicAuthors = authors.map(({ data }) => ({
    authorId: data.authorId,
    displayName: data.displayName,
    slug: data.slug,
  }));
  const paths: { params: { slug: string | undefined }; props: PublicPostProps }[] =
    locale === "en" && section === "posts" ? [{ params: { slug: undefined }, props: { index: true } }] : [];
  for (const entry of posts) {
    const post = entry.data;
    const spanish = isSpanishPostSlug(post.slug);
    if (spanish !== (locale === "es")) continue;
    const alternate = post.editionOf ? originalById.get(post.editionOf) : editionsByOriginal.get(post.postId);
    const alternatePath = alternate && !contentLink(alternate, alternate.path).external ? alternate.path : undefined;
    const credits = resolvePublicCreditLinks(post.credits, publicAuthors);
    // The collection holds only live Posts, so an unpublished target has no entry.
    const relatedLinks = relatedPostIds(post.relatedPostIds).flatMap((id) => {
      const related = id === post.postId ? undefined : postById.get(id);
      return related && !contentLink(related, related.path).external
        ? [{ title: related.title, path: related.path }]
        : [];
    });
    const param = (slug: string) => (spanish ? slug.slice(3) : slug);
    const home = isSpotlightPostRoute(post) ? "njspotlight" : "posts";
    if (home !== section) {
      // The /posts/ addresses of a Spotlight Post, current and previous, keep redirect pages.
      if (section === "posts") {
        for (const slug of [post.slug, ...post.previousSlugs]) {
          paths.push({ params: { slug }, props: { entry, credits, redirectFrom: slug } });
        }
      }
      continue;
    }
    paths.push({
      params: { slug: param(post.slug) },
      props: { entry, credits, alternatePath, ...(relatedLinks.length ? { relatedLinks } : {}) },
    });
    for (const previous of post.previousSlugs) {
      paths.push({ params: { slug: param(previous) }, props: { entry, credits, redirectFrom: previous } });
    }
  }
  return paths;
}

interface TitledPost {
  title?: unknown;
  spotlightNews?: unknown;
  seo?: unknown;
}

/**
 * The title of a shared link when a Post has no social title. The headline of an NJ Spotlight
 * "Number of the day" is only the number, so those stories use their search title first.
 */
export function inheritedShareTitle(post: TitledPost): { title: string; source: "search" | "post" } {
  const search = (post.seo as { title?: unknown } | null | undefined)?.title;
  if (post.spotlightNews === true && typeof search === "string" && search.trim())
    return { title: search.trim(), source: "search" };
  return { title: typeof post.title === "string" ? post.title : "", source: "post" };
}

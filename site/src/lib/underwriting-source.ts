import { getCollection } from "astro:content";
import { underwritingPlacements, type UnderwritingPlacement } from "./underwriting-render.ts";
import { isUnderwritingBuildData, type UnderwritingBuildData } from "./underwriting-settings.ts";

/** The published settings for this render, from the no-build context or the build collection. */
export async function underwritingSettings(locals: App.Locals): Promise<UnderwritingBuildData | undefined> {
  const settings =
    locals.cmsRender?.content.settings ?? (await getCollection("cmsPublicSiteChrome")).map((item) => item.data);
  return (settings as unknown[]).find(isUnderwritingBuildData);
}

interface UnderwritingPost {
  liveBlog?: unknown;
  spotlightNews?: boolean;
  spotlightArchive?: boolean;
  tags?: readonly string[];
}

/**
 * Underwriting for one story in any presentation. Live blogs carry none; the
 * layout removes it from pages with video or for children (underwriting-page.ts).
 */
export async function postUnderwriting(
  locals: App.Locals,
  post: UnderwritingPost,
): Promise<{
  banner: UnderwritingPlacement[];
  rail: UnderwritingPlacement[];
  inArticle: UnderwritingPlacement[];
}> {
  const data = post.liveBlog ? undefined : await underwritingSettings(locals);
  const context = {
    site: post.spotlightNews || post.spotlightArchive ? ("spotlight" as const) : ("njpbs" as const),
    tags: post.tags ?? [],
  };
  return {
    banner: underwritingPlacements(data, "banner", context),
    rail: underwritingPlacements(data, "rail", context),
    inArticle: underwritingPlacements(data, "in-article", context),
  };
}

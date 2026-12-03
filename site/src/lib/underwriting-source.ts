import { getCollection } from "astro:content";
import { containsVideo } from "../../../packages/content-core/src/video-block";
import { isChildDirectedPage } from "./analytics-page-policy";
import { underwritingPlacements, type UnderwritingPlacement } from "./underwriting-render.ts";
import { isUnderwritingBuildData, type UnderwritingBuildData } from "./underwriting-settings.ts";

/** The published settings for this render, from the no-build context or the build collection. */
export async function underwritingSettings(locals: App.Locals): Promise<UnderwritingBuildData | undefined> {
  const settings = locals.cmsRender?.content.settings ?? (await getCollection("cmsPublicSiteChrome")).map(item => item.data);
  return (settings as unknown[]).find(isUnderwritingBuildData);
}

interface UnderwritingPost {
  liveBlog?: unknown;
  leadMedia?: { kind: string } | null;
  blocks: Parameters<typeof containsVideo>[0];
  spotlightNews?: boolean;
  spotlightArchive?: boolean;
  tags?: readonly string[];
}

/**
 * Underwriting for one story in any presentation. Live blogs, stories with
 * video and kids routes carry none (PBS video and child-directed standards).
 */
export async function postUnderwriting(locals: App.Locals, post: UnderwritingPost, path: string):
  Promise<{ banner: UnderwritingPlacement[]; rail: UnderwritingPlacement[] }> {
  const eligible = !post.liveBlog && !(post.leadMedia && post.leadMedia.kind !== "image") &&
    !containsVideo(post.blocks) && !isChildDirectedPage({ path });
  const data = eligible ? await underwritingSettings(locals) : undefined;
  const context = { site: post.spotlightNews || post.spotlightArchive ? "spotlight" as const : "njpbs" as const, tags: post.tags ?? [] };
  return { banner: underwritingPlacements(data, "banner", context), rail: underwritingPlacements(data, "rail", context) };
}

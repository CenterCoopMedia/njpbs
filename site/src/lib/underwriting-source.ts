import { getCollection } from "astro:content";
import { isUnderwritingBuildData, type UnderwritingBuildData } from "./underwriting-settings.ts";

/** The published settings for this render, from the no-build context or the build collection. */
export async function underwritingSettings(locals: App.Locals): Promise<UnderwritingBuildData | undefined> {
  const settings = locals.cmsRender?.content.settings ?? (await getCollection("cmsPublicSiteChrome")).map(item => item.data);
  return (settings as unknown[]).find(isUnderwritingBuildData);
}

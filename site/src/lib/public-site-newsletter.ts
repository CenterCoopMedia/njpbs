import { getEntry } from "astro:content";
import { PUBLIC_SITE_CHROME_SETTINGS_ID } from "../../../packages/content-core/src/cms-settings";
import {
  resolvePublicSiteChromeNewsletter,
  type PublicSiteChromeNewsletter,
} from "../../../packages/content-core/src/public-site-chrome";

/** The newsletter link setting, read once for the header and the Home newsletter band. */
export async function publicSiteNewsletter(cmsRender: App.Locals["cmsRender"]): Promise<PublicSiteChromeNewsletter> {
  return resolvePublicSiteChromeNewsletter(
    cmsRender
      ? cmsRender.content.settings.find((setting) => setting.settingId === PUBLIC_SITE_CHROME_SETTINGS_ID)
      : (await getEntry("cmsPublicSiteChrome", PUBLIC_SITE_CHROME_SETTINGS_ID))?.data,
  );
}

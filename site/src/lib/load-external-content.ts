import { getCollection } from "astro:content";
import { createExternalContentManifest } from "./external-content-feed";
import launchContent from "../data/launch-media-manager.json";
import { loadLaunchContentData } from "./launch-content-data";
import { externalRssProvider } from "./external-rss-provider";

export async function loadExternalContent(site: URL) {
  const [posts, programs, authors, recordCards, pages, launch] = await Promise.all([
    getCollection("cmsPosts"),
    getCollection("cmsPrograms"),
    getCollection("cmsAuthorsPublic"),
    getCollection("cmsRecordCards"),
    getCollection("cmsPages"),
    loadLaunchContentData(launchContent),
  ]);
  return createExternalContentManifest({
    site,
    posts: posts.map((entry) => entry.data),
    contentLinks: pages.map((entry) => entry.data),
    programs: programs.map((entry) => entry.data),
    authors: authors.map((entry) => entry.data),
    recordCards: recordCards.map((entry) => entry.data),
    rssProvider: externalRssProvider(launch as { newscast?: unknown; videoCatalog?: unknown }, new Date()),
  });
}

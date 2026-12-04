export const NEWS_RSS_PATH = "/feeds/news.xml";
export const NEWS_RSS_TITLE = "NJ PBS News";
export const RSS_DIRECTORY_PATH = "/feeds/";
export const RSS_CONTENT_TYPE = "application/rss+xml";

export function newsRssAlias(path: string): boolean {
  return /^\/(?:rss(?:\.xml)?|feed)\/?$/.test(path);
}

export function programRssPath(pagePath: string): string | null {
  const slug = /^\/(?:watch\/)?programs\/([a-z0-9]+(?:-[a-z0-9]+)*)\/$/.exec(pagePath)?.[1];
  return slug ? `/feeds/programs/${slug}.xml` : null;
}

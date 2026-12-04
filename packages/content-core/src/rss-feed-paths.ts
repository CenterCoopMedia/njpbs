export const NEWS_RSS_PATH = "/feeds/news.xml";
export const NEWS_RSS_TITLE = "NJ PBS News";
export const RSS_CONTENT_TYPE = "application/rss+xml";

export function newsRssAlias(path: string): boolean {
  return /^\/(?:rss(?:\.xml)?|feed)\/?$/.test(path);
}

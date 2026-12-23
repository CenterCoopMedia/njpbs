import { NEWS_RSS_PATH, NEWS_RSS_TITLE, RSS_CONTENT_TYPE } from "./rss-feed-paths";

export const RSS_CATALOG_PATH = "/feeds/_catalog.json";
export const RSS_INDEX_PATH = "/feeds/_index.json";
export const RSS_ITEM_LIMIT = 50;

export interface RssChannel {
  title: string;
  path: string;
  page: string;
  summary: string;
}

/** The fields a JSON feed lists for one RSS item (docs/public-api.md). */
export interface PublicFeedItem {
  id: string;
  type: "post" | "program" | "video";
  url: string;
  title: string;
  summary: string;
  publishedAt: string | null;
  modifiedAt: string;
  categories: string[];
  tags: string[];
}

export interface RssEntry {
  url: string;
  modifiedAt: string;
  xml: string;
  item: PublicFeedItem;
}

/** The JSON twin of one derived RSS feed. */
export interface PublicJsonFeed {
  apiVersion: 1;
  kind: RssFeed["kind"];
  label: string;
  title: string;
  description: string;
  pageUrl: string;
  rssUrl: string;
  selfUrl: string;
  contentApiUrl: string;
  itemLimit: number;
  items: PublicFeedItem[];
}

export const PUBLIC_FEED_LIST_PATH = "/api/v1/feeds.json";

/** Every derived feed, so a reader can find the section, topic and program filters. */
export interface PublicFeedList {
  apiVersion: 1;
  title: string;
  description: string;
  selfUrl: string;
  contentApiUrl: string;
  feeds: {
    kind: RssFeed["kind"];
    label: string;
    title: string;
    jsonUrl: string;
    rssUrl: string;
    pageUrl: string;
    itemCount: number;
  }[];
}

export function renderPublicFeedList(catalog: RssCatalog): PublicFeedList {
  const href = (path: string) => new URL(path, catalog.origin).href;
  return {
    apiVersion: 1,
    title: "NJ PBS section, topic and program feeds",
    description: "Each feed lists the newest public items for one section, topic or program, as JSON and as RSS.",
    selfUrl: href(PUBLIC_FEED_LIST_PATH),
    contentApiUrl: href("/api/v1/content.json"),
    feeds: catalog.feeds.flatMap((feed) => {
      const jsonPath = jsonFeedPathForRss(feed.path);
      return jsonPath
        ? [
            {
              kind: feed.kind,
              label: feed.label,
              title: feed.title,
              jsonUrl: href(jsonPath),
              rssUrl: href(feed.path),
              pageUrl: href(feed.page),
              itemCount: feed.entries.length,
            },
          ]
        : [];
    }),
  };
}

const derivedRssPath = /^\/feeds\/((?:programs\/|topics\/)?[a-z0-9-]+)\.xml$/;
const jsonFeedPath = /^\/api\/v1\/feeds\/((?:programs\/|topics\/)?[a-z0-9-]+)\.json$/;

/** `/feeds/topics/x.xml` has its JSON twin at `/api/v1/feeds/topics/x.json`. */
export function jsonFeedPathForRss(rssPath: string): string | null {
  const name = derivedRssPath.exec(rssPath)?.[1];
  return name ? `/api/v1/feeds/${name}.json` : null;
}

export function rssPathForJsonFeed(jsonPath: string): string | null {
  const name = jsonFeedPath.exec(jsonPath)?.[1];
  return name ? `/feeds/${name}.xml` : null;
}

export function renderJsonFeed(feed: RssFeed, origin: string, entries: readonly RssEntry[]): PublicJsonFeed {
  const href = (path: string) => new URL(path, origin).href;
  return {
    apiVersion: 1,
    kind: feed.kind,
    label: feed.label,
    title: feed.title,
    description: feed.summary,
    pageUrl: href(feed.page),
    rssUrl: href(feed.path),
    selfUrl: href(jsonFeedPathForRss(feed.path)!),
    contentApiUrl: href("/api/v1/content.json"),
    itemLimit: RSS_ITEM_LIMIT,
    items: entries.map((entry) => entry.item),
  };
}

export interface RssFeed extends RssChannel {
  kind: "section" | "topic" | "program";
  label: string;
  entries: number[];
}

export interface RssCatalog {
  origin: string;
  feeds: RssFeed[];
  entries: RssEntry[];
}

/** What a filtered Post list and the RSS directory need to name a feed. */
export type RssIndexFeed = Pick<RssFeed, "kind" | "label" | "path" | "title">;

/** Every feed of the catalog without its entries. It names no Post, so the withdrawal filter keeps it whole, as it
 * keeps the feeds of the catalog. The next build drops a feed that has no Post left. */
export interface RssIndex {
  feeds: RssIndexFeed[];
}

export function createRssIndex(catalog: RssCatalog): RssIndex {
  return { feeds: catalog.feeds.map(({ kind, label, path, title }) => ({ kind, label, path, title })) };
}

export const NEWS_RSS_CHANNEL: RssChannel = {
  title: NEWS_RSS_TITLE,
  path: NEWS_RSS_PATH,
  page: "/",
  summary: "News, stories and programs from NJ PBS, New Jersey's public television network.",
};

export function rssXmlCharacters(value: string): string {
  return Array.from(value, (character) => {
    const codePoint = character.codePointAt(0)!;
    return codePoint === 0x09 ||
      codePoint === 0x0a ||
      codePoint === 0x0d ||
      (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
      (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
      (codePoint >= 0x10000 && codePoint <= 0x10ffff)
      ? character
      : "�";
  }).join("");
}

export function rssXmlText(value: string): string {
  return rssXmlCharacters(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function renderRssChannel(
  channel: RssChannel,
  origin: string,
  entries: readonly Pick<RssEntry, "modifiedAt" | "xml">[],
): string {
  const text = rssXmlText;
  const title = text(channel.title);
  const page = text(new URL(channel.page, origin).href);
  const self = text(new URL(channel.path, origin).href);
  const logo = text(new URL("/brand/rss-logo.png", origin).href);
  const modified = entries.reduce((newest, entry) => (entry.modifiedAt > newest ? entry.modifiedAt : newest), "");
  const date = modified ? `<lastBuildDate>${new Date(modified).toUTCString()}</lastBuildDate>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">
<channel><title>${title}</title><link>${page}</link><description>${text(channel.summary)}</description><language>en-us</language><copyright>NJ PBS</copyright>
<image><url>${logo}</url><title>${title}</title><link>${page}</link><width>96</width><height>96</height></image><atom:link href="${self}" rel="self" type="${RSS_CONTENT_TYPE}"/>${date}
${entries.map((entry) => entry.xml).join("\n")}
</channel></rss>\n`;
}

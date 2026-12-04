import { NEWS_RSS_PATH, NEWS_RSS_TITLE, RSS_CONTENT_TYPE } from "./rss-feed-paths";

export const RSS_CATALOG_PATH = "/feeds/_catalog.json";
export const RSS_ITEM_LIMIT = 50;

export interface RssChannel {
  title: string;
  path: string;
  page: string;
  summary: string;
}

export interface RssEntry {
  url: string;
  modifiedAt: string;
  xml: string;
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

export const NEWS_RSS_CHANNEL: RssChannel = {
  title: NEWS_RSS_TITLE,
  path: NEWS_RSS_PATH,
  page: "/",
  summary: "News, stories and programs from NJ PBS, New Jersey's public television network.",
};

export function rssXmlCharacters(value: string): string {
  return Array.from(value, character => {
    const codePoint = character.codePointAt(0)!;
    return codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d ||
      (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
      (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
      (codePoint >= 0x10000 && codePoint <= 0x10ffff) ? character : "�";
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

export function renderRssChannel(channel: RssChannel, origin: string, entries: readonly RssEntry[]): string {
  const text = rssXmlText;
  const title = text(channel.title);
  const page = text(new URL(channel.page, origin).href);
  const self = text(new URL(channel.path, origin).href);
  const logo = text(new URL("/brand/rss-logo.png", origin).href);
  const modified = entries.reduce((newest, entry) => entry.modifiedAt > newest ? entry.modifiedAt : newest, "");
  const date = modified ? `<lastBuildDate>${new Date(modified).toUTCString()}</lastBuildDate>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">
<channel><title>${title}</title><link>${page}</link><description>${text(channel.summary)}</description><language>en-us</language><copyright>NJ PBS</copyright>
<image><url>${logo}</url><title>${title}</title><link>${page}</link><width>96</width><height>96</height></image><atom:link href="${self}" rel="self" type="${RSS_CONTENT_TYPE}"/>${date}
${entries.map(entry => entry.xml).join("\n")}
</channel></rss>\n`;
}

import type {
  SpotlightFeedStory,
  SpotlightSitemapStories,
  SpotlightSitemapYears,
  SpotlightTopicFeed,
} from "../../cms-api/src/spotlight-stories";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { renderRssChannel, rssXmlText } from "../../packages/content-core/src/rss-feed-packet";
import { RSS_CONTENT_TYPE } from "../../packages/content-core/src/rss-feed-paths";
import { PODCAST_SHOWS, PODCASTS_PATH } from "../../packages/content-core/src/spotlight-podcasts";
import { edgeCopy } from "./edge-copy";
import { TOPICS_PATH } from "./public-archive-topic";

const FEED_PATH = "/njspotlight/feed/";
const TOPIC_FEED_PATH = /^(\/njspotlight\/topics\/([a-z0-9]+(?:-[a-z0-9]+)*)\/)feed\/$/;
const SITEMAP_PATH = "/njspotlight/sitemap.xml";
const AUTHORS_PATH = "/njspotlight/sitemap-authors.xml";
const TOPICS_LIST_PATH = "/njspotlight/sitemap-topics.xml";

const NEWS_FEED = {
  title: "NJ Spotlight News",
  path: FEED_PATH,
  page: "/njspotlight/",
  summary: "News about the issues that matter to New Jersey.",
};

/** An NJ Spotlight feed with the fields that the feeds of the old site had. */
function archiveFeedXml(origin: string, channel: typeof NEWS_FEED, stories: readonly SpotlightFeedStory[]): string {
  const text = rssXmlText;
  return renderRssChannel(
    channel,
    origin,
    stories.map(({ guid, slug, title, byline, summary, publishedAt, modifiedAt, image, topics }) => {
      const author = byline && `<dc:creator>${text(byline)}</dc:creator>`;
      const categories = topics.map((topic) => `<category>${text(topic)}</category>`).join("");
      const picture = image
        ? `<media:content url="${text(image.url)}" type="${text(image.mimeType)}" medium="image" width="${image.width}" height="${image.height}"/>`
        : "";
      return {
        modifiedAt,
        xml: `<item><title>${text(title)}</title><link>${text(`${origin}/njspotlight/${slug}/`)}</link><guid isPermaLink="false">${text(guid)}</guid><description>${text(summary)}</description><pubDate>${new Date(publishedAt).toUTCString()}</pubDate>${author}${categories}${picture}</item>`,
      };
    }),
  );
}

const xmlFile = (root: string, rows: readonly string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${rows.join("")}</${root}>\n`;

const sitemapRow = (tag: "sitemap" | "url", address: string, modifiedAt?: string) =>
  `<${tag}><loc>${rssXmlText(address)}</loc>${modifiedAt ? `<lastmod>${rssXmlText(modifiedAt)}</lastmod>` : ""}</${tag}>`;

type Answer<T> = Promise<T | { retryAfterSeconds: number } | null>;

export interface ArchiveListReaders {
  feed(address: string): Answer<SpotlightFeedStory[]>;
  topicFeed(slug: string, address: string): Answer<SpotlightTopicFeed>;
  years(address: string): Answer<SpotlightSitemapYears>;
  stories(year: string, address: string): Answer<SpotlightSitemapStories>;
  authors(): Answer<string[]>;
  topics(address: string): Answer<string[]>;
}

/** Google allows 50,000 addresses in one sitemap. A year has at most about 4,400 stories. */
const YEAR_PATH = /^\/njspotlight\/sitemap-(\d{4})\.xml$/;
const AUTHORS_CACHE = "public, max-age=86400";

/** Reads one list and writes it as XML, or null for an address that is not a list. */
function listAt(origin: string, pathname: string, readers: ArchiveListReaders, address: string) {
  const year = YEAR_PATH.exec(pathname)?.[1];
  const write = async <T>(answer: Answer<T[]>, xml: (rows: T[]) => string) => {
    const rows = await answer;
    if (!Array.isArray(rows)) return rows;
    // A year can have no stories. Any other empty list is a database that is not filled yet.
    if (!rows.length) return year ? { xml: null } : null;
    return { xml: xml(rows) };
  };
  if (year)
    return write(readers.stories(year, address), (stories) =>
      xmlFile(
        "urlset",
        stories.map(({ slug, modifiedAt }) => sitemapRow("url", `${origin}/njspotlight/${slug}/`, modifiedAt)),
      ),
    );
  const [, page, slug] = TOPIC_FEED_PATH.exec(pathname) ?? [];
  if (slug)
    return readers.topicFeed(slug, address).then((feed) => {
      if (!feed || "retryAfterSeconds" in feed) return feed;
      const { name, stories } = feed;
      const summary = `Stories about ${name} from NJ Spotlight News.`;
      const channel = { title: `${name} | NJ Spotlight News`, path: pathname, page, summary };
      return { xml: name ? archiveFeedXml(origin, channel, stories) : null };
    });
  switch (pathname) {
    case FEED_PATH:
      return write(readers.feed(address), (stories) => archiveFeedXml(origin, NEWS_FEED, stories));
    case SITEMAP_PATH:
      return write(readers.years(address), (years) =>
        xmlFile("sitemapindex", [
          ...years.map((row) => sitemapRow("sitemap", `${origin}/njspotlight/sitemap-${row.year}.xml`, row.modifiedAt)),
          sitemapRow("sitemap", `${origin}${AUTHORS_PATH}`),
          sitemapRow("sitemap", `${origin}${TOPICS_LIST_PATH}`),
        ]),
      );
    case AUTHORS_PATH:
      return write(readers.authors(), (paths) =>
        xmlFile(
          "urlset",
          paths.map((path) => sitemapRow("url", `${origin}${path}`)),
        ),
      );
    case TOPICS_LIST_PATH:
      return write(readers.topics(address), (slugs) =>
        xmlFile(
          "urlset",
          [
            TOPICS_PATH,
            ...slugs.map((slug) => `${TOPICS_PATH}${slug}/`),
            PODCASTS_PATH,
            ...PODCAST_SHOWS.map(({ slug }) => `${PODCASTS_PATH}${slug}/`),
          ].map((path) => sitemapRow("url", `${origin}${path}`)),
        ),
      );
    default:
      return null;
  }
}

/**
 * The feeds and the sitemap of the NJ Spotlight stories, or null for another address. Without an
 * answer the reader gets a 503 and keeps what it has.
 */
export async function archiveListResponse(
  request: Request,
  readers: ArchiveListReaders,
  cache: Pick<Cache, "match" | "put">,
): Promise<Response | null> {
  if (!["GET", "HEAD"].includes(request.method)) return null;
  const { origin, pathname } = new URL(request.url);
  // The author list costs a database read for each author, and it changes little.
  const kept = pathname === AUTHORS_PATH ? new Request(`${origin}${AUTHORS_PATH}`) : null;
  const copy = kept && (await cache.match(kept).catch(() => undefined));
  if (copy) {
    const response = edgeCopy(copy, AUTHORS_CACHE);
    return request.method === "HEAD" ? new Response(null, response) : response;
  }
  const reading = listAt(origin, pathname, readers, request.headers.get("cf-connecting-ip") ?? "missing");
  if (!reading) return null;
  const list = await reading.catch(() => null);
  if (!list || "retryAfterSeconds" in list)
    return new Response(null, {
      status: list ? 429 : 503,
      headers: { "cache-control": "no-store", "retry-after": String(list?.retryAfterSeconds ?? 60) },
    });
  // A year or a topic without stories has no page.
  if (list.xml === null) return null;
  const response = new Response(list.xml, {
    headers: {
      ...SECURITY_HEADER_BASELINE,
      "content-type": `${pathname.endsWith("/feed/") ? RSS_CONTENT_TYPE : "application/xml"}; charset=utf-8`,
      "cache-control": kept ? AUTHORS_CACHE : "public, max-age=300",
    },
  });
  // The list does not need the copy, so a failed write must not hide it.
  if (kept) await cache.put(kept, response.clone()).catch(() => {});
  return request.method === "HEAD" ? new Response(null, response) : response;
}

/** Search engines find the sitemap in robots.txt: a sitemap index cannot name another index. */
export async function withArchiveSitemap(request: Request, response: Response): Promise<Response> {
  const { origin, pathname } = new URL(request.url);
  if (pathname !== "/robots.txt" || request.method !== "GET" || response.status !== 200) return response;
  const text = (await response.text()).trimEnd();
  const headers = new Headers(response.headers);
  for (const name of ["content-length", "etag"]) headers.delete(name);
  return new Response(`${text}\nSitemap: ${origin}${SITEMAP_PATH}\n`, { headers });
}

import type { SpotlightFeedStory } from "../../cms-api/src/spotlight-stories";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { renderRssChannel, rssXmlText } from "../../packages/content-core/src/rss-feed-packet";
import { RSS_CONTENT_TYPE } from "../../packages/content-core/src/rss-feed-paths";

const FEED_PATH = "/njspotlight/feed/";

/** The NJ Spotlight feed with the fields that the feed of the old site had. */
export function archiveFeedXml(origin: string, stories: readonly SpotlightFeedStory[]): string {
  const text = rssXmlText;
  return renderRssChannel(
    {
      title: "NJ Spotlight News",
      path: FEED_PATH,
      page: "/njspotlight/",
      summary: "News about the issues that matter to New Jersey.",
    },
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

/**
 * The feed of the NJ Spotlight stories, or null for another address. Without an answer a feed reader
 * gets a 503 and keeps the stories that it has.
 */
export async function archiveFeedResponse(
  request: Request,
  readFeed: (address: string) => Promise<SpotlightFeedStory[] | { retryAfterSeconds: number } | null>,
): Promise<Response | null> {
  const { origin, pathname } = new URL(request.url);
  if (pathname !== FEED_PATH || !["GET", "HEAD"].includes(request.method)) return null;
  const stories = await readFeed(request.headers.get("cf-connecting-ip") ?? "missing").catch(() => null);
  if (!Array.isArray(stories))
    return new Response(null, {
      status: stories ? 429 : 503,
      headers: { "cache-control": "no-store", "retry-after": String(stories?.retryAfterSeconds ?? 60) },
    });
  return new Response(request.method === "HEAD" ? null : archiveFeedXml(origin, stories), {
    headers: {
      ...SECURITY_HEADER_BASELINE,
      "content-type": `${RSS_CONTENT_TYPE}; charset=utf-8`,
      "cache-control": "public, max-age=300",
    },
  });
}

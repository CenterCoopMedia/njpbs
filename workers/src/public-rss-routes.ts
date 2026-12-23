import {
  NEWS_RSS_PATH,
  RSS_CONTENT_TYPE,
  RSS_DIRECTORY_PATH,
  newsRssAlias,
} from "../../packages/content-core/src/rss-feed-paths";
import {
  PUBLIC_FEED_LIST_PATH,
  RSS_CATALOG_PATH,
  RSS_INDEX_PATH,
  renderJsonFeed,
  renderPublicFeedList,
  renderRssChannel,
  rssPathForJsonFeed,
  type RssCatalog,
  type RssIndex,
  type RssIndexFeed,
} from "../../packages/content-core/src/rss-feed-packet";
import { renderRssDirectory } from "../../packages/content-core/src/rss-feed-directory";
import { escapeHtml } from "../../packages/content-core/src/safe-href";

type ReadPublic = (request: Request) => Promise<Response>;
const contentType = `${RSS_CONTENT_TYPE}; charset=utf-8`;
const derivedFeedPath = /^\/feeds\/(?:programs\/|topics\/)?[a-z0-9-]+\.xml$/;
const termKey = (value: string) => value.trim().toLocaleLowerCase("en-US");

function catalogUnavailable(): Response {
  return new Response(null, { status: 503, headers: { "cache-control": "no-store", "retry-after": "1" } });
}

async function readCatalog(url: URL, read: ReadPublic): Promise<RssCatalog | null> {
  const response = await read(new Request(new URL(RSS_CATALOG_PATH, url)));
  if (response.status !== 200) {
    await response.body?.cancel();
    return null;
  }
  const catalog: RssCatalog = await response.json();
  return catalog;
}

/** The name and path of each feed, without the entries. The Assets copy of the index can be older than the
 * published feeds, so only a published index counts. Before the first publish with an index, this reads the
 * whole catalog (#1978). */
async function readFeeds(url: URL, read: ReadPublic): Promise<readonly RssIndexFeed[] | null> {
  const response = await read(new Request(new URL(RSS_INDEX_PATH, url))).catch(() => null);
  if (response?.status === 200 && response.headers.has("x-njpbs-background-renderer-sha")) {
    const index: RssIndex = await response.json();
    return index.feeds;
  }
  await response?.body?.cancel();
  return (await readCatalog(url, read))?.feeds ?? null;
}

function normalizeNewsFeed(response: Response): Response {
  if (response.status !== 200 || response.headers.get("content-type") === contentType) return response;
  const headers = new Headers(response.headers);
  headers.set("content-type", contentType);
  return new Response(response.body, { status: response.status, headers });
}

async function serveDerivedFeed(request: Request, url: URL, read: ReadPublic): Promise<Response> {
  let catalogAvailable = false;
  try {
    const catalog = await readCatalog(url, read);
    const feed = catalog?.feeds.find((value) => value.path === url.pathname);
    if (catalog && feed) {
      const entries = feed.entries.flatMap((index) => catalog.entries[index] ?? []);
      const xml = request.method === "HEAD" ? null : renderRssChannel(feed, catalog.origin, entries);
      return new Response(xml, { headers: { "content-type": contentType, "cache-control": "no-cache" } });
    }
    catalogAvailable = catalog !== null;
  } catch {
    // An unreadable catalog cannot claim an existing static feed.
  }
  const fallback = await read(request);
  if (catalogAvailable || fallback.status !== 404) return fallback;
  await fallback.body?.cancel();
  return catalogUnavailable();
}

/** The feed list, or the JSON twin of a derived RSS feed with the same entries in the same order. */
async function serveJsonFeed(request: Request, url: URL, rssPath: string | null, read: ReadPublic): Promise<Response> {
  const catalog = await readCatalog(url, read).catch(() => null);
  if (!catalog) return catalogUnavailable();
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-cache" };
  const feed = rssPath ? catalog.feeds.find((value) => value.path === rssPath) : null;
  if (rssPath && !feed) return new Response(null, { status: 404, headers });
  const value = feed
    ? renderJsonFeed(
        feed,
        catalog.origin,
        feed.entries.flatMap((index) => catalog.entries[index] ?? []),
      )
    : renderPublicFeedList(catalog);
  return new Response(request.method === "HEAD" ? null : `${JSON.stringify(value)}\n`, { headers });
}

/** The feed family publishes one exact catalog. Its membership defines all
 * derived routes, so removing a label also removes its feed on the next publish. */
export async function servePublicRssRoutes(request: Request, read: ReadPublic): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method !== "GET" && request.method !== "HEAD") return read(request);
  if (newsRssAlias(path)) return Response.redirect(new URL(NEWS_RSS_PATH, url), 301);
  if (path === NEWS_RSS_PATH) return normalizeNewsFeed(await read(request));
  if (derivedFeedPath.test(path)) return serveDerivedFeed(request, url, read);
  const jsonFeedRssPath = rssPathForJsonFeed(path);
  if (jsonFeedRssPath || path === PUBLIC_FEED_LIST_PATH) return serveJsonFeed(request, url, jsonFeedRssPath, read);

  const category = url.searchParams.get("category");
  const topic = url.searchParams.get("tag");
  const filteredPosts = path === "/posts/" && Boolean(category || topic);
  const directory = path === RSS_DIRECTORY_PATH;
  if (request.method !== "GET" || (!directory && !filteredPosts)) return read(request);
  const pageHeaders = new Headers(request.headers);
  pageHeaders.delete("if-none-match");
  pageHeaders.delete("if-modified-since");
  const response = await read(new Request(request, { headers: pageHeaders }));
  if (response.status !== 200 || !response.headers.get("content-type")?.startsWith("text/html")) return response;
  try {
    const feeds = await readFeeds(url, read);
    if (!feeds) return response;
    const rewriter = new HTMLRewriter();
    if (directory) {
      rewriter.on("[data-rss-directory]", {
        element: (element) => {
          element.setInnerContent(renderRssDirectory(feeds), { html: true });
        },
      });
    } else {
      const feed = feeds.find(
        (value) =>
          (category && value.kind === "section" && termKey(value.label) === termKey(category)) ||
          (!category && topic && value.kind === "topic" && termKey(value.label) === termKey(topic)),
      );
      if (!feed) return response;
      const alternate = `<link rel="alternate" type="${RSS_CONTENT_TYPE}" title="${escapeHtml(feed.title)}" href="${escapeHtml(feed.path)}">`;
      rewriter.on("head", {
        element: (element) => {
          element.append(alternate, { html: true });
        },
      });
    }
    const headers = new Headers(response.headers);
    for (const name of ["content-length", "etag", "last-modified"]) headers.delete(name);
    if (!/\b(?:no-store|private)\b/.test(headers.get("cache-control") ?? "")) headers.set("cache-control", "no-cache");
    return rewriter.transform(new Response(response.body, { status: response.status, headers }));
  } catch {
    // The published page remains readable while the feed family refreshes.
    return response;
  }
}

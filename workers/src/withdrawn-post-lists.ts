import { postPublicPath, postSlugForPath } from "../../site/src/lib/public-content-routes";
import { PUBLIC_SITE_ORIGIN } from "../../packages/content-core/src/public-pages";
import type { PublicFeedItem } from "../../packages/content-core/src/rss-feed-packet";
import type { ReadAbsence } from "./public-absence";
import type { WithdrawnSlugs } from "./durable-post-withdrawals";

/** The address that identifies an entry, and the elements that can be removed
 * with it. Links inside an article's own text do not identify an entry. */
type Format = { address: RegExp; entries: RegExp[] };
const ADDRESS = String.raw`((?:https://[^/"<]+)?/[^"<?#\s]+)`;
/** A card links to its own Post by path. A custom link is always a full address. */
const HTML: Format = { address: /href="(\/[^"?#\s]+)/g,
  entries: [/<li(?: [^>]*)?>\s*<article[\s\S]*?<\/article>\s*<\/li>|<article class="featured-post"[\s\S]*?<\/article>/g] };
const FEED: Format = { address: new RegExp(`<link>${ADDRESS}`, "g"), entries: [/<item>[\s\S]*?<\/item>/g] };
const SITEMAP: Format = { address: new RegExp(`(?:<loc>|href=")${ADDRESS}`, "g"),
  entries: [/<xhtml:link [^>]*>/g, /<url>[\s\S]*?<\/url>/g] };
/** The content API, the meaning index and Pagefind fragments. */
const JSON_LIST: Format = { address: new RegExp(`"url":\\s*"${ADDRESS}`, "g"), entries: [] };

const POST_BROWSE = /<section\b[^>]*\bdata-posts-browse(?:="[^"]*")?(?:\s[^>]*)?>[\s\S]*?<\/section>|<details\b[^>]*\bdata-post-index-section="bylines"[^>]*>[\s\S]*?<\/details>/g;
const NON_POST_GUID = /<guid(?: [^>]*)?>urn:njpbs:(?:content:program|video):[^<]+<\/guid>/;

function formatFor(path: string): Format {
  if (/^\/(?:posts|authors)(?:\/|$)/.test(path)) return HTML;
  if (path === "/feeds/news.xml") return FEED;
  return path.startsWith("/sitemap") ? SITEMAP : JSON_LIST;
}
function localPostSlug(address: string): string | undefined {
  return postSlugForPath(address.startsWith(`${PUBLIC_SITE_ORIGIN}/`) ? address.slice(PUBLIC_SITE_ORIGIN.length) : address);
}
/** A build writes the public address in each environment, so development copies have it too. */
function namedSlugs(text: string, { address }: Format): string[] {
  return [...text.matchAll(address)].flatMap(match => localPostSlug(match[1]) ?? []);
}

function contentFeedPostSlugs(path: string, text: string): string[] | null {
  type Entry = Pick<PublicFeedItem, "type" | "url">;
  const feed = JSON.parse(text) as { items?: Entry[]; entries?: { item: Entry }[]; pages?: unknown[] };
  if (path === "/api/v1/content.json") return Array.isArray(feed.pages) ? [] : null;
  const items = path === "/feeds/_catalog.json" ? feed.entries?.map(entry => entry.item) : feed.items;
  if (!Array.isArray(items)) return null;
  const slugs = [];
  for (const item of items) {
    if (item.type === "program" || item.type === "video") continue;
    const slug = item.type === "post" && typeof item.url === "string" ? localPostSlug(item.url) : undefined;
    if (!slug) return null;
    slugs.push(slug);
  }
  return slugs;
}

async function textOf(bytes: ArrayBuffer): Promise<string> {
  const [first, second] = new Uint8Array(bytes);
  // Pagefind fragments are gzip files.
  const body = first === 0x1f && second === 0x8b
    ? new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip")) : bytes;
  return new Response(body).text();
}

/** A list copy without its withdrawn Posts. Null when the catalog cannot prove
 * coverage or a withdrawn Post cannot be removed from this format. A republished Post stays
 * in the durable catalog, so its current owner decides; an unreadable owner
 * keeps the withdrawal. */
export async function withoutWithdrawnPosts(path: string, response: Response,
  readWithdrawnSlugs: () => Promise<WithdrawnSlugs>, readAbsence?: ReadAbsence, requiredRevision = 0): Promise<Response | null> {
  if (response.status !== 200 || !response.body) return response;
  const [bytes, catalog] = await Promise.all([response.arrayBuffer(), readWithdrawnSlugs()]);
  if (catalog.withdrawalRevision < requiredRevision) return null;
  const text = await textOf(bytes);
  const format = formatFor(path);
  // Browse tiles and facets use Post data without linking back to the Post.
  const identifiedText = requiredRevision && format === HTML ? text.replace(POST_BROWSE, "") : text;
  // Some generated entries use a custom destination instead of their Post
  // address. A slug catalog cannot prove that such an entry survived a withdrawal.
  if (requiredRevision && (format === HTML || format === FEED) && format.entries.some(pattern =>
    [...identifiedText.matchAll(pattern)].some(([entry]) => !namedSlugs(entry, format).length &&
      !(format === FEED && NON_POST_GUID.test(entry))))) return null;
  const identities = requiredRevision && (path.startsWith("/api/v1/content") || path === "/feeds/_catalog.json")
    ? contentFeedPostSlugs(path, identifiedText) : namedSlugs(identifiedText, format);
  if (!identities) return null;
  const named = [...new Set(identities)].filter(slug => catalog.slugs.has(slug));
  const absent = await Promise.all(named.map(slug => readAbsence
    ? Promise.resolve().then(() => readAbsence(postPublicPath(slug))).catch(() => true) : true));
  const withdrawn = new Set(named.filter((_, index) => absent[index]));
  if (!withdrawn.size && identifiedText === text) return new Response(bytes, response);
  const names = (part: string) => namedSlugs(part, format).some(slug => withdrawn.has(slug));
  if (withdrawn.size && format === JSON_LIST) return null;
  const rest = format.entries.reduce((current, entry) => current.replace(entry, item => names(item) ? "" : item), identifiedText);
  if (names(rest)) return null;
  const headers = new Headers(response.headers);
  for (const name of ["content-length", "etag", "last-modified"]) headers.delete(name);
  return new Response(rest, { status: 200, headers });
}

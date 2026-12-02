import { postPublicPath, postSlugForPath } from "../../site/src/lib/public-content-routes";
import { PUBLIC_SITE_ORIGIN } from "../../packages/content-core/src/public-pages";
import type { ReadAbsence } from "./public-absence";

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

function formatFor(path: string): Format {
  if (/^\/(?:posts|authors)(?:\/|$)/.test(path)) return HTML;
  if (path === "/feeds/news.xml") return FEED;
  return path.startsWith("/sitemap") ? SITEMAP : JSON_LIST;
}
/** A build writes the public address in each environment, so development copies have it too. */
function namedSlugs(text: string, { address }: Format): string[] {
  return [...text.matchAll(address)].flatMap(match =>
    postSlugForPath(match[1].startsWith(`${PUBLIC_SITE_ORIGIN}/`) ? match[1].slice(PUBLIC_SITE_ORIGIN.length) : match[1]) ?? []);
}

async function textOf(bytes: ArrayBuffer): Promise<string> {
  const [first, second] = new Uint8Array(bytes);
  // Pagefind fragments are gzip files.
  const body = first === 0x1f && second === 0x8b
    ? new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip")) : bytes;
  return new Response(body).text();
}

/** A list copy from the last build without its withdrawn Posts. Null when a
 * withdrawn Post cannot be removed from this format. A republished Post stays
 * in the durable catalog, so its current owner decides; an unreadable owner
 * keeps the withdrawal. */
export async function withoutWithdrawnPosts(path: string, response: Response,
  readWithdrawnSlugs: () => Promise<ReadonlySet<string>>, readAbsence?: ReadAbsence): Promise<Response | null> {
  if (response.status !== 200 || !response.body) return response;
  const [bytes, catalog] = await Promise.all([response.arrayBuffer(), readWithdrawnSlugs()]);
  const text = await textOf(bytes);
  const format = formatFor(path);
  const named = [...new Set(namedSlugs(text, format))].filter(slug => catalog.has(slug));
  const absent = await Promise.all(named.map(slug => readAbsence
    ? Promise.resolve().then(() => readAbsence(postPublicPath(slug))).catch(() => true) : true));
  const withdrawn = new Set(named.filter((_, index) => absent[index]));
  if (!withdrawn.size) return new Response(bytes, response);
  const names = (part: string) => namedSlugs(part, format).some(slug => withdrawn.has(slug));
  const rest = format.entries.reduce((current, entry) => current.replace(entry, item => names(item) ? "" : item), text);
  if (names(rest)) return null;
  const headers = new Headers(response.headers);
  for (const name of ["content-length", "etag", "last-modified"]) headers.delete(name);
  return new Response(rest, { status: 200, headers });
}

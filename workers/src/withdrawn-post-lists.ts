import { postRoutePaths, postSlugForPath } from "../../site/src/lib/public-content-routes";
import { PUBLIC_SITE_ORIGIN } from "../../packages/content-core/src/public-pages";
import type { PublicFeedItem, RssFeed } from "../../packages/content-core/src/rss-feed-packet";
import type { WithdrawnSlugs } from "./durable-post-withdrawals";

/** Asks the CMS whether the content at this path is withdrawn now. */
export type ReadAbsence = (path: string) => Promise<boolean>;

/** The address that identifies an entry, and the elements that can be removed
 * with it. Links inside an article's own text do not identify an entry. */
type Format = { address: RegExp; entries: RegExp[]; copies?: RegExp };
const ADDRESS = String.raw`((?:https://[^/"<]+)?/[^"<?#\s]+)`;
/** A Post in a feed can embed the card of a Program or an Event, which links to it. */
const CARD_LINK = /href=\\?"((?:https:\/\/[^/"<\\]+)?\/[^"<?#\s\\]+)/g;
/** A card links to its own Post by path. A custom link is always a full address. */
const HTML: Format = {
  address: /href="(\/[^"?#\s]+)/g,
  entries: [
    /<li(?: [^>]*)?>\s*<article[\s\S]*?<\/article>\s*<\/li>|<article class="featured-post"[\s\S]*?<\/article>/g,
  ],
};
const FEED: Format = {
  address: new RegExp(`<link>${ADDRESS}`, "g"),
  entries: [/<item>[\s\S]*?<\/item>/g],
  copies: CARD_LINK,
};
const SITEMAP: Format = {
  address: new RegExp(`(?:<loc>|href=")${ADDRESS}`, "g"),
  entries: [/<xhtml:link [^>]*>/g, /<url>[\s\S]*?<\/url>/g],
};
/** The content API and the meaning index. */
const JSON_LIST: Format = { address: new RegExp(`"url":\\s*"${ADDRESS}`, "g"), entries: [], copies: CARD_LINK };
/** A single HTML page, such as a Program: it lists no entries, so it can only prove that it names no withdrawal. */
const PAGE: Format = { address: new RegExp(`(?:href="|"url":\\s*")${ADDRESS}`, "g"), entries: [] };

/** The Programs and Events lists. A menu item that links to the withdrawal goes with it. */
const RECORD_LIST: Format = { address: HTML.address, entries: [/<li(?: [^>]*)?>(?:(?!<li[ >])[\s\S])*?<\/li>/g] };

const MEANING_INDEX_PATH = "/search/meaning-index.json";
const POST_BROWSE =
  /<section\b[^>]*\bdata-posts-browse(?:="[^"]*")?(?:\s[^>]*)?>[\s\S]*?<\/section>|<details\b[^>]*\bdata-post-index-section="bylines"[^>]*>[\s\S]*?<\/details>/g;
const POST_GUID = /^urn:njpbs:content:post:([A-Za-z0-9_-]{1,128})$/;
const RSS_GUID = /<guid(?: [^>]*)?>([^<]+)<\/guid>/;
const NON_POST_GUID = /^urn:njpbs:(?:content:program|video):.+$/;

function formatFor(path: string): Format {
  if (/^\/(?:posts|authors)(?:\/|$)/.test(path)) return HTML;
  if (path === "/feeds/news.xml") return FEED;
  if (/^\/(?:programs|shows|events)\/$/.test(path)) return RECORD_LIST;
  if (path.endsWith("/")) return PAGE;
  return path.startsWith("/sitemap") ? SITEMAP : JSON_LIST;
}
function localPath(address: string): string {
  return address.startsWith(`${PUBLIC_SITE_ORIGIN}/`) ? address.slice(PUBLIC_SITE_ORIGIN.length) : address;
}
function localPostSlug(address: string): string | undefined {
  return postSlugForPath(localPath(address));
}
/** A build writes the public address in each environment, so development copies have it too. */
function namedSlugs(text: string, { address }: Format): string[] {
  return [...text.matchAll(address)].flatMap((match) => localPostSlug(match[1]) ?? []);
}
function namesPage(text: string, { address, copies }: Format, pages: ReadonlySet<string>): boolean {
  return (
    pages.size > 0 &&
    [...text.matchAll(address), ...(copies ? text.matchAll(copies) : [])].some((match) => {
      const path = localPath(match[1]).replace(/\/index\.html$/, "/");
      return pages.has(path) || pages.has(`${path}/`);
    })
  );
}
/** Drops each item of a top-level JSON list that belongs to a withdrawal. The feeds of the RSS catalog name their
 * stories by position in `entries`, so the positions follow the entries that stay. */
function withoutJsonEntries(text: string, withdrawn: (item: unknown) => boolean): string | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const positions = new Map<number, number>();
  if ("entries" in value && Array.isArray(value.entries))
    value.entries.forEach((item, position) => {
      if (!withdrawn(item)) positions.set(position, positions.size);
    });
  const kept = Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      Array.isArray(field) ? field.filter((item) => !withdrawn(item)) : field,
    ]),
  );
  if (Array.isArray(kept.feeds))
    kept.feeds = kept.feeds.map((feed: Partial<RssFeed>) =>
      feed.entries ? { ...feed, entries: feed.entries.flatMap((position) => positions.get(position) ?? []) } : feed,
    );
  return JSON.stringify(kept);
}
function feedItemId(entry: unknown): string {
  const item = entry && typeof entry === "object" && "item" in entry ? entry.item : entry;
  const id = item && typeof item === "object" && "id" in item ? item.id : undefined;
  return typeof id === "string" ? (POST_GUID.exec(id)?.[1] ?? "") : "";
}

function contentFeedPath(path: string): boolean {
  return (
    path === "/api/v1/content.json" ||
    path.startsWith("/api/v1/content/") ||
    path === "/feeds/_catalog.json" ||
    path === "/feeds/_index.json"
  );
}

function contentFeedPostIds(path: string, text: string): string[] | null {
  type Entry = Pick<PublicFeedItem, "type" | "id">;
  const feed = JSON.parse(text) as {
    items?: Entry[];
    entries?: { item: Entry }[];
    pages?: unknown[];
    feeds?: unknown[];
  };
  if (path === "/api/v1/content.json") return Array.isArray(feed.pages) ? [] : null;
  if (path === "/feeds/_index.json") return Array.isArray(feed.feeds) ? [] : null;
  const items = path === "/feeds/_catalog.json" ? feed.entries?.map((entry) => entry.item) : feed.items;
  if (!Array.isArray(items)) return null;
  const ids = [];
  for (const item of items) {
    if (item.type === "program" || item.type === "video") continue;
    const id = item.type === "post" && POST_GUID.exec(item.id)?.[1];
    if (!id) return null;
    ids.push(id);
  }
  return ids;
}

function ownerAbsent(slug: string, readAbsence?: ReadAbsence): Promise<boolean> {
  return readAbsence
    ? Promise.resolve()
        .then(() => readAbsence(postRoutePaths(slug)[0]))
        .catch(() => true)
    : Promise.resolve(true);
}

async function currentlyWithdrawnIds(
  ids: string[],
  catalog: WithdrawnSlugs,
  readAbsence?: ReadAbsence,
): Promise<Set<string>> {
  const candidates = [...new Set(ids)].flatMap((id) => {
    const slug = catalog.postSlugsById.get(id);
    return slug ? [{ id, slug }] : [];
  });
  const absent = await Promise.all(candidates.map(({ slug }) => ownerAbsent(slug, readAbsence)));
  return new Set(candidates.flatMap(({ id }, index) => (absent[index] ? [id] : [])));
}

async function filterRss(text: string, catalog: WithdrawnSlugs, readAbsence?: ReadAbsence): Promise<string | null> {
  const [items] = FEED.entries;
  const guid = (item: string) => RSS_GUID.exec(item)?.[1] ?? "";
  const ids = [];
  for (const [item] of text.matchAll(items)) {
    const value = guid(item);
    if (NON_POST_GUID.test(value)) continue;
    const id = POST_GUID.exec(value)?.[1];
    if (!id) return null;
    ids.push(id);
  }
  const withdrawn = await currentlyWithdrawnIds(ids, catalog, readAbsence);
  return text.replace(items, (item) => (withdrawn.has(POST_GUID.exec(guid(item))?.[1] ?? "") ? "" : item));
}

async function textOf(bytes: ArrayBuffer): Promise<string> {
  const [first, second] = new Uint8Array(bytes);
  // Pagefind fragments are gzip files.
  const body =
    first === 0x1f && second === 0x8b ? new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip")) : bytes;
  return new Response(body).text();
}

function normalizedPath(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || /^\/\/|\\/.test(value)) return null;
  return value.split(/[?#]/, 1)[0].replace(/(?:\/index\.html|\/)$/, "") + "/";
}

/** The withdrawn Pages, and the paths of the withdrawn Posts that these addresses name. */
async function withdrawnPaths(
  addresses: unknown[],
  catalog: WithdrawnSlugs,
  pages: readonly string[],
  readAbsence?: ReadAbsence,
): Promise<Set<string | null>> {
  const slugs = new Set<string>();
  if (catalog.slugs.size > 0)
    for (const address of addresses) {
      const path = normalizedPath(address);
      const slug = path && postSlugForPath(path);
      if (slug && catalog.slugs.has(slug)) slugs.add(slug);
    }
  const withdrawn = new Set(pages.map(normalizedPath));
  await Promise.all(
    [...slugs].map(async (slug) => {
      if (await ownerAbsent(slug, readAbsence)) for (const path of postRoutePaths(slug)) withdrawn.add(path);
    }),
  );
  return withdrawn;
}

const FRAGMENT_PREFIX = "pagefind_dcd";
/** Pagefind reads this as a result file, and the search page leaves it out. */
const WITHDRAWN_FRAGMENT = `${FRAGMENT_PREFIX}${JSON.stringify({
  url: "/",
  content: "",
  word_count: 0,
  filters: {},
  meta: { withdrawn: "true" },
  anchors: [],
})}`;

/** One Pagefind result file holds one page. During a withdrawal, a page with no source mark can
 * hold copied text of the withdrawn item, as Home and the lists do. */
async function withdrawnFragment(
  text: string,
  catalog: WithdrawnSlugs,
  pages: readonly string[],
  sourceRequired: boolean,
  readAbsence?: ReadAbsence,
): Promise<boolean> {
  if (!text.startsWith(FRAGMENT_PREFIX)) throw new Error("Invalid search result file");
  const fragment = JSON.parse(text.slice(FRAGMENT_PREFIX.length)) as { url?: unknown; meta?: { source?: unknown } };
  const url = normalizedPath(fragment.url);
  const source = normalizedPath(fragment.meta?.source);
  if (!url || (sourceRequired && !source)) return true;
  const withdrawn = await withdrawnPaths([url, source], catalog, pages, readAbsence);
  return withdrawn.has(url) || (source !== null && withdrawn.has(source));
}

async function withoutWithdrawnMeaningPassages(
  text: string,
  catalog: WithdrawnSlugs,
  pages: readonly string[],
  readAbsence?: ReadAbsence,
): Promise<string | null> {
  const index = JSON.parse(text);
  if (index?.version !== 1 || index.withdrawalSources !== 1 || !Array.isArray(index.passages)) return null;
  const passages = index.passages as ({ sourcePath?: string; url?: string } | null)[];
  const withdrawn = await withdrawnPaths(
    passages.flatMap((passage) => [passage?.sourcePath, passage?.url]),
    catalog,
    pages,
    readAbsence,
  );
  // Omit unproven passages, including Home and listing excerpts whose
  // containing URL gives no proof about the source of their text.
  index.passages = passages.filter((passage) => {
    const source = normalizedPath(passage?.sourcePath);
    const url = normalizedPath(passage?.url);
    return source && url && !withdrawn.has(source) && !withdrawn.has(url);
  });
  return JSON.stringify(index);
}

/** The links to the outside address of a withdrawn Page. Every public link to such a Page is an `<a>` with
 * that exact address, in a page and in the article text of a feed. */
const LINK = /<a\s(?:"[^"]*"|'[^']*'|[^"'>])*>/g;
const NEW_TAB_NOTICE = /<span class="sr-only"> ?\(opens in (?:a )?new tab\)<\/span>/g;
function linkAddress(tag: string): string | undefined {
  const href = /\shref=(?:"([^"]*)"|'([^']*)')/.exec(tag);
  return (href?.[1] ?? href?.[2])
    ?.replace(/&quot;|&#34;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&(?:amp|#38);/g, "&");
}
/** The text without these links. The words of a link stay; a menu item that is only the link goes. */
function withoutLinksInHtml(html: string, links: ReadonlySet<string>): string {
  const parts: string[] = [];
  let kept = 0;
  for (const match of html.matchAll(LINK)) {
    if (match.index < kept || !links.has(linkAddress(match[0]) ?? "")) continue;
    const start = match.index + match[0].length;
    const end = html.indexOf("</a>", start);
    if (end < 0) throw new Error("A withdrawn link has no end");
    const before = html.slice(kept, match.index);
    const item = /<li(?:\s[^>]*)?>\s*$/.exec(before);
    const itemEnd = /^\s*<\/li>/.exec(html.slice(end + 4, end + 200));
    if (item && itemEnd) {
      parts.push(before.slice(0, item.index));
      kept = end + 4 + itemEnd[0].length;
    } else {
      parts.push(before, html.slice(start, end).replace(NEW_TAB_NOTICE, ""));
      kept = end + 4;
    }
  }
  return kept ? parts.join("") + html.slice(kept) : html;
}
function withoutLinks(path: string, text: string, links: ReadonlySet<string>): string {
  if (!path.endsWith(".json")) return withoutLinksInHtml(text, links);
  let changed = false;
  const value = JSON.parse(text, (_key, field) => {
    if (typeof field !== "string") return field;
    const rest = withoutLinksInHtml(field, links);
    changed ||= rest !== field;
    return rest;
  });
  return changed ? JSON.stringify(value) : text;
}

function withFilteredBody(response: Response, body: string): Response {
  const headers = new Headers(response.headers);
  for (const name of ["content-length", "etag", "last-modified"]) headers.delete(name);
  return new Response(body, { status: 200, headers });
}

/** A list copy without its withdrawn Posts and Pages, and without links to `withdrawnLinks`. Null when the catalog cannot
 * prove coverage or a withdrawal cannot be removed from this format. A current
 * owner can show that a Post was republished after the catalog entry. */
export async function withoutWithdrawnPosts(
  path: string,
  response: Response,
  readWithdrawnSlugs: () => Promise<WithdrawnSlugs>,
  readAbsence?: ReadAbsence,
  requiredRevision = 0,
  withdrawnPages: readonly string[] = [],
  withdrawnLinks: readonly string[] = [],
): Promise<Response | null> {
  if (response.status !== 200 || !response.body) return response;
  const [bytes, catalog] = await Promise.all([response.arrayBuffer(), readWithdrawnSlugs()]);
  if (catalog.withdrawalRevision < requiredRevision) return null;
  const original = await textOf(bytes);
  if (path === MEANING_INDEX_PATH && (requiredRevision > 0 || catalog.slugs.size > 0 || withdrawnPages.length > 0)) {
    const filtered = await withoutWithdrawnMeaningPassages(original, catalog, withdrawnPages, readAbsence);
    if (filtered !== null) return withFilteredBody(response, filtered);
    if (requiredRevision > 0 || withdrawnPages.length > 0) return null;
  }
  if (path.startsWith("/pagefind/fragment/")) {
    return (await withdrawnFragment(original, catalog, withdrawnPages, requiredRevision > 0, readAbsence))
      ? withFilteredBody(response, WITHDRAWN_FRAGMENT)
      : new Response(bytes, response);
  }
  const format = formatFor(path);
  const text = withdrawnLinks.length ? withoutLinks(path, original, new Set(withdrawnLinks)) : original;
  // With the addresses of every withdrawal, and no Post among them, the Post entries are all current.
  const postsWithdrawn = requiredRevision > 0 && (catalog.slugs.size > 0 || !withdrawnLinks.length);
  const useIds = (requiredRevision > 0 || catalog.postSlugsById.size > 0) && (format === FEED || contentFeedPath(path));
  let identifiedText = text;
  if (useIds) {
    if (format === FEED) {
      const filtered = await filterRss(text, catalog, readAbsence);
      if (filtered === null) return null;
      identifiedText = filtered;
    } else {
      const ids = contentFeedPostIds(path, text);
      if (!ids) return null;
      const withdrawn = await currentlyWithdrawnIds(ids, catalog, readAbsence);
      const filtered = withdrawn.size ? withoutJsonEntries(text, (entry) => withdrawn.has(feedItemId(entry))) : text;
      if (filtered === null) return null;
      identifiedText = filtered;
    }
  }
  // Browse tiles and facets use Post data without linking back to the Post.
  if (postsWithdrawn && format === HTML) identifiedText = text.replace(POST_BROWSE, "");
  // Some generated entries use a custom destination instead of their Post
  // address. A slug catalog cannot prove that such an entry survived a withdrawal.
  if (
    postsWithdrawn &&
    format === HTML &&
    format.entries.some((pattern) =>
      [...identifiedText.matchAll(pattern)].some(([entry]) => !namedSlugs(entry, format).length),
    )
  )
    return null;
  const identities = useIds ? [] : namedSlugs(identifiedText, format);
  const named = [...new Set(identities)].filter((slug) => catalog.slugs.has(slug));
  const absent = await Promise.all(named.map((slug) => ownerAbsent(slug, readAbsence)));
  const withdrawn = new Set(named.filter((_, index) => absent[index]));
  const pages = new Set(withdrawnPages);
  const names = (part: string) =>
    namedSlugs(part, format).some((slug) => withdrawn.has(slug)) || namesPage(part, format, pages);
  if (identifiedText === text && !names(text))
    return text === original ? new Response(bytes, response) : withFilteredBody(response, text);
  // A search passage can hold another item's text under its own
  // address, so a JSON copy that names a withdrawal is never served.
  if (format === JSON_LIST && names(identifiedText)) {
    if (!contentFeedPath(path)) return null;
    const filtered = withoutJsonEntries(identifiedText, (item) => names(JSON.stringify(item)));
    return filtered === null || names(filtered) ? null : withFilteredBody(response, filtered);
  }
  const rest = format.entries.reduce(
    (current, entry) => current.replace(entry, (item) => (names(item) ? "" : item)),
    identifiedText,
  );
  if (names(rest)) return null;
  return withFilteredBody(response, rest);
}

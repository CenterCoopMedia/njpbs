import { escapeHtml } from "../../packages/content-core/src/safe-href";
import { pageLinksHtml } from "../../packages/content-core/src/page-links";
import { POSTS_PER_PAGE, postIndexView, type PostIndexView } from "../../packages/content-core/src/posts-index-view";

const LIST_PATH = "/posts/";
const PAGE_PATH = /^\/posts\/page\/([1-9]\d{0,3})\/$/;
const ITEM = /<li\b[^>]*\bdata-post-index-item\b[^>]*>/g;
const BROWSE = /<section\b[^>]*\bdata-posts-browse\b[^>]*>[\s\S]*?<\/section>/;
const BYLINES = /<details\b[^>]*\bdata-post-index-section="bylines"[^>]*>[\s\S]*?<\/details>/;
const COUNT = /(<p\b[^>]*\bdata-post-index-count\b[^>]*>)[^<]*(<\/p>)/;
const ROOT = /<section\b[^>]*\bdata-post-index(?=[\s>])/;

const ENTITIES: Record<string, string> = {
  quot: '"',
  "#34": '"',
  "#39": "'",
  "#x27": "'",
  lt: "<",
  gt: ">",
  amp: "&",
  "#38": "&",
};
const unescapeHtml = (text: string) =>
  text.replace(/&(quot|#34|#39|#x27|lt|gt|amp|#38);/g, (_match, name: string) => ENTITIES[name]);

const ATTRIBUTES = { category: "data-post-categories", tag: "data-post-tags", by: "data-post-credits" } as const;
/** The same comparison as the script of the page (posts-index-script.ts). */
function matches(tag: string, { filter, value }: NonNullable<PostIndexView["filter"]>): boolean {
  const [, stored = "[]"] = new RegExp(`\\s${ATTRIBUTES[filter]}="([^"]*)"`).exec(tag) ?? [];
  const expected = value.toLocaleLowerCase("en-US");
  return (JSON.parse(unescapeHtml(stored)) as string[]).some(
    (candidate) => candidate.toLocaleLowerCase("en-US").trim() === expected,
  );
}

const number = (value: number) => value.toLocaleString("en-US");

export type PostsPage = { html: string } | "missing" | null;

/** One page of the complete list of Posts. "missing" is a page past the end. Null means that the list has another
 * form than expected, and that the reader gets it whole. */
export function postsPageHtml(list: string, { filter, page }: PostIndexView): PostsPage {
  const items = [...list.matchAll(ITEM)];
  if (!items.length) return page > 1 ? "missing" : null;
  const start = items[0].index;
  const end = list.indexOf("</ol>", items.at(-1)!.index);
  if (end < 0 || !COUNT.test(list) || !ROOT.test(list)) return null;
  const wanted = items.flatMap((item, index) => (!filter || matches(item[0], filter) ? [index] : []));
  const pages = Math.max(1, Math.ceil(wanted.length / POSTS_PER_PAGE));
  if (page > pages) return "missing";
  if (pages === 1 && !filter) return null;
  const first = (page - 1) * POSTS_PER_PAGE;
  const shown = wanted.slice(first, first + POSTS_PER_PAGE).map((index, position) => {
    const item = list.slice(items[index].index, items[index + 1]?.index ?? end);
    // The complete list loads only the photos of its own first two cards at once.
    return position < 2 ? item.replace('loading="lazy"', 'loading="eager"') : item;
  });
  const query = filter ? new URLSearchParams([[filter.filter, filter.value]]).toString() : "";
  const links = pageLinksHtml({
    page,
    pages,
    href: (to) =>
      filter
        ? escapeHtml(`${LIST_PATH}?${query}${to > 1 ? `&page=${to}` : ""}`)
        : `${LIST_PATH}${to > 1 ? `page/${to}/` : ""}`,
    previous: "Newer Posts",
    next: "Older Posts",
  });
  const total = `${number(wanted.length)} ${wanted.length === 1 ? "Post" : "Posts"}`;
  const count = pages > 1 ? `${number(first + 1)}–${number(first + shown.length)} of ${total}` : total;
  let before = list.slice(0, start).replace(ROOT, (tag) => `${tag} data-post-index-counted`);
  before = before.replace(COUNT, (_match, open: string, close: string) => `${open}${count}${close}`);
  if (page > 1) {
    before = before.replace(BROWSE, "").replace(BYLINES, "");
    if (!filter)
      before = before
        .replace(/<title>Posts\b/, `<title>Posts, page ${page}`)
        .replace(/(<meta (?:property="og:title"|name="twitter:title") content=")Posts\b/g, `$1Posts, page ${page}`)
        .replace(
          /(<link rel="canonical" href="|<meta property="og:url" content=")([^"]*)\/posts\/"/g,
          `$1$2${LIST_PATH}page/${page}/"`,
        );
  }
  return { html: `${before}${shown.join("")}</ol>${links}${list.slice(end + "</ol>".length)}` };
}

/** `/posts/`, its pages and its filters, from the one complete list that the publisher makes. The list is current and
 * without withdrawn Posts before this step, so every page is too. */
export async function servePostsPage(
  request: Request,
  read: (request: Request) => Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url);
  const [, pathPage] = PAGE_PATH.exec(url.pathname) ?? [];
  // A release proof compares the complete list with the bytes of the publisher.
  if (
    (url.pathname !== LIST_PATH && !pathPage) ||
    !["GET", "HEAD"].includes(request.method) ||
    url.searchParams.has("cms-code")
  )
    return read(request);
  if (pathPage === "1") return Response.redirect(new URL(`${LIST_PATH}${url.search}`, url).href, 301);
  const asked = postIndexView(url.searchParams);
  const view = pathPage ? { ...asked, page: Number(pathPage) } : asked;
  if (request.method === "HEAD" && view.page === 1) return read(request);
  const headers = new Headers(request.headers);
  for (const name of ["if-none-match", "if-modified-since", "range"]) headers.delete(name);
  const response = await read(new Request(new URL(LIST_PATH, url), { method: "GET", headers }));
  if (response.status !== 200 || !response.headers.get("content-type")?.startsWith("text/html")) return response;
  const list = await response.text();
  let page: PostsPage = null;
  try {
    page = postsPageHtml(list, view);
  } catch (error) {
    console.error("posts-page-cut-failed", { message: error instanceof Error ? error.message : "unknown" });
  }
  // No file has the address of a page, so this read is the "not found" answer of the site.
  if (page === "missing") return read(new Request(new URL(`${LIST_PATH}page/${view.page}/`, url), request));
  const answered = new Headers(response.headers);
  for (const name of ["content-length", "etag", "last-modified", "x-njpbs-html-sha256"]) answered.delete(name);
  return new Response(request.method === "HEAD" ? null : (page?.html ?? list), { status: 200, headers: answered });
}

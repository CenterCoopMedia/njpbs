import { formatEditorialDate } from "../../packages/content-core/src/editorial-date-format";
import { unconditionalAssetRequest } from "./public-worker";
import type { SpotlightSearch, SpotlightSearchReply } from "../../cms-api/src/spotlight-stories";

const SITE_SEARCH_PATH = "/search/";
const ARCHIVE_SEARCH_PATH = "/search/spotlight-archive/";

/** On a phone the form fills the screen, so a search opens the page at its results. */
const RESULTS = "#search-results";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** The search that an address asks for. A value that no form sends counts as empty. */
export function archiveSearchOf(params: URLSearchParams): SpotlightSearch {
  const text = (name: string) => (params.get(name) ?? "").trim().slice(0, 200);
  const query = text("q");
  const sort = text("sort");
  return {
    query,
    topic: text("topic"),
    year: /^\d{4}$/.test(text("year")) ? text("year") : "",
    sort: sort === "newest" || !query ? "newest" : "best",
    page: /^[1-9]\d{0,3}$/.test(text("page")) ? Number(text("page")) : 1,
  };
}

function pageAddress(search: SpotlightSearch, page: number): string {
  const values = { q: search.query, topic: search.topic, year: search.year, sort: search.query && search.sort };
  const params = new URLSearchParams(Object.entries(values).filter(([, value]) => value));
  if (page > 1) params.set("page", String(page));
  return escapeHtml(`${ARCHIVE_SEARCH_PATH}?${params}${RESULTS}`);
}

type Reply = SpotlightSearchReply | { retryAfterSeconds: number } | null;

function statusText(search: SpotlightSearch, reply: Reply): string {
  if (!reply) return "The search does not answer now. Try again in a few minutes.";
  if ("retryAfterSeconds" in reply)
    return `Too many searches from your connection. Try again in ${reply.retryAfterSeconds} seconds.`;
  const words = search.query && ` for ${/["“”]/.test(search.query) ? search.query : `“${search.query}”`}`;
  if (!reply.total) return `No stories${words}. Try a different search term or filter.`;
  const count = `${reply.total.toLocaleString("en-US")} ${reply.total === 1 ? "story" : "stories"}${words}.`;
  return reply.pages > 1 ? `${count} Page ${search.page} of ${reply.pages.toLocaleString("en-US")}.` : count;
}

function resultItems({ stories }: SpotlightSearchReply): string {
  return stories
    .map(({ slug, title, date, byline, summary }) => {
      const time = `<time datetime="${escapeHtml(date)}">${escapeHtml(formatEditorialDate(date) ?? "")}</time>`;
      const line = `<small>${byline ? `${escapeHtml(byline)} · ` : ""}${time}</small>`;
      return `<li><h2><a href="/njspotlight/${escapeHtml(slug)}/">${escapeHtml(title)}</a></h2>${line}${summary ? `<p>${escapeHtml(summary)}</p>` : ""}</li>`;
    })
    .join("");
}

const option = (value: string, label: string, selected: string) =>
  `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(label)}</option>`;

/**
 * Put the form values and the results into the archive search page of the site build. The page keeps
 * its design, and it works without a script: the form and the page links are plain addresses.
 */
function withResults(page: Response, search: SpotlightSearch, reply: Reply): Response {
  const found = reply && "stories" in reply ? reply : null;
  // The styles of a built component apply only to elements with its mark.
  let mark = "";
  const text = (value: string) => ({ element: (element: Element) => void element.setInnerContent(value) });
  const remove = { element: (element: Element) => void element.remove() };
  const select = (name: string, all: string, values: readonly string[], selected: string) => ({
    element(element: Element) {
      // A link from a story can ask for a tag. The list has only the sections, and the form must keep the tag.
      const choices = selected && !values.includes(selected) ? [selected, ...values] : values;
      element.setAttribute("name", name);
      if (choices.length) element.removeAttribute("disabled");
      element.setInnerContent(
        option("", all, selected) + choices.map((value) => option(value, value, selected)).join(""),
        { html: true },
      );
    },
  });
  const pageLink = (target: number, label: string, rel: string) =>
    found && target >= 1 && target <= found.pages
      ? `<a class="btn btn--ghost" rel="${rel}" href="${pageAddress(search, target)}">${label}</a> `
      : "";
  return new HTMLRewriter()
    .on("[data-site-search]", {
      element(element) {
        mark = [...element.attributes].find(([name]) => name.startsWith("data-astro-cid"))?.[0] ?? "";
        // Without this attribute, the script of the page leaves the form alone.
        element.removeAttribute("data-site-search");
      },
    })
    .on("[data-archive-search] noscript, [data-archive-search] [data-search-more]", remove)
    .on('[data-archive-search] form[role="search"]', {
      element: (element) => void element.setAttribute("action", ARCHIVE_SEARCH_PATH + RESULTS),
    })
    .on("#site-search-query", { element: (element) => void element.setAttribute("value", search.query) })
    .on("[data-archive-search] #search-hint", text("Use quotation marks to find words exactly as written."))
    .on('[data-archive-search] button[type="reset"]', {
      element(element) {
        element.replace(`<a class="btn btn--ghost" href="${ARCHIVE_SEARCH_PATH}">Clear</a>`, { html: true });
      },
    })
    .on('[data-search-filter="archive-topic"]', select("topic", "All topics", found?.topics ?? [], search.topic))
    .on('[data-search-filter="archive-year"]', select("year", "All years", found?.years ?? [], search.year))
    .on("[data-archive-search] .search-filter-controls", {
      element(element) {
        const options = option("best", "Best match first", search.sort) + option("newest", "Newest first", search.sort);
        element.append(
          `<div ${mark}><label ${mark} for="site-search-sort">Order</label><select ${mark} id="site-search-sort" name="sort">${options}</select></div>`,
          { html: true },
        );
      },
    })
    .on("[data-archive-search] .search-status", {
      element(element) {
        element.setAttribute("id", RESULTS.slice(1));
        // The header of the site stays at the top of the window.
        element.setAttribute("style", "scroll-margin-top: 7rem");
        element.setInnerContent(statusText(search, reply));
      },
    })
    .on("[data-archive-search] .search-results", {
      element(element) {
        if (!found) return;
        element.setInnerContent(resultItems(found), { html: true });
        const links =
          pageLink(search.page - 1, "Previous page", "prev") + pageLink(search.page + 1, "Next page", "next");
        if (links) element.after(`<nav aria-label="Pages of results">${links}</nav>`, { html: true });
      },
    })
    .transform(page);
}

const isSearch = (request: Request) =>
  request.method === "GET" && [SITE_SEARCH_PATH, ARCHIVE_SEARCH_PATH].includes(new URL(request.url).pathname);

/** The request for the built page. The Worker changes that page, so it needs all of it each time. */
export const archiveSearchPageRequest = (request: Request) =>
  isSearch(request) ? unconditionalAssetRequest(request) : request;

/**
 * The search of the NJ Spotlight archive, in the page that the site build made. The caller supplies
 * `search` only on development until the move is approved (#1395). The site search page gets a mark,
 * so its script also asks for NJ Spotlight stories.
 */
export async function archiveSearchResponse(
  request: Request,
  served: Promise<Response>,
  search?: (search: SpotlightSearch, address: string) => Promise<Reply>,
): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  if (!search || !isSearch(request)) return served;
  const wanted = archiveSearchOf(searchParams);
  const answer =
    pathname === ARCHIVE_SEARCH_PATH
      ? search(wanted, request.headers.get("cf-connecting-ip") ?? "missing").catch(() => null)
      : null;
  const page = await served;
  if (page.status !== 200) return page;
  // The tag belongs to the built page. With it, a browser would keep another search.
  const headers = new Headers(page.headers);
  headers.delete("etag");
  headers.set("cache-control", "private, no-store");
  if (!answer)
    return new HTMLRewriter()
      .on("[data-site-search]", {
        element: (element) => void element.setAttribute("data-spotlight-search", ARCHIVE_SEARCH_PATH),
      })
      .transform(new Response(page.body, { headers }));
  const reply = await answer;
  const limited = reply && "retryAfterSeconds" in reply;
  if (limited) headers.set("retry-after", String(reply.retryAfterSeconds));
  return withResults(new Response(page.body, { status: limited ? 429 : reply ? 200 : 503, headers }), wanted, reply);
}

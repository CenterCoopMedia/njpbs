import { expect, it, vi } from "vitest";
import { archiveSearchOf, archiveSearchPageRequest, archiveSearchResponse } from "../workers/src/public-archive-search";

const page = (archive = true) => new Response(`<div data-site-search ${archive ? "data-archive-search" : ""} data-astro-cid-x1><noscript>Needs JavaScript</noscript>
<form role="search"><input id="site-search-query" name="q"><button type="submit">Search</button><button type="reset">Clear</button><p id="search-hint">Results appear as you type.</p>
<div class="search-filter-controls"><select data-search-filter="archive-topic" disabled><option value="">All topics</option></select><select data-search-filter="archive-year" disabled></select></div></form>
<p class="search-status"></p><ol class="search-results"></ol><button data-search-more hidden>More</button></div>`,
  { headers: { "content-type": "text/html", etag: '"built"', "cache-control": "public" } });
const reply = { total: 41, pages: 3, topics: ["Arts & Entertainment", "Budget"], years: ["2020", "2019"],
  stories: [{ slug: "rail-road", title: "Rail <b> road", date: "2020-05-01", byline: "Ann Reed", summary: "" }] };
const answer = (address: string, search?: Parameters<typeof archiveSearchResponse>[2], served = page()) =>
  archiveSearchResponse(new Request(`https://example.org${address}`), Promise.resolve(served), search);

it("puts the results and the choices of the reader into the built page", async () => {
  const search = vi.fn(async () => reply);
  const response = await answer("/search/spotlight-archive/?q=%22rail%22+%3Cb%3E&topic=Budget&year=2020&page=2", search);
  expect(search).toHaveBeenCalledWith({ query: '"rail" <b>', topic: "Budget", year: "2020", sort: "best", page: 2 }, "missing");
  expect([response.status, response.headers.get("etag"), response.headers.get("cache-control")]).toEqual([200, null, "private, no-store"]);
  const html = await response.text();
  expect(html).toContain('<h2><a href="/njspotlight/rail-road/">Rail &lt;b&gt; road</a></h2><small>Ann Reed · <time datetime="2020-05-01">');
  expect(html).toContain("41 stories for \"rail\" &lt;b&gt;. Page 2 of 3.");
  expect(html).toContain('name="topic"><option value="">All topics</option><option value="Arts &amp; Entertainment">Arts &amp; Entertainment</option><option value="Budget" selected>');
  expect(html).toContain('<option value="2020" selected>2020</option>');
  expect(html).toContain('rel="prev" href="/search/spotlight-archive/?q=%22rail%22+%3Cb%3E&amp;topic=Budget&amp;year=2020&amp;sort=best#search-results">');
  expect(html).toContain("&amp;page=3#search-results\">Next page");
  expect(html).toContain('<select data-astro-cid-x1 id="site-search-sort" name="sort"><option value="best" selected>');
  for (const gone of ["data-site-search", "noscript", "disabled", 'type="reset"', "as you type", "data-search-more"])
    expect(html).not.toContain(gone);
});

it("keeps a tag that the list of topics does not have", async () => {
  const html = await (await answer("/search/spotlight-archive/?topic=Newark", async () => reply)).text();
  expect(html).toContain('<option value="">All topics</option><option value="Newark" selected>Newark</option>');
});

it("says in plain words why there are no results, and keeps the form", async () => {
  const text = async (response: Response) => [response.status, /search-status"[^>]*>([^<]*)/.exec(await response.text())![1]];
  const none = async () => ({ ...reply, total: 0, pages: 0, stories: [] });
  expect(await text(await answer("/search/spotlight-archive/?q=xyz", none))).toEqual([200, "No stories for “xyz”. Try a different search term or filter."]);
  const failed = async () => { throw new Error("unavailable"); };
  expect(await text(await answer("/search/spotlight-archive/", failed))).toEqual([503, "The search does not answer now. Try again in a few minutes."]);
  expect(await text(await answer("/search/spotlight-archive/", async () => null))).toEqual([503, "The search does not answer now. Try again in a few minutes."]);
  const limited = await answer("/search/spotlight-archive/", async () => ({ retryAfterSeconds: 7 }));
  expect(limited.headers.get("retry-after")).toBe("7");
  expect(await text(limited)).toEqual([429, "Too many searches from your connection. Try again in 7 seconds."]);
});

it("gives the site search the address, and leaves production and other pages as they are", async () => {
  const search = vi.fn(async () => reply);
  expect(await (await answer("/search/", search, page(false))).text()).toContain('data-spotlight-search="/search/spotlight-archive/"');
  for (const [address, use] of [["/search/", undefined], ["/search/spotlight-archive/", undefined], ["/es/search/", search]] as const) {
    const built = page();
    expect(await answer(address, use, built)).toBe(built);
  }
  expect(search).not.toHaveBeenCalled();
});

it("asks for the complete built page, also when the browser has a copy", () => {
  const headers = { "if-none-match": '"built"', range: "bytes=0-9", accept: "text/html" };
  const sent = (path: string) => [...archiveSearchPageRequest(new Request(`https://example.org${path}`, { headers })).headers.keys()];
  expect(sent("/search/")).toEqual(["accept"]);
  expect(sent("/search/spotlight-archive/?q=a")).toEqual(["accept"]);
  expect(sent("/about/")).toEqual(["accept", "if-none-match", "range"]);
});

it("reads only values that the form can send", () => {
  const read = (query: string) => archiveSearchOf(new URLSearchParams(query));
  expect(read("year=20x&page=0&sort=best")).toEqual({ query: "", topic: "", year: "", sort: "newest", page: 1 });
  expect(read(`q=${"a".repeat(300)}&sort=newest&page=12`)).toEqual({ query: "a".repeat(200), topic: "", year: "", sort: "newest", page: 12 });
});

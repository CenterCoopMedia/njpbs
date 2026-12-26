import { expect, it } from "vitest";
import { createNoBuildPostWorker } from "../workers/src/no-build-post-worker";
import { archiveSearchResponse } from "../workers/src/public-archive-search";
import { servePublicRequest } from "../workers/src/public-worker";

const sha = "a".repeat(40);
const item = (n: number) =>
  `<li data-post-index-item data-post-categories="[&quot;${n % 2 ? "News" : "Arts"}&quot;]" data-post-tags="[&quot;Budget&quot;]"><a href="/posts/p${n}/">${n}</a></li>`;
const list = `<!doctype html><html><head><title>Posts</title></head><body><section data-post-index><p data-post-index-count>50 Posts</p><ol>${Array.from({ length: 50 }, (_, n) => item(n + 1)).join("")}</ol></section></body></html>`;
const searchPage = `<!doctype html><html><head></head><body><div data-site-search data-archive-search><form role="search"><input id="site-search-query" name="q"></form><p class="search-status"></p><ol class="search-results"></ol></div></body></html>`;
const feed = (kind: string, label: string, path: string) => ({ kind, label, title: `${label} feed`, summary: label, path, page: "/posts/", entries: [0] });
const feeds = JSON.stringify({ origin: "https://njpbs.org/",
  feeds: [feed("section", "News", "/feeds/news-section.xml"), feed("topic", "Budget", "/feeds/topics/budget.xml")],
  entries: [{ xml: "<item></item>", url: "https://njpbs.org/posts/p1/", modifiedAt: "2026-12-16T12:00:00.000Z" }] });

/** The layers of the public Worker over one store. The list of Posts has a stored copy. The search page is a built file. */
function site() {
  const entries = new Map<string, Response>();
  const cache = {
    match: async (key: RequestInfo | URL) => entries.get((key as Request).url)?.clone(),
    put: async (key: RequestInfo | URL, response: Response) =>
      void entries.set((key as Request).url, new Response(await response.arrayBuffer(), response)),
  };
  const noBuildPosts = createNoBuildPostWorker({
    rendererSha: sha,
    cache,
    render: async () => "",
    fetchAsset: async () => new Response(null, { status: 404 }),
    getDecision: async (path) => {
      if (path.startsWith("/search/")) return { kind: "pass" };
      const body = path === "/posts/" ? list : feeds;
      return { kind: "background", status: 200, bytes: btoa(body), headers: {
        "content-type": path.endsWith(".json") ? "application/json" : "text/html; charset=utf-8",
        "x-njpbs-admission-revision": "1", "x-njpbs-background-assets": "verified",
        "x-njpbs-background-renderer-sha": sha, "x-njpbs-background-purge-tag": "njpbs-post-background" } };
    },
  });
  const search = async ({ query }: { query: string }) => ({ total: 1, pages: 1, topics: [], years: [],
    stories: [{ slug: "one", title: `Result for ${query || "all"}`, date: "2020-05-01", byline: "", summary: "" }] });
  return async (address: string, headers = {}) => {
    const request = new Request(`https://njpbs.org${address}`, { headers });
    const response = await archiveSearchResponse(request, servePublicRequest(request, {
      noBuildPosts, fetchAsset: async () => new Response(searchPage, { headers: { "content-type": "text/html" } }), getPublishedPage: async () => null }), search);
    return { body: await response.text(), cache: response.headers.get("x-njpbs-background-cache") };
  };
}

// Three readers of the query (#1771). A stored copy never holds the answer of one of them.
it.each([
  ["/posts/", "category=News", "1–40 of 50 Posts", "25 Posts", "HIT"],
  ["/posts/", "tag=Budget", "1–40 of 50 Posts", 'title="Budget feed" href="/feeds/topics/budget.xml"', "HIT"],
  ["/search/spotlight-archive/", "q=rail", "Result for all", "Result for rail", null],
])("keeps %s and its answer for ?%s apart", async (path, query, plainText, filteredText, cache) => {
  for (const first of [query, `${query}&utm_source=newsletter`, "utm_source=newsletter", ""]) {
    const read = site();
    await read(first ? `${path}?${first}` : path, { cookie: "_ga=GA1.1.1.1" });
    const plain = await read(path);
    expect(plain.body, first).toContain(plainText);
    expect(plain.body, first).not.toContain(filteredText);
    for (const address of [`${path}?${query}`, `${path}?${query}&utm_source=newsletter`]) {
      const filtered = await read(address);
      expect(filtered.body, address).toContain(filteredText);
      expect(filtered.body, address).not.toBe(plain.body);
    }
    const campaign = await read(`${path}?utm_source=newsletter&utm_medium=email&vgo_ee=x`, { cookie: "_ga=GA1.1.1.1" });
    expect(campaign, first).toEqual({ body: plain.body, cache });
    expect(await read(path), first).toEqual({ body: plain.body, cache });
  }
});

it("asks the origin for a name that is not in the list", async () => {
  const read = site();
  await read("/authors/");
  for (const query of ["q=rail", "cms-code=1", "utm_source=a&member=1", "utm=1", "xutm_source=1", "by=Ann", "program=x", "all=1", "view=table", "pg=2", "referrer=x", "towns=1"])
    expect((await read(`/authors/?${query}`)).cache, query).toBe("BYPASS");
  for (const name of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "mc_cid", "mc_eid", "ct", "gclid",
    "gad_source", "gad_campaignid", "gbraid", "wbraid", "vgo_ee", "fbclid", "msclkid", "trk", "clcn", "_ga", "_gl", "__twitter_impression", "town"])
    expect((await read(`/authors/?${name}=1`)).cache, name).toBe("HIT");
});

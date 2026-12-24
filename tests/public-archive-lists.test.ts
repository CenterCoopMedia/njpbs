import { expect, it, vi } from "vitest";
import { archiveListResponse, withArchiveSitemap, type ArchiveListReaders } from "../workers/src/public-archive-lists";

const story = {
  guid: "https://www.njspotlightnews.org/?post_type=podcast&p=12", slug: "rail-road", title: 'Rail & "road" <2026>', summary: "One line.",
  byline: "Ann Reed, Bo Lee", publishedAt: "2026-12-23T18:36:00Z", modifiedAt: "2026-12-23T20:30:24.000Z", topics: ["Transportation", "Rail & bus"],
  image: { url: "https://media.example.org/a.jpg", mimeType: "image/jpeg", width: 1920, height: 1080 },
};
const none = async () => null;
const cache = { match: async () => undefined, put: async () => {} };
const list = (path: string, readers: Partial<ArchiveListReaders>, method = "GET", kept: Pick<Cache, "match" | "put"> = cache) =>
  archiveListResponse(new Request(`https://example.org${path}`, { method }), { feed: none, topicFeed: none, years: none, stories: none, authors: none, topics: none, ...readers }, kept);
const get = (path: string, feed: ArchiveListReaders["feed"], method = "GET") => list(path, { feed }, method);

it("writes the fields of the old feed, with the old IDs and the new addresses", async () => {
  const response = await get("/njspotlight/feed/", async () => [story, { ...story, byline: "", image: null }]);
  expect(response!.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
  const xml = await response!.text();
  expect(xml).toContain('<atom:link href="https://example.org/njspotlight/feed/" rel="self"');
  expect(xml).toContain("<lastBuildDate>Wed, 23 Dec 2026 20:30:24 GMT</lastBuildDate>");
  expect(xml).toContain("<title>Rail &amp; &quot;road&quot; &lt;2026&gt;</title><link>https://example.org/njspotlight/rail-road/</link>"
    + '<guid isPermaLink="false">https://www.njspotlightnews.org/?post_type=podcast&amp;p=12</guid><description>One line.</description>'
    + "<pubDate>Wed, 23 Dec 2026 18:36:00 GMT</pubDate><dc:creator>Ann Reed, Bo Lee</dc:creator>"
    + "<category>Transportation</category><category>Rail &amp; bus</category>"
    + '<media:content url="https://media.example.org/a.jpg" type="image/jpeg" medium="image" width="1920" height="1080"/></item>');
  expect([xml.match(/<item>/g)!.length, xml.match(/<dc:creator>/g)!.length, xml.match(/<media:content/g)!.length]).toEqual([2, 1, 1]);
  expect(await (await get("/njspotlight/feed/", async () => [story], "HEAD"))!.text()).toBe("");
});

it("asks a feed reader to come back when there is no answer, and leaves other addresses alone", async () => {
  const failures = [async () => null, async () => [], async () => { throw new Error("unavailable"); }, async () => ({ retryAfterSeconds: 9 })];
  const answers = await Promise.all(failures.map(read => get("/njspotlight/feed/", read)));
  expect(answers.map(answer => [answer!.status, answer!.headers.get("retry-after")])).toEqual([[503, "60"], [503, "60"], [503, "60"], [429, "9"]]);
  const read = vi.fn(async () => [story]);
  expect(await get("/njspotlight/rail-road/", read)).toBeNull();
  expect(await get("/njspotlight/feed/", read, "POST")).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it("gives a topic its own feed", async () => {
  const path = "/njspotlight/topics/rail-and-bus/feed/";
  const topicFeed = vi.fn(async () => ({ name: "Rail & bus", stories: [story] }));
  const response = await list(path, { topicFeed });
  expect(topicFeed).toHaveBeenCalledWith("rail-and-bus", "missing");
  expect(response!.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
  const xml = await response!.text();
  expect(xml).toContain("<title>Rail &amp; bus | NJ Spotlight News</title><link>https://example.org/njspotlight/topics/rail-and-bus/</link>");
  expect(xml).toContain(`<atom:link href="https://example.org${path}" rel="self"`);
  expect(xml).toContain('<guid isPermaLink="false">https://www.njspotlightnews.org/?post_type=podcast&amp;p=12</guid>');
  const answer = async (read: ArchiveListReaders["topicFeed"]) => (await list(path, { topicFeed: read }))?.status;
  expect(await answer(async () => ({ name: "Rail & bus", stories: [] }))).toBe(200);
  expect(await answer(async () => ({ name: "", stories: [] }))).toBeUndefined();
  expect(await answer(none)).toBe(503);
  expect(await answer(async () => { throw new Error("unavailable"); })).toBe(503);
  expect(await answer(async () => ({ retryAfterSeconds: 9 }))).toBe(429);
  expect(await list("/njspotlight/topics/Rail/feed/", { topicFeed })).toBeNull();
});

it("lists the years and the authors, and the stories of one year", async () => {
  const index = await list("/njspotlight/sitemap.xml", { years: async () => [{ year: "2026", modifiedAt: story.modifiedAt }] });
  expect(index!.headers.get("content-type")).toBe("application/xml; charset=utf-8");
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const space = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
  expect(await index!.text()).toBe(`${head}<sitemapindex ${space}><sitemap><loc>https://example.org/njspotlight/sitemap-2026.xml</loc>`
    + "<lastmod>2026-12-23T20:30:24.000Z</lastmod></sitemap><sitemap><loc>https://example.org/njspotlight/sitemap-authors.xml</loc></sitemap>"
    + "<sitemap><loc>https://example.org/njspotlight/sitemap-topics.xml</loc></sitemap></sitemapindex>\n");
  const stories = vi.fn(async (year: string) => year === "2026" ? [story] : []);
  expect(await (await list("/njspotlight/sitemap-2026.xml", { stories }))!.text()).toBe(`${head}<urlset ${space}>`
    + "<url><loc>https://example.org/njspotlight/rail-road/</loc><lastmod>2026-12-23T20:30:24.000Z</lastmod></url></urlset>\n");
  expect(stories).toHaveBeenCalledWith("2026", "missing");
  expect(await list("/njspotlight/sitemap-1999.xml", { stories })).toBeNull();
  expect(await (await list("/njspotlight/sitemap-topics.xml", { topics: async () => ["water"] }))!.text()).toContain(
    "<url><loc>https://example.org/njspotlight/topics/</loc></url><url><loc>https://example.org/njspotlight/topics/water/</loc></url>");
});

it("reads the authors once a day", async () => {
  const copies = new Map<string, Response>();
  const kept = {
    // The zone can give a copy a longer browser time (#2104).
    match: async (key: RequestInfo | URL) => {
      const copy = copies.get((key as Request).url)?.clone();
      copy?.headers.set("cache-control", "public, max-age=172800");
      return copy;
    },
    put: async (key: RequestInfo | URL, response: Response) => void copies.set((key as Request).url, response),
  };
  const authors = vi.fn(async () => ["/authors/ann-reed/", "/authors/lee-park/njspotlight/"]);
  const path = "/njspotlight/sitemap-authors.xml";
  const first = await list(`${path}?a=1`, { authors }, "GET", kept);
  expect(first!.headers.get("cache-control")).toBe("public, max-age=86400");
  const xml = await first!.text();
  expect(xml).toContain("<url><loc>https://example.org/authors/ann-reed/</loc></url><url><loc>https://example.org/authors/lee-park/njspotlight/</loc></url>");
  const second = await list(`${path}?a=2`, { authors }, "GET", kept);
  expect(second!.headers.get("cache-control")).toBe("public, max-age=86400");
  expect(await second!.text()).toBe(xml);
  expect(authors).toHaveBeenCalledTimes(1);
  expect((await list(path, { authors: none }))!.status).toBe(503);
  const broken = async () => { throw new Error("no cache"); };
  expect((await list(path, { authors }, "GET", { match: broken, put: broken }))!.status).toBe(200);
});

it("names the sitemap in robots.txt and leaves other pages as they are", async () => {
  const robots = await withArchiveSitemap(new Request("https://example.org/robots.txt"), new Response("User-agent: *\nAllow: /\n", { headers: { etag: "a" } }));
  expect(await robots.text()).toBe("User-agent: *\nAllow: /\nSitemap: https://example.org/njspotlight/sitemap.xml\n");
  expect(robots.headers.has("etag")).toBe(false);
  const page = new Response("page");
  expect(await withArchiveSitemap(new Request("https://example.org/about/"), page)).toBe(page);
});

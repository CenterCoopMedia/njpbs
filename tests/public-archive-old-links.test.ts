import { expect, it, vi } from "vitest";
import { oldStoryPath } from "../packages/content-core/src/spotlight-archive-paths";
import { OLD_PAGES, oldListPath } from "../packages/content-core/src/spotlight-old-lists";
import { PUBLIC_PAGES } from "../packages/content-core/src/public-pages";
import { SPOTLIGHT_ARCHIVE_SEARCH_PATH } from "../site/src/lib/spotlight-archive";
import { oldLinkResponse } from "../workers/src/public-archive-old-links";

const missing = () => new Response("Not found", { status: 404 });
const authors: Record<string, unknown> = {
  "/authors/first-person/": { name: "First Person" },
  "/authors/f-person/": { moved: "/authors/first-person/" },
  "/authors/staff-person/": { moved: "/authors/staff-person/njspotlight/", temporary: true },
};
const lists = {
  fileAt: async (path: string) => (path.endsWith("/rail.jpg") ? "https://media.example.org/cms-media/rail.jpg" : null),
  boardwalk: "https://boardwalk.example.org",
  topicOfTag: async (tag: string) => (tag === "n-j" ? "nj" : null),
  readAuthor: async (path: string) => authors[path] ?? null,
  readPage: async () => new Response(null),
};
const get = (path: string, storyAt: (path: string) => Promise<string | null>, response = missing(), method = "GET") =>
  oldLinkResponse(new Request(`https://example.org${path}`, { method }), response, { storyAt, ...lists });

it("knows the address of each kind of story on the old site", () => {
  const paths = ["/2012/06/12-0614-0121/", "/stories/11/1102/0028/", "/stories/15/06/18/state-board/", "/video/caf%c3%a9",
    "/podcast/episode-5/", "/special-report/guide/", "/blog-post/note/", "/in-the-seat/ann-reed/",
    "/special/clean_water/", "/special/clean_water/clean_water-video1/"];
  expect(paths.map(oldStoryPath)).toEqual([...paths.slice(0, 3), "/video/caf%C3%A9/", ...paths.slice(4)]);
  const others = ["/", "/2012/06/", "/video/", "/video/a/b/", "/special/", "/special/a/b/c/", "/tag/water/", "/njspotlight/story/", "/video/a%2Fb/", undefined];
  expect(others.map(oldStoryPath)).toEqual(others.map(() => null));
});

it("leads an old address that finds nothing to its story", async () => {
  const storyAt = vi.fn(async () => "new-slug");
  const response = await get("/2012/06/old-slug?a=1", storyAt);
  expect(storyAt).toHaveBeenCalledWith("/2012/06/old-slug/");
  expect([response!.status, response!.headers.get("location")]).toEqual([301, "/njspotlight/new-slug/?a=1"]);
});

it("finds the page of an old roundtable by its short name", async () => {
  const full: Record<string, string> = {
    "/clean_water_roundtable/": "/special/clean_water_roundtable/", "/roundtable/": "/special/roundtable/",
    "/christie_reading-budget/": "/special/christie_reading-budget/",
    "/clean_water-video2": "/special/clean_water_roundtable/clean_water-video2/",
    "/ets_video1/": "/special/ets_symposium/ets_video1/", "/roundtable-video1/": "/special/roundtable/roundtable-video1/",
    "/early_education-video1/": "/special/early_education-video1/",
  };
  for (const [short, path] of Object.entries(full)) {
    const response = await get(short, async (asked) => (asked === path ? "found" : null));
    expect([short, response?.headers.get("location")]).toEqual([short, "/njspotlight/found/"]);
  }
  expect(await get("/unknown-video1/", async () => null)).toBeNull();
});

it("leads an old file address to the file", async () => {
  const storyAt = async () => "new-slug";
  const paths = ["/wp-content/uploads/sites/123/2020/05/rail.jpg", "/assets/12/0614/rail.jpg", "/wp-content/uploads/2020/05/other.jpg", "/wp-content/themes/rail.jpg"];
  expect(await Promise.all(paths.map(async (path) => (await get(path, storyAt))?.headers.get("location") ?? null)))
    .toEqual(["https://media.example.org/cms-media/rail.jpg", "https://media.example.org/cms-media/rail.jpg", null, null]);
});

it("leaves every other request alone", async () => {
  const storyAt = vi.fn(async () => "new-slug");
  expect(await get("/2012/06/old-slug/", storyAt, new Response("A page here"))).toBeNull();
  expect(await get("/about/", storyAt)).toBeNull();
  expect(await get("/2012/06/old-slug/", storyAt, missing(), "POST")).toBeNull();
  expect(storyAt).not.toHaveBeenCalled();
  expect(await get("/2012/06/never-there/", async () => null)).toBeNull();
});

it("does not say that a story is missing when the database gives no answer", async () => {
  const response = await get("/2012/06/old-slug/", async () => { throw new Error("No answer"); });
  expect([response!.status, response!.headers.get("cache-control")]).toEqual([503, "no-store"]);
  expect(response!.headers.get("x-njpbs-unavailable-reason")).toBe("spotlight-archive-unavailable");
});

it("knows the address of each kind of list on the old site", () => {
  const known = {
    "/politics/": { topic: "politics" },
    "/politics/elections": { topic: "elections" },
    "/category/energy-environment/page/2/": { topic: "energy-and-environment" },
    "/tag/Caf%c3%a9-life/page/3/": { tag: "cafe-life" },
    "/author/first-person/page/2": { author: "first-person" },
    "/author/nj-spotlight/page/2/": { page: "/njspotlight/" },
    "/author/njspotlight/": { page: "/njspotlight/" },
    "/category/podcast/": { topic: "podcasts" },
    "/podcast/page/2/": { page: "/njspotlight/podcasts/" },
    "/podcasts/election-exchange-2022/page/2/": { page: "/njspotlight/podcasts/election-exchange/" },
    "/video/page/2/": { page: "/watch/" },
    "/about/contact": { page: "/contact/" },
    "/special/": { page: "/search/spotlight-archive/" },
    "/district/24/page/2/": { topic: "legislative-district-24" },
    "/district/1-senate/": { topic: "legislative-district-1" },
    "/2020/": { page: "/search/spotlight-archive/?year=2020" },
    "/2020/05/page/2/": { page: "/search/spotlight-archive/?year=2020" },
    "/2020/05/14": { page: "/search/spotlight-archive/?year=2020" },
    "/search/clean+water%20%26%20air/page/2/": { page: "/search/spotlight-archive/?q=clean+water%20%26%20air" },
    "/search/r&d/": { page: "/search/spotlight-archive/?q=r%26d" },
    "/homepage/11-13-2025/": { page: "/njspotlight/" },
    "/podcast_series/hazard-nj/": { page: "/njspotlight/podcasts/hazard-nj/" },
    "/podcast_series/election-exchange-2024/": { page: "/njspotlight/podcasts/election-exchange/" },
    "/political-party/democrat/": { topic: "in-the-seat" },
    "/nj-decides/nj-decides-in-the-seat/": { topic: "in-the-seat" },
  };
  expect(Object.keys(known).map(oldListPath)).toEqual(Object.values(known));
  const others = ["/", "/about/", "/about/education/", "/politics/unknown/", "/page/2/", "/category/video/", "/tag/district/24/", "/district/", "/welcome/", "/tag/", "/tag/water/feed/", "/tag/%/",
    "/2020/13/", "/2020/06/96/", "/1999/", "/category/2020/", "/search/", "/search/a/b/", "/homepage/", "/podcast_series/", "/podcast_series/unknown/",
    "/author/first-person/feed/", "/author/..%2F/"];
  expect(others.map(oldListPath)).toEqual(others.map(() => null));
});

it("leads an old section, tag or author to its page here", async () => {
  const leads = async (path: string) => (await get(path, async () => null))?.headers.get("location");
  expect(await leads("/politics/?a=1")).toBe("/njspotlight/topics/politics/?a=1");
  expect(await leads("/tag/n-j/")).toBe("/njspotlight/topics/nj/");
  expect(await leads("/author/first-person/page/2/")).toBe("/authors/first-person/");
  expect(await leads("/author/f-person/")).toBe("/authors/first-person/");
  expect(await leads("/author/staff-person/")).toBe("/authors/staff-person/");
  expect(await leads("/author/pseg/page/2/")).toBe("/search/spotlight-archive/?q=%22PSE%26G%22");
  expect(await leads("/about/team/?a=1")).toBe("/staff/?a=1");
  expect(await leads("/search-results/?q=clean%20water")).toBe("/search/spotlight-archive/?q=clean%20water");
  expect(await leads("/2020/05/14/?a=1&b=2")).toBe("/search/spotlight-archive/?year=2020&a=1&b=2");
  expect(await leads("/search/clean+water/")).toBe("/search/spotlight-archive/?q=clean+water");
  expect(await leads("/american-cities-rebuilding-2020/")).toBe("/njspotlight/american-cities-rebuilding-2020/");
  expect(await leads("/tag/never-there/")).toBeUndefined();
  expect(await leads("/author/never-there/")).toBeUndefined();
  expect(await get("/politics/", async () => null, new Response("A page here"))).toBeNull();
});

it("leads the old feed of a section or tag to the feed of its topic", async () => {
  const lead = async (path: string) => (await get(path, async () => null))?.headers.get("location");
  expect(await lead("/politics/feed/")).toBe("/njspotlight/topics/politics/feed/");
  expect(await lead("/category/energy-environment/feed")).toBe("/njspotlight/topics/energy-and-environment/feed/");
  expect(await lead("/tag/n-j/feed/")).toBe("/njspotlight/topics/nj/feed/");
  expect(await lead("/podcast/feed/")).toBe("/njspotlight/topics/podcasts/feed/");
  const readers = { storyAt: async () => null, ...lists, topicOfTag: async (tag: string) => tag };
  const named = await oldLinkResponse(new Request("https://example.org/tag/feed/"), missing(), readers);
  expect(named!.headers.get("location")).toBe("/njspotlight/topics/feed/");
  for (const path of ["/feed/", "/video/feed/", "/tag/never-there/feed/", "/author/first-person/feed/", "/about/team/feed/", "/2020/05/feed/", "/search/water/feed/", "/unknown/feed/"])
    expect(await lead(path), path).toBeUndefined();
});

it("leads an address that the old site sent on to the story it named", async () => {
  const storyAt = async (path: string) => (path === "/2020/08/gas-tax-50-cents-gallon-increase/" ? "gas-tax" : null);
  const response = await get("/2020/08/nj-gas-tax-jumps-to-over-50-cents-a-gallon", storyAt);
  expect(response!.headers.get("location")).toBe("/njspotlight/gas-tax/");
});

it("leads a standing page only to a page that exists", async () => {
  // The pages in the code. Staff make the others, or they are on development first.
  const built = new Set<string>([...PUBLIC_PAGES.map((page) => page.path), SPOTLIGHT_ARCHIVE_SEARCH_PATH]);
  const lead = async (path: string, status: (path: string) => number, headers = {}) => {
    const readPage = async (to: string) => new Response(null, { status: status(to), headers });
    const readers = { storyAt: async () => null, ...lists, readPage };
    return oldLinkResponse(new Request(`https://example.org/${path}/`), missing(), readers);
  };
  expect(OLD_PAGES.size).toBeGreaterThan(0);
  for (const [path, page] of OLD_PAGES) {
    expect((await lead(path, () => 200))!.headers.get("location"), path).toBe(page);
    const location = (await lead(path, (to) => (built.has(to) ? 200 : 404)))!.headers.get("location")!;
    expect(built.has(location), `/${path}/ leads to ${location}`).toBe(true);
  }
  const weather = await lead("weather", (to) => (built.has(to) ? 200 : 404));
  expect(weather!.headers.get("location")).toBe("/search/spotlight-archive/");
  // Without the page in the code, the address stays "not found".
  expect(await lead("weather", () => 404)).toBeNull();
  // A renamed page sends its readers on.
  expect((await lead("weather", () => 301))!.headers.get("location")).toBe("/njspotlight/");
  // A page that is too busy for this visitor exists.
  expect((await lead("weather", () => 429))!.headers.get("location")).toBe("/njspotlight/");
  // No answer is not "not found".
  for (const unsure of [await lead("weather", () => 503), await lead("weather", () => 404, { "x-njpbs-publication-refresh": "pending" })])
    expect([unsure!.status, unsure!.headers.get("location"), unsure!.headers.get("cache-control")]).toEqual([503, null, "no-store"]);
});

it("leads the old staff addresses to Boardwalk and leaves their query behind", async () => {
  const storyAt = vi.fn(async () => "new-slug");
  for (const path of ["/wp-login.php?redirect_to=https%3A%2F%2Fexample.org&_wpnonce=1", "/wp-admin", "/wp-admin/", "/wp-admin/post.php?post=1"]) {
    const response = await get(path, storyAt);
    expect([response!.status, response!.headers.get("location"), response!.headers.get("cache-control")])
      .toEqual([302, "https://boardwalk.example.org/?from=njspotlight", "no-store"]);
  }
  for (const path of ["/wp-admin/admin-ajax.php", "/wp-admin/admin-post.php", "/wp-admin/css/login.css", "/wp-login.php/x", "/wp-administrator/", "/xmlrpc.php"])
    expect(await get(path, storyAt), path).toBeNull();
  expect(await get("/wp-login.php", storyAt, missing(), "POST")).toBeNull();
  expect(storyAt).not.toHaveBeenCalled();
});

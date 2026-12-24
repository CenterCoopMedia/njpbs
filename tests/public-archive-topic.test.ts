import { expect, it, vi } from "vitest";
import { archiveTopicSlug } from "../packages/content-core/src/archive-topics";
import { spotlightMainAddress, withMainStory } from "../workers/src/public-archive-double";
import { archiveTopicResponse, withTopicLinks, type ArchiveTopicReaders } from "../workers/src/public-archive-topic";

const shell =
  '<html><head><title>Not found</title><meta name="robots" content="noindex"><link rel="canonical" href="/404/"></head><body><main id="main">Not found</main></body></html>';
const asset = async () => new Response(shell, { headers: { "content-type": "text/html" } });
const story = { title: "Rail <2026>", date: "2026-12-23", slug: "rail-road" };
const topic = { name: "Arts & Entertainment", total: 60, page: 2, pages: 2, listed: true, stories: [story] };
const none = async () => null;
const get = (path: string, readers: Partial<ArchiveTopicReaders>, method = "GET") =>
  archiveTopicResponse(
    new Request(`https://example.org${path}`, { method }),
    { news: none, topic: none, sections: none, ...readers },
    asset,
  );

it("gives one address to the spellings of a topic", () => {
  const spellings = [
    "Arts & Entertainment",
    "arts and entertainment",
    "COVID_19",
    "covid-19",
    "En Español",
    "Donald Payne Jr.",
    "Governor’s Race",
    "?",
  ];
  expect(spellings.map(archiveTopicSlug)).toEqual([
    "arts-and-entertainment",
    "arts-and-entertainment",
    "covid-19",
    "covid-19",
    "en-espanol",
    "donald-payne-jr",
    "governors-race",
    "",
  ]);
});

it("shows the stories of a topic in the site's own page", async () => {
  const read = vi.fn(async () => topic);
  const response = await get("/njspotlight/topics/arts-and-entertainment/2/", { topic: read });
  expect(read).toHaveBeenCalledWith("arts-and-entertainment", 2, "missing");
  const html = await response!.text();
  expect(html).toContain("<title>Arts &amp; Entertainment, page 2 — NJ PBS</title>");
  expect(html).toContain('content="index, follow"');
  expect(html).toContain('href="https://example.org/njspotlight/topics/arts-and-entertainment/2/"');
  expect(html).toContain("<h1>Arts &amp; Entertainment</h1>");
  expect(html).toContain('<a href="/njspotlight/topics/">All topics</a>');
  expect(html).toContain('<a href="/njspotlight/rail-road/">Rail &lt;2026&gt;</a>');
  expect(html).toContain('rel="prev" href="/njspotlight/topics/arts-and-entertainment/">Newer stories</a>');
  const short = await get("/njspotlight/topics/water/", {
    topic: async () => ({ ...topic, page: 1, total: 3, listed: false }),
  });
  expect(await short!.text()).toContain('content="noindex, nofollow"');
});

it("lists the sections with their number of stories", async () => {
  const html = await (await get("/njspotlight/topics/", {
    sections: async () => [{ slug: "politics", name: "Politics", total: 10_678 }],
  }))!.text();
  expect(html).toContain('<a href="/njspotlight/topics/politics/">Politics</a><span>10,678 stories</span>');
});

it("opens the section with the newest articles, the topics and the other stories", async () => {
  const hash = "a".repeat(64);
  const media = `https://media.njpbs.org/cms-media/news/photo/`;
  const image = {
    url: `${media}${hash}.jpg`,
    mimeType: "image/jpeg",
    width: 3000,
    height: 2000,
    thumbnails: [{ url: `${media}thumbs/${hash}-w480.webp`, width: 480, height: 320 }],
  };
  const lead = [
    { ...story, byline: "Ann Reed", summary: "Trains & tracks", image, spanish: false },
    { ...story, slug: "second", byline: "", summary: "Not shown", image: null, spanish: true },
  ];
  const first = {
    total: 45_000,
    page: 1,
    pages: 1125,
    lead,
    stories: [{ ...story, slug: "clip", byline: "", video: true, spanish: false }],
  };
  const read = vi.fn(async (page: number) => (page > 1 ? { ...first, page, lead: [] } : first));
  const html = await (await get("/njspotlight/", { news: read }))!.text();
  expect(read).toHaveBeenCalledWith(1, "missing");
  expect(html).toContain("<title>NJ Spotlight News — NJ PBS</title>");
  expect(html).toContain('href="https://example.org/njspotlight/"');
  expect(html).toContain('content="index, follow"');
  expect(html).toContain('<a href="/njspotlight/topics/politics/">Politics</a>');
  expect(html).toContain('<a href="/njspotlight/topics/">All topics</a>');
  // The page never loads the 3000 px file of a card.
  expect(html).toContain(`<img src="${media}thumbs/${hash}-w480.webp"`);
  expect(html).not.toContain(`${hash}.jpg`);
  // A story without a picture has no empty box.
  expect(html).toContain('<a href="/njspotlight/second/"><h2 lang="es">');
  expect(html.match(/<span lang="es">Español<\/span>/g)).toHaveLength(1);
  expect(html).toContain("<h2>Rail &lt;2026&gt;</h2>");
  expect(html).toContain("Trains &amp; tracks");
  expect(html).not.toContain("Not shown");
  expect(html).toContain('<a href="/njspotlight/clip/">Rail &lt;2026&gt;</a> <span>Video</span>');
  expect(html).toContain("Search all 45,000 stories");
  expect(html).toContain('rel="next" href="/njspotlight/page/2/"');
  expect(html).not.toContain('rel="prev"');
  const second = await (await get("/njspotlight/page/2/", { news: read }))!.text();
  expect(second).toContain("<title>NJ Spotlight News, page 2 — NJ PBS</title>");
  expect(second).toContain('rel="prev" href="/njspotlight/"');
  expect(second).not.toContain("news-section__lead");
  expect(await get("/njspotlight/page/1/", { news: read })).toBeNull();
  expect(
    await get("/njspotlight/page/9999/", { news: async (page) => ({ ...first, page, lead: [], stories: [] }) }),
  ).toBeNull();
  expect((await get("/njspotlight/"))!.status).toBe(503);
});

it("leaves a topic without stories and other addresses to the site, and says when there is no answer", async () => {
  const empty = async () => ({ ...topic, total: 0, pages: 0, stories: [] });
  expect(await get("/njspotlight/topics/none/", { topic: empty })).toBeNull();
  const read = vi.fn(async () => topic);
  for (const path of [
    "/njspotlight/rail-road/",
    "/njspotlight/topics/water/1/",
    "/njspotlight/topics/water/02/",
    "/njspotlight/topics/Water/",
  ])
    expect(await get(path, { topic: read }), path).toBeNull();
  expect(await get("/njspotlight/topics/water/", { topic: read }, "POST")).toBeNull();
  expect(read).not.toHaveBeenCalled();
  const fail = async () => {
    throw new Error("unavailable");
  };
  const answers = await Promise.all(
    [none, fail, async () => ({ retryAfterSeconds: 9 })].map((failure) =>
      get("/njspotlight/topics/water/", { topic: failure }),
    ),
  );
  expect(answers.map((answer) => [answer!.status, answer!.headers.get("retry-after")])).toEqual([
    [503, "30"],
    [503, "30"],
    [429, "9"],
  ]);
});

it("opens the topic page from the sections and tags of a story", async () => {
  // Copied from /njspotlight/the-next-congress-nj-democrats-hopes-and-dreams/ on the development site.
  const html =
    '<a href="/posts/?category=Politics">More</a><footer class="post-topics"><p class="post-topics__kicker">Filed under</p><h2>Categories</h2><ul><li><a href="/posts/?category=nj+decides+2026">nj decides 2026</a></li><li><a href="/posts/?category=Politics">Politics</a></li></ul><h2>Tags</h2><ul><li><a href="/posts/?tag=2026+MIDTERMS">2026 MIDTERMS</a></li></ul></footer>';
  const page = () => new Response(html, { headers: { "content-type": "text/html" } });
  const hrefs = (text: string) => [...text.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
  const story = await withTopicLinks(new Request("https://example.org/njspotlight/rail-road/"), page()).text();
  expect(hrefs(story)).toEqual([
    "/posts/?category=Politics",
    "/njspotlight/topics/nj-decides-2026/",
    "/njspotlight/topics/politics/",
    "/njspotlight/topics/2026-midterms/",
  ]);
  expect(await withTopicLinks(new Request("https://example.org/posts/rail-road/"), page()).text()).toBe(html);
});

it("names the main address on the page of a story that is in the archive two times", async () => {
  const html = '<head><link rel="canonical" href="https://www.example.org/njspotlight/rail-road-2/"></head><p>Rail</p>';
  const page = (status = 200) => new Response(html, { status, headers: { "content-type": "text/html" } });
  const main = vi.fn(async (slug: string) => (slug === "rail-road-2" ? "/njspotlight/rail-road/" : null));
  const read = async (path: string, answer: Parameters<typeof withMainStory>[2] = main, status = 200) =>
    (await withMainStory(new Request(`https://example.org${path}`), page(status), answer)).text();
  expect(await read("/njspotlight/rail-road-2/")).toBe(html.replace("rail-road-2", "rail-road"));
  expect(await read("/njspotlight/rail-road/")).toBe(html);
  expect(
    await read("/njspotlight/rail-road-2/", async () => {
      throw new Error("unavailable");
    }),
  ).toBe(html);
  main.mockClear();
  for (const path of ["/posts/rail-road-2/", "/njspotlight/topics/rail/"]) expect(await read(path), path).toBe(html);
  expect(await read("/njspotlight/rail-road-2/", main, 404)).toBe(html);
  // A story of another newsroom names the original page, without a question to the CMS.
  expect(await read("/njspotlight/19-05-01-norcross/")).toContain(
    'href="https://www.propublica.org/article/george-norcross-democratic-donor-tax-breaks"',
  );
  expect(main).not.toHaveBeenCalled();
  // Before the move, the page on the old site is the main one.
  const old = "https://www.njspotlightnews.org/2026/12/rail-road/";
  expect(await read("/njspotlight/rail-road/", async () => old)).toContain(`href="${old}"`);
});

it("names the old site as the main address of a story until the section moves", async () => {
  const stories = {
    getSpotlightMainStory: async (slug: string) => (slug === "rail-road-2" ? "rail-road" : null),
    getSpotlightOldPath: async (slug: string) => (slug === "written-here" ? null : "/2026/12/rail-road/"),
  };
  const addresses = (moved: boolean) =>
    Promise.all(["rail-road", "rail-road-2", "written-here"].map((slug) => spotlightMainAddress(slug, moved, stories)));
  const old = "https://www.njspotlightnews.org/2026/12/rail-road/";
  expect(await addresses(false)).toEqual([old, old, null]);
  expect(await addresses(true)).toEqual([null, "/njspotlight/rail-road/", null]);
});

import { expect, it, vi } from "vitest";
import { archivePodcastResponse, type ArchivePodcastReaders } from "../workers/src/public-archive-podcast";

const shell = '<html><head><title>Not found</title><meta name="robots" content="noindex"><link rel="canonical" href="/404/"></head><body><main id="main">Not found</main></body></html>';
const asset = async () => new Response(shell, { headers: { "content-type": "text/html" } });
const episode = {
  id: "ab1cd-1ae9a24", title: 'Rail & "road" | Hey, NJ', date: "2026-06-15", publishedAt: "2026-06-15T04:10:00.000Z", seconds: 4_000,
  audio: "https://audio.example.org/a.mp3?a=1&b=2", notes: "First <line>\nSecond line",
};
const page = { total: 41, page: 2, pages: 3, episodes: [{ ...episode, story: "rail-road" }, { ...episode, notes: "", story: null }] };
const none = async () => null;
const get = (path: string, readers: Partial<ArchivePodcastReaders>, method = "GET") =>
  archivePodcastResponse(new Request(`https://example.org${path}`, { method }), { totals: none, show: none, feed: none, ...readers }, asset);

it("shows the episodes of a show with a player for each", async () => {
  const show = vi.fn(async () => page);
  const response = (await get("/njspotlight/podcasts/hey-nj/2/", { show }))!;
  expect(response.headers.get("content-security-policy-report-only")).toContain("media-src 'self' *.podbean.com ");
  const html = await response.text();
  expect(show).toHaveBeenCalledWith("hey-nj", 2, "missing");
  expect(html).toContain("<title>Hey, NJ, page 2 — NJ PBS</title>");
  expect(html).toContain('<h2><a href="/njspotlight/rail-road/">Rail &amp; &quot;road&quot;</a></h2>');
  expect(html).toContain('<time datetime="2026-06-15">June 15, 2026</time> · 1 hr 7 min');
  expect(html).toContain('<audio controls preload="none" src="https://audio.example.org/a.mp3?a=1&amp;b=2" aria-label="Rail &amp; &quot;road&quot;"></audio>');
  expect(html).toContain("<p>First &lt;line&gt;</p><p>Second line</p>");
  expect(html).toContain('This podcast has ended. The last episode is from <time datetime="2026-06-15">June 15, 2026</time>.');
  expect(html).toContain('>Apple<span class="sr-only"> Podcasts</span></a>');
  expect(html.match(/<details>/g)).toHaveLength(1);
  expect(html).toContain('rel="prev" href="/njspotlight/podcasts/hey-nj/">Newer episodes</a>');
  expect(html).toContain('rel="next" href="/njspotlight/podcasts/hey-nj/3/">Older episodes</a>');
});

it("lists the shows that have episodes", async () => {
  const html = await (await get("/njspotlight/podcasts/", { totals: async () => [{ show: "hazard-nj", total: 1 }] }))!.text();
  expect(html).toContain('<a href="/njspotlight/podcasts/hazard-nj/">Hazard NJ</a>');
  expect(html).toContain("1 episode. This podcast has ended.");
  expect(html).not.toContain("/njspotlight/podcasts/hey-nj/");
});

it("keeps the ID, the date and the file of each episode in the feed", async () => {
  const guid = "heynj.podbean.com/e84e95d5";
  const response = await get("/njspotlight/podcasts/hey-nj/feed/", { feed: async () => [{ ...episode, guid, bytes: 43_000_896 }] });
  expect(response!.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
  const xml = await response!.text();
  expect(xml).toContain('<atom:link href="https://example.org/njspotlight/podcasts/hey-nj/feed/" rel="self"');
  expect(xml).toContain('<itunes:category text="News"><itunes:category text="Politics"/></itunes:category>');
  expect(xml).toContain(`<guid isPermaLink="false">${guid}</guid><pubDate>Mon, 15 Jun 2026 04:10:00 GMT</pubDate>`);
  expect(xml).toContain('<enclosure url="https://audio.example.org/a.mp3?a=1&amp;b=2" length="43000896" type="audio/mpeg"/>');
});

it("leaves other addresses to the site, and says when there is no answer", async () => {
  const show = vi.fn(async () => page);
  for (const path of ["/njspotlight/podcasts/other-show/", "/njspotlight/podcasts/hey-nj/1/", "/njspotlight/podcasts/hey-nj/02/", "/njspotlight/rail-road/"])
    expect(await get(path, { show }), path).toBeNull();
  expect(await get("/njspotlight/podcasts/hey-nj/", { show }, "POST")).toBeNull();
  expect(show).not.toHaveBeenCalled();
  expect(await get("/njspotlight/podcasts/hey-nj/9/", { show: async () => ({ ...page, episodes: [] }) })).toBeNull();
  expect(await get("/njspotlight/podcasts/", { totals: async () => [] })).toBeNull();
  const fail = async () => { throw new Error("unavailable"); };
  const limit = async () => ({ retryAfterSeconds: 9 });
  const status = async (path: string, readers: Partial<ArchivePodcastReaders>) => (await get(path, readers))!.status;
  for (const [path, name] of [["", "totals"], ["hey-nj/", "show"], ["hey-nj/feed/", "feed"]])
    for (const [read, code] of [[none, 503], [fail, 503], [limit, 429]] as const)
      expect(await status(`/njspotlight/podcasts/${path}`, { [name]: read }), `${name} ${code}`).toBe(code);
  // An empty feed would remove every episode from the podcast apps.
  expect(await status("/njspotlight/podcasts/hey-nj/feed/", { feed: async () => [] })).toBe(503);
});

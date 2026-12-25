import { expect, it } from "vitest";
import { feedEpisodes, showEpisodes, storyPaths } from "../scripts/import-spotlight-podcasts.mjs";

const item = (guid: string, path: string, extra = "") => `<item><title>Rail &amp; road</title><link>https://show.example.org${path}</link>
  <pubDate>Mon, 15 Jun 2026 00:10:00 -0400</pubDate><guid isPermaLink="false">${guid}</guid>
  <description><![CDATA[<p>First &amp; <a href='https://example.org'>best</a>.</p><p>Second.</p>]]></description>
  <enclosure url="https://audio.example.org/a.mp3?a=1&amp;b=2" length="430" type="audio/mpeg"/><itunes:duration>01:50:48</itunes:duration>${extra}</item>`;
const listed = (n: number) => ({
  id: `pb${n}`, shareLink: `https://host.example.org/embed.html?id=pb-ab1cd-${n}`, permalink: `/e/${n}/`, title: `Episode ${n}`,
  publishTimestamp: "1781496600", duration: "1790", mediaUrl: `https://audio.example.org/${n}.mp3`, previewContent: "From the page",
});
const page = (count: number, ...episodes: number[]) =>
  `<script>window.state=${JSON.stringify(JSON.stringify({ store: { listTotalCount: count, listTotalPage: 2, listEpisodes: episodes.map(listed) } }))}</script>`;
const show = { slug: "show", hostFeed: "feed", hostPage: "https://show.example.org/" };
const reader = (pages: Record<string, string>) => async (url: string) => pages[url];

it("reads the ID, the file and the day in New Jersey from a feed", () => {
  const [episode] = feedEpisodes(item("tag:soundcloud,2010:tracks/77", "/e/1/"));
  expect(episode).toMatchObject({
    id: "77", feedItem: { guid: "tag:soundcloud,2010:tracks/77", bytes: 430 }, title: "Rail & road", date: "2026-06-15",
    publishedAt: "2026-06-15T04:10:00.000Z", seconds: 6648, audio: "https://audio.example.org/a.mp3?a=1&b=2", notes: "First & best.\nSecond.",
  });
});

it("takes every episode from the pages of the show, and the old ID from its feed", async () => {
  const pages = { feed: item("show.example.org/one", "/e/1/"), "https://show.example.org/": page(2, 1), "https://show.example.org/page/2/": page(2, 2) };
  const episodes = await showEpisodes(show, reader(pages));
  expect(episodes.map(({ id, feedItem, audio, notes }) => [id, feedItem?.guid, audio, notes])).toEqual([
    ["ab1cd-1", "show.example.org/one", "https://audio.example.org/a.mp3?a=1&b=2", "First & best.\nSecond."],
    ["ab1cd-2", undefined, "https://audio.example.org/2.mp3", "From the page"],
  ]);
});

it("stops when the pages do not hold every episode", async () => {
  const pages = { feed: item("one", "/e/1/"), "https://show.example.org/": page(3, 1), "https://show.example.org/page/2/": page(3, 2) };
  await expect(showEpisodes(show, reader(pages))).rejects.toThrow("read 2 of 3 episodes");
  const moved = { ...pages, feed: item("one", "/e/9/"), "https://show.example.org/": page(2, 1), "https://show.example.org/page/2/": page(2, 2) };
  await expect(showEpisodes(show, reader(moved))).rejects.toThrow("0 of 1 in the feed");
});

it("finds the published story of an episode", async () => {
  const story = (path: string, html: string, meta = {}, sourceStatus = "publish") =>
    JSON.stringify({ sourceStatus, permalink: `https://www.example.org${path}`, html, meta });
  const paths = await storyPaths([
    story("/podcast/draft/", "", { podcast_iframe_url: "https://www.podbean.com/player-v2/?i=ab1cd-1-pb" }, "draft"),
    story("/podcast/one/", "", { podcast_iframe_url: "Https://www.podbean.com/player-v2/?from=embed&i=ab1cd-1-pb&share=1" }),
    story("/2019/10/two/", '<iframe src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/77&color"></iframe>'),
    story("/2019/10/three/", "", { soundcloud_track_id: "78", note: "soundcloud" }),
  ]);
  expect([...paths]).toEqual([["ab1cd-1", "/podcast/one/"], ["77", "/2019/10/two/"], ["78", "/2019/10/three/"]]);
});

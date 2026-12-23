import { expect, it, vi } from "vitest";
import { archiveFeedResponse } from "../workers/src/public-archive-lists";

const story = {
  guid: "https://www.njspotlightnews.org/?post_type=podcast&p=12", slug: "rail-road", title: 'Rail & "road" <2026>', summary: "One line.",
  byline: "Ann Reed, Bo Lee", publishedAt: "2026-12-23T18:36:00Z", modifiedAt: "2026-12-23T20:30:24.000Z", topics: ["Transportation", "Rail & bus"],
  image: { url: "https://media.example.org/a.jpg", mimeType: "image/jpeg", width: 1920, height: 1080 },
};
const get = (path: string, read: Parameters<typeof archiveFeedResponse>[1], method = "GET") =>
  archiveFeedResponse(new Request(`https://example.org${path}`, { method }), read);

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
  const none = [async () => null, async () => { throw new Error("unavailable"); }, async () => ({ retryAfterSeconds: 9 })];
  const answers = await Promise.all(none.map(read => get("/njspotlight/feed/", read)));
  expect(answers.map(answer => [answer!.status, answer!.headers.get("retry-after")])).toEqual([[503, "60"], [503, "60"], [429, "9"]]);
  const read = vi.fn(async () => [story]);
  expect(await get("/njspotlight/rail-road/", read)).toBeNull();
  expect(await get("/njspotlight/feed/", read, "POST")).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

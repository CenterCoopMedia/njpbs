// Functions test group: unit
import { expect, it } from "vitest";
import {
  convertStory,
  importExclusion,
  linkIndex,
  mediaIndex,
  storyLookup,
} from "../../scripts/lib/wordpress-archive-posts.mjs";
import { storyVideoUrl } from "../../scripts/lib/wordpress-archive-shortcodes.mjs";

const site = "https://news.example.org";
const story = (postId, fields = {}) => ({
  kind: "story", postId, postType: "post", sourceStatus: "publish", slug: `story-${postId}`, title: `Story ${postId}`,
  excerpt: "", html: "", permalink: `${site}/2024/01/story-${postId}/`, featuredAttachmentId: null, meta: {}, ...fields,
});
const photo = (postId, path, fields = {}) => ({
  kind: "attachment", postId, attachmentUrl: `${site}/wp-content/uploads/sites/12/${path}`,
  excerpt: "", guid: "", parentPostId: null, meta: {}, ...fields,
});

function convert(target, others = []) {
  const rows = [target, ...others];
  const stories = rows.filter(row => row.kind === "story");
  const media = mediaIndex(rows.filter(row => row.kind === "attachment").map(row => ({
    assetId: `asset-${row.postId}`, kind: "image", sourceUrl: row.attachmentUrl,
    publicUrl: `https://media.example.org/${row.postId}.jpg`, altText: "", description: row.excerpt,
  })));
  const links = linkIndex({ stories, slugs: new Map(stories.map(row => [row.postId, row.slug])), media });
  return convertStory(target, { source: "example-news", lookup: storyLookup(rows), media, links });
}

it("turns NJ Spotlight shortcodes into the blocks their page shows", () => {
  const { blocks } = convert(story("1", {
    html: '<p>Opening.</p>\n[spotlight-img asset=" /assets/12/0104/1"]\n[story id="2"]\n<p>End.</p>',
  }), [story("2"), photo("9", "2012/01/chart.jpg", { guid: "/assets/12/0104/1", excerpt: "A chart" })]);
  expect(blocks.map(block => block.type)).toEqual(["prose", "image", "link_card", "prose"]);
  expect(blocks[1].data).toMatchObject({ assetId: "asset-9", caption: "A chart" });
  expect(blocks[2].data).toMatchObject({ url: "/njspotlight/story-2/", title: "Story 2" });
});

it("never takes the title of an unpublished story, and keeps a story it cannot find for review", () => {
  const { blocks, report } = convert(story("1", {
    html: '<p>Read [spotlight-story path="/stories/12/1/"] too.</p>\n[story id="2"]\n[story id="404"]',
  }), [story("2", { sourceStatus: "draft", guid: "/stories/12/1/", title: "Secret draft" })]);
  expect(JSON.stringify(blocks)).not.toContain("Secret draft");
  expect(report.issues.filter(issue => issue.code === "shortcode")).toHaveLength(2);
});

it("keeps a gallery with a missing photo, an escaped shortcode and a linked opening photo as they are", () => {
  const lead = photo("9", "2024/01/dock.jpg");
  const { blocks, report, leadMedia } = convert(story("1", {
    featuredAttachmentId: "9",
    html: `<a href="https://example.org/report/"><img src="${lead.attachmentUrl}" alt="A dock"></a>
<p>Write [[story id="2"]] here.</p>
[gallery ids="9,404"]`,
  }), [lead, story("2")]);
  expect(leadMedia.data.assetId).toBe("asset-9");
  expect(blocks.map(block => block.type)).toEqual(["image", "prose"]);
  expect(blocks[0].data.href).toBe("https://example.org/report/");
  expect(JSON.stringify(blocks[1])).toContain('[story id=');
  expect(report.issues.map(issue => issue.code)).toEqual(["shortcode"]);
});

it("finds a photo by a resized, older or unedited address, and none when two fit", () => {
  const asset = (id, path) => ({ assetId: id, sourceUrl: `${site}/wp-content/uploads/sites/12/${path}` });
  const media = mediaIndex([
    asset("a", "2020/01/dock-scaled.jpg"), asset("b", "2020/01/pier-e1579000000000.jpg"),
    asset("c", "2020/02/rail-e1579000000001.jpg"), asset("d", "2020/02/rail-e1579000000002.jpg"),
  ]);
  expect(media.find(`${site}/wp-content/uploads/2020/01/dock-300x200.jpg`)?.assetId).toBe("a");
  expect(media.find(`${site}/wp-content/uploads/2020/01/pier.jpg`)?.assetId).toBe("b");
  expect(media.find(`${site}/wp-content/uploads/2020/02/rail.jpg`)).toBeNull();
});

it("shows a photo that opens the body once, as the lead with its body caption", () => {
  const lead = photo("9", "2024/01/dock.jpg");
  const { blocks, leadMedia } = convert(story("1", {
    featuredAttachmentId: "9",
    html: `<figure><img src="${lead.attachmentUrl}" alt="A dock"><figcaption>The dock</figcaption></figure><p>Text.</p>`,
  }), [lead]);
  expect(leadMedia).toEqual({ kind: "image", data: { assetId: "asset-9", alt: "A dock", caption: "The dock" } });
  expect(blocks.map(block => [block.type, block.order])).toEqual([["prose", 0]]);
});

it("uses the public YouTube copy of a video, then the PBS player, and leaves out a video with neither", () => {
  const video = meta => story("1", { postType: "njt_video", meta });
  expect(storyVideoUrl(video({ _coveam_youtube_id: "AbC123xYz_0", _coveam_cove_player_id: "300" })))
    .toBe("https://www.youtube.com/watch?v=AbC123xYz_0");
  expect(storyVideoUrl(video({ _coveam_youtube_id: "AbC123xYz_0", _coveam_youtubestatus: "private", _coveam_cove_player_id: "300" })))
    .toBe("https://player.pbs.org/widget/partnerplayer/300/");
  expect(importExclusion(video({}))).toBe("no-playable-video");
});

it("reads the first row of a table head as its column names", () => {
  const { blocks, report } = convert(story("1", {
    html: "<table><thead><tr><td>Household</td><td>Income</td></tr></thead><tbody><tr><td>1</td><td>$1,775</td></tr></tbody></table>",
  }));
  expect(report.issues).toEqual([]);
  expect(blocks[0]).toMatchObject({ type: "data_table", data: { csv: '"Household","Income"\n"1","$1,775"' } });
});

it("shows a link in place of a player that publishing refuses", () => {
  const { blocks, report } = convert(story("1", {
    postType: "podcast", html: "<p>Notes.</p>", meta: { podcast_iframe_url: "https://player.example.org/episode/7" },
  }));
  expect(report.issues.map(issue => issue.code)).toEqual(["unreviewed_embed"]);
  expect(blocks.map(block => block.type)).toEqual(["prose"]);
  expect(JSON.stringify(blocks[0])).toContain('"text":"Podcast player (player.example.org)"');
  expect(JSON.stringify(blocks[0])).toContain('"href":"https://player.example.org/episode/7"');
});

it("shows a link in place of an Infogram script", () => {
  const { blocks, report } = convert(story("1", {
    html: '<!-- wp:html --><div class="infogram-embed" data-id="ab-12" data-type="interactive" data-title="Towns"></div>' +
      '<script>!function(e){var d="InfogramEmbeds";e("https://e.infogram.com/js/dist/embed-loader-min.js")}(document);</script><!-- /wp:html -->',
  }));
  expect(report.issues.map(issue => issue.code)).toEqual(["unreviewed_embed"]);
  expect(JSON.stringify(blocks)).toContain('"text":"Towns (e.infogram.com)"');
  expect(JSON.stringify(blocks)).toContain('"href":"https://e.infogram.com/ab-12?src=embed"');
});

it("keeps the text and the approved player around a frame that publishing refuses", () => {
  const { blocks } = convert(story("1", {
    html: '<!-- wp:html --><h3>Income by town</h3><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>' +
      '<iframe src="https://maps.example.org/a"></iframe><p>Click a town.</p><script src="https://maps.example.org/a.js"></script><!-- /wp:html -->',
  }));
  expect(blocks.map(block => block.type)).toEqual(["prose", "embed", "prose"]);
  expect(JSON.stringify(blocks[0])).toContain("Income by town");
  expect(JSON.stringify(blocks[2])).toContain('"href":"https://maps.example.org/a"');
  expect(JSON.stringify(blocks[2])).toContain("Click a town.");
});

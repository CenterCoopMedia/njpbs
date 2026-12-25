// Functions test group: unit
import { readFileSync } from "node:fs";
import { getSchema } from "@tiptap/core";
import { expect, it } from "vitest";
import { richTextExtensions } from "../../admin/src/lib/rich-text";
import { parseBlocks } from "../../packages/content-core/src/content-model";
import { renderBlock } from "../../packages/content-core/src/content-render";
import converter from "../../functions/wordpress-archive-content.js";

const { convertWordPressStory } = converter;
const sourceRef = { source: "sample-archive", postId: "3561" };
const permalink = "https://archive.example.org/stories/harbor/";
const mediaByUrl = new Map([
  ["https://archive.example.org/uploads/harbor.jpg", "harbor_asset"],
  ["https://archive.example.org/uploads/pier.jpg", "pier_asset"],
]);
const fixture = (name: string) => readFileSync(new URL(`../fixtures/wordpress-archive/${name}.html`, import.meta.url), "utf8");
const convert = (html: string, options = {}) => convertWordPressStory({ html, sourceRef, permalink, mediaByUrl, ...options });
const schema = getSchema(richTextExtensions());

function checkEditableBlocks(blocks: unknown) {
  const parsed = parseBlocks(blocks);
  if (!parsed.ok) throw new Error(parsed.error);
  for (const block of parsed.blocks) {
    if (block.type === "prose") schema.nodeFromJSON(block.data.content).check();
  }
  return parsed.blocks;
}

it("produces editable story blocks and renders media, captions and corrections in order", () => {
  const story = convert(fixture("common"));
  expect(story.report).toEqual({ sourceRef, status: "complete", issues: [] });
  expect(convert(fixture("common"))).toEqual(story);
  expect(story.blocks.map(block => [block.type, block.order])).toEqual([
    ["prose", 0], ["image", 1], ["data_table", 2], ["embed", 3], ["prose", 4],
  ]);
  const [intro, photo, table, video, correction] = checkEditableBlocks(story.blocks).map(block => renderBlock(block, {
    resolveAsset: assetId => assetId === "harbor_asset" ? { url: "https://media.example.org/harbor.jpg" } : null,
  }));
  expect(intro).toContain("<h2>Harbor restoration</h2>");
  expect(intro).toContain('href="https://archive.example.org/stories/background/">background &amp; timeline</a>');
  expect(intro).toContain("<blockquote><p>The walkway will stay open.</p><p>Harbor commission</p></blockquote>");
  expect(intro).toContain("<ul><li><p>Dock repairs</p><ul><li><p>North pier</p></li></ul></li></ul>");
  expect(photo).toContain('href="https://archive.example.org/photo/"');
  expect(photo).toContain('alt="A path along the harbor"');
  expect(photo).toContain("Harbor path. Photo: Archive desk");
  expect(table).toContain("<caption>Harbor projects</caption>");
  expect(table).toContain("<td>North, East</td><td>The &quot;Pier&quot; plan</td>");
  expect(video).toContain('src="https://www.youtube-nocookie.com/embed/AbC123xYz_0?start=12"');
  expect(video).toContain("Public meeting video");
  expect(correction).toContain("<strong>Correction:</strong> The vote took place on Tuesday.");
});

it("reports lossy or unsupported source regions while keeping safe text and linked credit", () => {
  const html = fixture("unusual");
  const { blocks, report } = convert(html);
  expect(report).toMatchObject({ sourceRef, status: "manual_review" });
  expect(report.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
    "heading_level", "missing_media", "unsupported_embed", "unsafe_link", "malformed_html",
    "interactive_markup", "hidden_markup", "code_formatting", "shortcode",
    "dynamic_block", "unsupported_block", "unsupported_table",
  ]));
  const unsupported = report.issues.find(issue => issue.code === "unsupported_block")!;
  expect(html.slice(unsupported.start, unsupported.end)).toMatch(/^<!-- wp:example\//);
  expect(JSON.stringify(report)).not.toMatch(/private-content|https:|A recovered paragraph|Archive desk/);
  const rendered = checkEditableBlocks(blocks).map(block => renderBlock(block)).join("");
  expect(rendered).toContain("<p>Opening from a classic story.<br><em>A line from City Hall.</em><br>The next line follows.</p>");
  expect(rendered).toContain("<p>Next paragraph with [Note] and [gallery].</p>");
  expect(rendered).toMatch(/<p>A recovered paragraph<\/p><p>Later paragraph<\/p>.*<h3>Deeper heading<\/h3>/s);
  expect(rendered).toContain('<a href="https://archive.example.org/credits/">Archive desk</a>');
  expect(rendered).toContain("<p>Link label survives</p>");
  expect(rendered).toContain('<strong><a href="https://archive.example.org/formula/">the formula</a></strong>');
  expect(rendered).toContain('<a href="https://x.com/harbor/status/123456789">View post on X</a>');
  expect(rendered).toContain("<p>Last line of the story.</p>");
  // A frame from a provider that publishing refuses becomes a link.
  expect(rendered).toContain('<a href="https://unapproved.example.org/interactive">');
  expect(rendered).not.toMatch(/<iframe|<script|<img|private-content|Watch video on X|\[gallery ids/);
});

it("preserves classic paragraphs inside quotes, attributed paragraphs and list items", () => {
  const { blocks, report } = convert(`<blockquote>First quote.

Second quote.</blockquote>
<p style="text-align:center">First line.
Second line.</p>
<ul><li>First item line.
Second item line.</li></ul>

https://vimeo.com/123456789`);
  expect(report.status).toBe("complete");
  const rendered = checkEditableBlocks(blocks).map(block => renderBlock(block)).join("");
  expect(rendered).toContain("<blockquote><p>First quote.</p><p>Second quote.</p></blockquote>");
  expect(rendered).toContain("<p>First line.<br>Second line.</p>");
  expect(rendered).toContain("<ul><li><p>First item line.<br>Second item line.</p></li></ul>");
  expect(rendered).toContain('src="https://player.vimeo.com/video/123456789?dnt=1"');

  const damagedHeading = convert("<h2><p>A title in a paragraph</p></h2>");
  expect(damagedHeading.report.status).toBe("manual_review");
  expect(renderBlock(checkEditableBlocks(damagedHeading.blocks)[0])).toContain("<p>A title in a paragraph</p>");
});

it.each([
  '<ol start="2"><li>First</li><li>Second</li></ol>',
  '<ol type="a"><li>First</li><li>Second</li></ol>',
  '<ol reversed><li>First</li><li>Second</li></ol>',
  '<ol><li>First</li><li value="5">Second</li></ol>',
])("flags unsupported ordered-list numbering while keeping list entries in order", (html) => {
  const { blocks, report } = convert(html);
  expect(report).toMatchObject({ status: "manual_review", issues: [{ code: "list_layout", start: 0, end: html.length }] });
  expect(renderBlock(checkEditableBlocks(blocks)[0])).toBe("<ol><li><p>First</p></li><li><p>Second</p></li></ol>");
});

it("converts legacy gallery and provider markup with scheme-relative URLs", () => {
  const { blocks, report } = convert(`<!-- wp:gallery -->
<figure><ul class="blocks-gallery-grid">
  <li class="blocks-gallery-item"><figure><a href="//archive.example.org/photo/">
    <img src="//archive.example.org/uploads/harbor.jpg" alt="Harbor">
  </a><figcaption>Harbor credit</figcaption></figure></li>
  <li class="blocks-gallery-item"><figure><img src="/uploads/pier.jpg" alt="Pier"></figure></li>
</ul></figure>
<!-- /wp:gallery -->
<!-- wp:core-embed/youtube -->
<figure><iframe src="//www.youtube.com/embed/AbC123xYz_0"></iframe></figure>
<!-- /wp:core-embed/youtube -->`);
  expect(report.issues.map(issue => issue.code)).toEqual(["gallery_link"]);
  expect(checkEditableBlocks(blocks)).toMatchObject([
    { type: "image_gallery", data: { images: [
      { assetId: "harbor_asset", alt: "Harbor", caption: "Harbor credit" }, { assetId: "pier_asset", alt: "Pier" },
    ] } },
    { type: "embed", data: { url: "https://www.youtube-nocookie.com/embed/AbC123xYz_0" } },
  ]);

  const credentialLink = convert('<p><a href="//author@archive.example.org/story/">Read the story</a></p>');
  expect(credentialLink.report.issues).toContainEqual(expect.objectContaining({ code: "unsafe_link" }));
  expect(renderBlock(checkEditableBlocks(credentialLink.blocks)[0])).toBe("<p>Read the story</p>");
});

it("keeps the width of a photo that WordPress shows narrower than the text", () => {
  const width = (attributes: string) =>
    convert(`<p><img src="/uploads/pier.jpg" alt="Pier" ${attributes}></p>`).blocks[0].data.maxWidth;
  expect(width('class="alignright size-medium" width="240"')).toBe(240);
  expect(width('class="size-medium"')).toBe(300);
  expect(width('width="1024"')).toBeUndefined();
});

it("puts a named block at its comment and gives a link its new address", () => {
  const { blocks, report } = convert('<p>Read <a href="https://archive.example.org/old/">more</a>.</p><!--archive-block:0--><p>End.</p>', {
    linkByUrl: new Map([["https://archive.example.org/old/", "/njspotlight/new/"]]),
    inserts: [{ type: "link_card", data: { url: "/njspotlight/new/", title: "New" } }],
  });
  expect(report.status).toBe("complete");
  expect(checkEditableBlocks(blocks).map(block => block.type)).toEqual(["prose", "link_card", "prose"]);
  expect(renderBlock(checkEditableBlocks(blocks)[0])).toBe('<p>Read <a href="/njspotlight/new/">more</a>.</p>');
});

it("reports standalone classic URLs whose providers need manual review", () => {
  const html = "Read the dispatch.\n\nhttps://twitter.com/harbor/status/123456789\n\nhttps://audio.example.org/episode";
  const { blocks, report } = convert(html);
  expect(report).toMatchObject({
    status: "manual_review", issues: [{ code: "unsupported_embed", start: 0, end: html.length }],
  });
  expect(renderBlock(checkEditableBlocks(blocks)[0])).toBe('<p>Read the dispatch.</p>'
    + '<p><a href="https://x.com/harbor/status/123456789">View post on X</a></p>'
    + '<p><a href="https://audio.example.org/episode">https://audio.example.org/episode</a></p>');
});

it("shows a player for an old address with http", () => {
  const { blocks } = convert("http://www.youtube.com/watch?v=AbC123xYz_0\n\n<iframe src=\"http://player.pbs.org/widget/partnerplayer/3000000001/\"></iframe>");
  expect(blocks.map(({ type, data }: { type: string; data: { url?: string } }) => [type, data.url])).toEqual([
    ["embed", "https://www.youtube-nocookie.com/embed/AbC123xYz_0"],
    ["embed", expect.stringContaining("https://player.pbs.org/")],
  ]);
  const inText = convert("<p>Watch:\nhttp://www.youtube.com/watch?v=AbC123xYz_0<br>After</p>").blocks;
  expect(inText.map(({ type }: { type: string }) => type)).toEqual(["prose", "embed", "prose"]);
});

it("gives a PBS video with a numeric id the address that plays it", () => {
  const src = (address: string) => convert(`<iframe src="${address}"></iframe>`).blocks[0].data.url;
  const plays = "https://player.pbs.org/widget/partnerplayer/3000000001/";
  expect(src("https://player.pbs.org/partnerplayer/3000000001/")).toBe(plays);
  expect(src("http://player.pbs.org/viralplayer/3000000001")).toBe(plays);
  expect(src("https://player.pbs.org/partnerplayer/3Kx_token==/?start=5")).toBe("https://player.pbs.org/partnerplayer/3Kx_token==/?start=5");
});

it("plays the videos that old stories have at the first PBS player host", () => {
  const src = (address: string) => convert(`<iframe src="${address}"></iframe>`).blocks[0].data.url;
  expect(src("http://video.pbs.org/viralplayer/3000000001")).toBe("https://player.pbs.org/widget/partnerplayer/3000000001/");
  const player = "https://player.pbs.org/partnerplayer/3Kx_-token==/";
  expect(src("http://video.pbs.org/partnerplayer/3Kx_-token==?w=512&amp;h=288")).toBe(player);
  expect(src("http://video.pbs.org/partnerplayer/3Kx_-token%3D%3D/?chapterbar=false&topbar=false")).toBe(`${player}?topbar=false`);
  // A page about a video is no player.
  expect(convert('<p><a href="http://video.pbs.org/video/3000000001">Watch</a></p>').blocks.map(({ type }: { type: string }) => type)).toEqual(["prose"]);
});

it("embeds or reports a provider URL alone on a line inside a multi-line classic paragraph", () => {
  const video = convert("<p>Watch the hearing:\nhttps://www.youtube.com/watch?v=AbC123xYz_0<br>Then read on.\nSource: https://example.org/report</p>");
  expect(video.report).toEqual({ sourceRef, status: "complete", issues: [] });
  expect(checkEditableBlocks(video.blocks).map(block => renderBlock(block))).toEqual([
    "<p>Watch the hearing:</p>",
    expect.stringContaining('src="https://www.youtube-nocookie.com/embed/AbC123xYz_0"'),
    "<p>Then read on.<br>Source: https://example.org/report</p>",
  ]);

  const post = convert("<p>The mayor replied:\nhttps://twitter.com/harbor/status/123456789</p>");
  expect(post.report).toMatchObject({ status: "manual_review", issues: [{ code: "unsupported_embed" }] });
  expect(renderBlock(checkEditableBlocks(post.blocks)[0])).toBe("<p>The mayor replied:</p>"
    + '<p><a href="https://x.com/harbor/status/123456789">View post on X</a></p>');

  // Only blank lines that touch the embed go. Two or more breaks start a paragraph.
  const spaced = convert("<p><br>Before<br><br><br>After<br><br>https://vimeo.com/123456789<br><br>Next<br><br></p>");
  expect(checkEditableBlocks(spaced.blocks).map(block => renderBlock(block))).toEqual([
    "<p><br>Before</p><p>After</p>",
    expect.stringContaining("player.vimeo.com"),
    "<p>Next</p>",
  ]);

  // An ordinary link on its own line stays in the paragraph, as WordPress leaves it.
  const link = convert("<p>Read the report:\nhttps://example.org/report</p>");
  expect(link.report.status).toBe("complete");
  expect(link.blocks.map(block => block.type)).toEqual(["prose"]);
});

it("distinguishes empty input from source that requires review before import", () => {
  expect(convert("<!-- ordinary comment --> \n")).toEqual({
    blocks: [], report: { sourceRef, status: "skipped", issues: [] },
  });
  expect(convert("<!-- wp:block {\"ref\":17} /-->")).toMatchObject({
    blocks: [], report: { status: "manual_review", issues: [{ code: "dynamic_block" }] },
  });
  expect(convert("<div>".repeat(501) + "Too deep" + "</div>".repeat(501))).toMatchObject({
    blocks: [], report: { status: "manual_review", issues: [{ code: "body_limit" }] },
  });
  expect(convert("<hr>".repeat(201))).toMatchObject({
    blocks: [], report: { status: "manual_review", issues: [{ code: "post_block_limit" }] },
  });
});

it("keeps the text of a form around a story, of a table no block can show, and of a third list level", () => {
  const { blocks } = convert(`<form><p>In a form</p><input value="Join"></form>
<table><tr><td>U.S. Senate</td></tr><tr><td>Ann Reed</td><td hidden>Note</td><td><b>55%</b></td></tr></table>
<table><tr><td><b>Town</b></td><td></td><td><b>Votes</b></td></tr><tr><td>Dover</td><td></td><td>12</td></tr></table>
<ul><li>a<ul><li>b<ul><li>c</li></ul><p>d</p></li></ul></li></ul>`);
  expect(checkEditableBlocks(blocks).map(block => block.type)).toEqual(["prose", "data_table", "prose"]);
  expect(renderBlock(checkEditableBlocks(blocks)[0])).toBe(
    "<p>In a form</p><p>U.S. Senate</p><p>Ann Reed · <strong>55%</strong></p>",
  );
  expect(blocks[1].data.csv).toBe('"Town","Votes"\n"Dover","12"');
  expect(renderBlock(checkEditableBlocks(blocks)[2])).toBe(
    "<ul><li><p>a</p><ul><li><p>b</p></li><li><p>c</p></li><li><p>d</p></li></ul></li></ul>",
  );
});

it("keeps text between list items, and puts a photo from a list after it", () => {
  const { blocks } = convertWordPressStory({
    sourceRef: { source: "example-news", postId: "1" }, permalink: "https://news.example.org/1/",
    mediaByUrl: new Map([["https://news.example.org/a.jpg", "asset-a"]]),
    html: '<ul><li>One<img src="https://news.example.org/a.jpg" alt="A"></li><p>Between</p><li>Two</li></ul>',
  });
  expect(blocks.map(({ type }) => type)).toEqual(["prose", "image"]);
  expect(renderBlock(checkEditableBlocks(blocks)[0])).toBe("<ul><li><p>One</p><p>Between</p></li><li><p>Two</p></li></ul>");
});

it("names a table after the short line above it", () => {
  const table = "<table><tr><th>Name</th><th>Votes</th></tr><tr><td>Ann Reed</td><td>12</td></tr></table>";
  const { blocks } = convert(`<p>Results came late.</p><table><tr><td>Governor  </td><td>99% reporting</td></tr></table>${table}${table}`);
  expect(blocks.map(({ type }) => type)).toEqual(["prose", "data_table", "data_table"]);
  expect(blocks.slice(1).map(({ data }) => data.title)).toEqual(["Governor · 99% reporting", "Table"]);
  expect(renderBlock(checkEditableBlocks(blocks)[0])).toBe("<p>Results came late.</p>");
});

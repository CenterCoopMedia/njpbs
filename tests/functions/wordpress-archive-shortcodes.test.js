// Functions test group: unit
import { expect, it } from "vitest";
import {
  completeStories,
  convertStory,
  importExclusion,
  linkIndex,
  mediaIndex,
  preferredSlug,
  storyCredits,
  storyLookup,
} from "../../scripts/lib/wordpress-archive-posts.mjs";
import { storyVideoUrl } from "../../scripts/lib/wordpress-archive-shortcodes.mjs";
import { renderBioCard } from "../../packages/content-core/src/bio-render.ts";
import { wordpressTypography } from "../../functions/wordpress-typography.js";

const site = "https://news.example.org";
const story = (postId, fields = {}) => ({
  kind: "story", postId, postType: "post", sourceStatus: "publish", slug: `story-${postId}`, title: `Story ${postId}`,
  excerpt: "", html: "", permalink: `${site}/2024/01/story-${postId}/`, featuredAttachmentId: null, taxonomy: [], meta: {}, ...fields,
});
const photo = (postId, path, fields = {}) => ({
  kind: "attachment", postId, attachmentUrl: `${site}/wp-content/uploads/sites/12/${path}`,
  excerpt: "", guid: "", parentPostId: null, meta: {}, ...fields,
});

function convert(target, others = [], { oldFiles, ...more } = {}) {
  const rows = [target, ...others];
  const stories = rows.filter(row => row.kind === "story");
  const media = mediaIndex(rows.filter(row => row.kind === "attachment").map(row => ({
    assetId: `asset-${row.postId}`, kind: "image", sourceUrl: row.attachmentUrl,
    publicUrl: `https://media.example.org/${row.postId}.jpg`, altText: "", description: row.excerpt,
  })));
  const lookup = storyLookup(rows);
  const links = linkIndex({ stories, slugs: new Map(stories.map(row => [row.postId, row.slug])), media, lookup, oldFiles });
  return convertStory(target, { source: "example-news", lookup, media, links, ...more });
}

it("turns NJ Spotlight shortcodes into the blocks their page shows", () => {
  const { blocks } = convert(story("1", {
    html: '<p>Opening.</p>\n[spotlight-img asset=" /assets/12/0104/1"]\n[story id="2"]\n<p>End.</p>\n[spotlight-img asset="/assets/12/0104/2"]',
  }), [story("2"), photo("9", "2012/01/chart.jpg", { guid: "/assets/12/0104/1", excerpt: "A chart" }),
    photo("10", "2012/01/car280_square.jpg", { guid: "/assets/12/0104/2", title: "car280_square", excerpt: "car280_square" })]);
  expect(blocks.map(block => block.type)).toEqual(["prose", "image", "link_card", "prose", "image"]);
  expect(blocks[4].data.caption).toBeFalsy();
  expect(blocks[1].data).toMatchObject({ assetId: "asset-9", caption: "A chart" });
  expect(blocks[2].data).toMatchObject({ url: "/njspotlight/story-2/", title: "Story 2" });
});

it("keeps the text and media of the theme's own blocks", () => {
  const block = (name, data) => `<!-- wp:acf/${name} ${JSON.stringify({ data }).replaceAll("<", "\\u003c")} /-->`;
  const { blocks, report } = convert(story("1", { html: [
    block("spotlight-details-summary", { title: "Ann Reed", subtitle: "Independent", display_image: "1", image: 9, content: "<b>Age</b>: 41\r\n\r\nTeacher" }),
    block("wnet-content-card", { title: "A report", content: "On water.", image: 9, link: { url: "https://example.org/r/" } }),
    block("local-embed", { block_url: `${site}/2024/01/story-2` }),
    block("local-embed", { block_url: `${site}/2024/01/story-3/` }),
    block("media-manager", { media_manager_id: "3001", media_manager_caption: "A clip" }),
    block("spotlight-content-sidebar", { content: "Aside", image: 404 }),
    "<!-- wp:acf/wnet-infogram {broken} /-->",
  ].join("\n") }), [photo("9", "2024/01/ann.jpg"), story("2"), story("3", { sourceStatus: "draft", title: "Secret draft" })]);
  expect(blocks.map(({ type }) => type)).toEqual(["prose", "image", "prose", "promotion_playlist", "link_card", "embed", "prose"]);
  expect(JSON.stringify(blocks[2])).toMatch(/Age.*: 41.*Teacher/);
  expect(blocks[3].data.cards[0]).toMatchObject({ title: "A report", summary: "On water.", imageAssetId: "asset-9" });
  expect(blocks[4].data.title).toBe("Story 2");
  expect(JSON.stringify(blocks)).not.toContain("Secret draft");
  expect(report.issues.filter(({ code }) => code === "unsupported_block")).toHaveLength(2);
  expect(report.issues.map(({ code }) => code)).toContain("missing_media");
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

it("uses the public YouTube copy of a video, then the PBS player, and leaves out a video with no player or text", () => {
  const video = meta => story("1", { postType: "njt_video", meta });
  expect(storyVideoUrl(video({ _coveam_youtube_id: "AbC123xYz_0", _coveam_cove_player_id: "300" })))
    .toBe("https://www.youtube.com/watch?v=AbC123xYz_0");
  expect(storyVideoUrl(video({ _coveam_youtube_id: "AbC123xYz_0", _coveam_youtubestatus: "private", _coveam_cove_player_id: "300" })))
    .toBe("https://player.pbs.org/widget/partnerplayer/300/");
  const withText = html => importExclusion({ ...video({}), html });
  expect(withText("<p>The council voted.</p>")).toBeNull();
  expect(withText('<p><a href="https://example.org/transcript">Transcript</a></p>')).toBeNull();
  expect(withText("<p>&nbsp;[video_player id=1]</p> https://example.org/v")).toBe("no-player-or-text");
  // Only an address in this field sends readers to another page.
  const redirect = _redirect => importExclusion(story("1", { postType: "post", meta: { _redirect } }));
  expect([redirect("https://example.org/watch/"), redirect("A sentence.")]).toEqual(["redirect", null]);
});

it("reads the first row of a table head as its column names", () => {
  const { blocks, report } = convert(story("1", {
    html: "<table><thead><tr><td>Household</td><td>Income</td></tr></thead><tbody><tr><td>1</td><td>$1,775</td></tr></tbody></table>",
  }));
  expect(report.issues).toEqual([]);
  expect(blocks[0]).toMatchObject({ type: "data_table", data: { csv: '"Household","Income"\n"1","$1,775"' } });
});

it("shows the player of an old YouTube code", () => {
  const { blocks, report } = convert(story("1", {
    html: '<strong>WATCH VIDEO:</strong>\n\n[youtube src="-AbC123xYz_#!"] \n\n<em>A rehearsal.</em>\n[youtube src="AbC123xYz_0"]',
  }));
  expect(report.issues).toEqual([]);
  expect(blocks.map(({ type, data }) => [type, data.url])).toEqual([
    ["prose", undefined],
    ["embed", "https://www.youtube-nocookie.com/embed/-AbC123xYz_"],
    ["prose", undefined],
    ["embed", "https://www.youtube-nocookie.com/embed/AbC123xYz_0"],
  ]);
});

it("leaves out a player in the text that repeats the page's own video", () => {
  const html = '<p>Text.</p><iframe src="http://video.pbs.org/partnerplayer/v1LIcZ2-mdm8vCLI_oa-rw%3D%3D/?start=0"></iframe>' +
    '\n\n[youtube src="Dkl1GdUPcmg"]';
  const types = (own) => convert(story("1", { postType: "njt_video", html, meta: { _coveam_cove_player_id: own } }))
    .blocks.map(({ type }) => type);
  expect(types("2365407926")).toEqual(["prose", "embed"]);
  expect(types("2315761060")).toEqual(["prose", "embed"]);
  // Another video, or none, at the top: the text keeps both.
  expect(types("3000000001")).toEqual(["prose", "embed", "embed"]);
  expect(types(undefined)).toEqual(["prose", "embed", "embed"]);
});

it("shows a link in place of a player that publishing refuses", () => {
  const { blocks, report } = convert(story("1", {
    postType: "podcast", html: "<p>Notes.</p>", meta: { podcast_iframe_url: "Https://player.example.org/episode/7" },
  }));
  expect(report.issues.map(issue => issue.code)).toEqual(["unreviewed_embed"]);
  expect(blocks.map(block => block.type)).toEqual(["prose"]);
  expect(JSON.stringify(blocks[0])).toContain('"text":"Podcast player (player.example.org)"');
  expect(JSON.stringify(blocks[0])).toContain('"href":"https://player.example.org/episode/7"');
});

it("shows the chart in place of an Infogram script", () => {
  const { blocks, report } = convert(story("1", {
    html: '<!-- wp:html --><div class="infogram-embed" data-id="ab-12" data-type="interactive" data-title="Towns"></div>' +
      '<script>!function(e){var d="InfogramEmbeds";e("https://e.infogram.com/js/dist/embed-loader-min.js")}(document);</script><!-- /wp:html -->',
  }));
  expect(report.issues).toEqual([]);
  expect(blocks.map(block => [block.type, block.data])).toEqual([
    ["embed", { url: "https://e.infogram.com/ab-12?src=embed", height: 550 }],
  ]);
});

it("shows the chart in place of a Flourish script or thumbnail", () => {
  const { blocks, report } = convert(story("1", {
    html: '[custom_html id="1"] [custom_html id="2"]',
    meta: {
      _custom_html_embed_0_html: '<div class="flourish-embed flourish-table" data-src="visualisation/12" data-url="https://flo.uri.sh/visualisation/12/embed">' +
        '<script src="https://public.flourish.studio/resources/embed.js"></script><noscript><img src="https://public.flourish.studio/visualisation/12/thumbnail" alt="chart" /></noscript></div>',
      _custom_html_embed_1_html: '<div class="flourish-embed flourish-chart" data-src="visualisation/34">' +
        '<img src="https://public.flourish.studio/visualisation/34/thumbnail" width="100%" alt="chart visualization" /></div>' +
        '<div class="flourish-fallback" data-for="visualisation/34"><a href="https://public.flourish.studio/34.json">https://public.flourish.studio/34.json</a></div>',
    },
  }));
  expect(report.issues).toEqual([]);
  const chart = (id) => `<iframe src="https://flo.uri.sh/visualisation/${id}/embed" width="100%" height="600" style="border:0" title="Chart"></iframe>`;
  expect(blocks.map(block => [block.type, block.data.html])).toEqual([["html", chart(12)], ["html", chart(34)]]);
});

it("links to an old Tableau chart, unless the list of lost players has its address", () => {
  const code = (param) => `<div class='tableauPlaceholder' id='viz1'><noscript><a href='#'><img alt='Dashboard 1' src='https:&#47;&#47;public.tableau.com&#47;1.png' /></a></noscript>` +
    `<object class='tableauViz' style='display:none;'><param name='site_root' value='' />${param}<param name='tabs' value='no' /></object></div>`;
  const script = "<script type='text/javascript' src='https://public.tableau.com/javascripts/api/viz_v1.js'></script>";
  const lost = script + code("<param name='name' value='Turnout_0&#47;Dashboard2' />");
  const gonePlayers = new Set(["https://public.tableau.com/views/Turnout_0/Dashboard2"]);
  const { blocks } = convert(story("1", {
    html: `[custom_html id="1"] [custom_html id="2"] <!-- wp:html -->${code("<param name='path' value='shared&#47;AB12' />")}${script}<!-- /wp:html -->`,
    meta: {
      _custom_html_embed_0_html: `${script}${code("<param name='name' value='Turnout_0&#47;Dashboard1' />")}<div style='height:22px;'></div>`,
      _custom_html_embed_1_html: lost,
    },
  }), [], { gonePlayers });
  const lines = blocks.flatMap(({ data }) => data.content.content.map(({ content }) => content));
  expect(lines).toEqual(["views/Turnout_0/Dashboard1", "shared/AB12"].map((chart) => [{
    type: "text", text: "Embedded content (public.tableau.com)",
    marks: [{ type: "link", attrs: { href: `https://public.tableau.com/${chart}` } }],
  }]));
  // A code without the name of its chart stays out, and the story loads.
  expect(convert(story("1", { html: `<p>One.</p>${code("")}` })).blocks).toHaveLength(1);
  const banner = photo("9", "2020/07/banner.jpg");
  const alone = convert(story("1", {
    html: `<img src="${banner.attachmentUrl}" alt="">[custom_html id="1"]`, meta: { _custom_html_embed_0_html: lost },
  }), [banner], { gonePlayers });
  expect(alone.blocks.map(({ type }) => type)).toEqual(["prose", "image"]);
  expect(alone.blocks[0].data.content.content[0].content).toEqual([{ type: "text", text: "This content is no longer available." }]);
});

it("shows the videos and recordings of old Flash codes", () => {
  const flash = (src, more = "") => `<embed src="${src}"${more} type="application/x-shockwave-flash"></embed>`;
  const pbs = "http://www-tc.pbs.org/s3/pbs.videoportal-prod.cdn/media/swf/PBSPlayer.swf";
  const mp3 = "//www.podtrac.com/pts/redirect.mp3/audio.wnyc.org/bl/bl072611bpod.mp3";
  const { blocks } = convert(story("1", {
    html: `<p>One.</p><object width="560"><param name="movie" value="http://www.youtube.com/v/UaOJDkk9uxw?version=3"></param>${flash("http://www.youtube.com/v/UaOJDkk9uxw?version=3")}</object>` +
      `<p>Two.</p><object width = "512" > <param name = "movie" value = "${pbs}" > </param><param name="flashvars" value="video=2235114746&player=viral&end=0" />${flash(pbs, ' flashvars="video=2235114746&player=viral&end=0"')}</object>` +
      '<p style="font-size:11px;">Watch <a href="http://video.pbs.org/video/2235114746">A debate</a> on PBS.</p>' +
      `<p>Three.</p>${flash("http://www.wnyc.org/media/audioplayer/player.swf", ` flashvars="file=http://www.wnyc.org/audio/xspf/148357/&popurl=http://www.wnyc.org/audio/xspf/148357/%3Fdownload%3Dhttp%3A${mp3}"`)}` +
      '<iframe src="http://www.wnyc.org/widgets/ondemand_player/#file=%2Faudio%2Fxspf%2F198465%2F;containerClass=wnyc"></iframe>',
  }));
  expect(blocks.flatMap(({ type, data }) => type === "embed" ? [data.url]
    : data.content.content.map(({ content: [{ text, marks }] }) => marks ? [text, marks[0].attrs.href] : text))).toEqual([
    "One.", "https://www.youtube-nocookie.com/embed/UaOJDkk9uxw",
    "Two.", "https://player.pbs.org/widget/partnerplayer/2235114746/",
    "Three.", ["Listen (www.podtrac.com)", `https:${mp3}`],
    ["Embedded content (www.wnyc.org)", "http://www.wnyc.org/widgets/ondemand_player/wnyc/#file=/audio/json/198465/&share=1"],
  ]);
});

it("shows AP election results as the results block, which names the address of the page to AP", () => {
  const layout = (n) => `https://interactives.apelections.org/election-results/customers/layouts/organization-layouts/published/1/${n}.html`;
  const frame = (n) => `<iframe class="ap-embed" title="Live results" src="${layout(n)}" width="100%" scrolling="no"></iframe>`;
  const script = '<script defer src="https://interactives.apelections.org/election-results/assets/microsite/resizeClient.js"></script>';
  const { blocks, report } = convert(story("1", {
    html: `[custom_html id="1"]<!-- wp:html -->${frame(3)}<!-- /wp:html -->`,
    meta: { _custom_html_embed_0_html: frame(2) + script },
  }));
  expect(report.issues).toEqual([]);
  expect(blocks.map(block => [block.type, block.data])).toEqual([["embed", { url: layout(2) }], ["embed", { url: layout(3) }]]);
  const mixed = convert(story("1", { html: `<!-- wp:html --><h3>Governor</h3>${frame(2)}${frame(3)}${script}<!-- /wp:html -->` }));
  expect(mixed.blocks.map(block => block.type)).toEqual(["prose", "embed", "embed"]);
});

it("shows no empty box for a custom HTML block with only styles or an old live blog", () => {
  const { blocks } = convert(story("1", {
    html: '<!-- wp:html --><style> .ad {display: none;} </style><!-- /wp:html --><p>Text.</p><!-- wp:html --><div id="24lb_thread"></div>' +
      '<script>s.src = "//v.24liveblog.com/embed/24.js?id=1";</script><!-- /wp:html -->',
  }));
  expect(blocks.map(block => block.type)).toEqual(["prose"]);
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

it("shows quotes, dashes and ellipses as WordPress does, and leaves code and addresses alone", () => {
  const shown = {
    '<p>"I can\'t," she said -- "not in \'99."</p>': "<p>“I can’t,” she said — “not in ’99.”</p>",
    "<p>pages 4--9, a - b, well...</p>": "<p>pages 4–9, a – b, well…</p>",
    '<p>He is 6\' 2" tall. The \'new\' plan, \'til May</p>': "<p>He is 6′ 2″ tall. The ‘new’ plan, ’til May</p>",
    '<p>a 9x12 sheet of &quot;paper&quot;</p>': "<p>a 9×12 sheet of &quot;paper&quot;</p>",
    '<a title="x > y" href="/a--b">"Go"</a>': '<a title="x > y" href="/a--b">“Go”</a>',
    '<a href="/a--b" title="It\'s">"Go"</a><code>"a" -- b</code>': '<a href="/a--b" title="It\'s">“Go”</a><code>"a" -- b</code>',
    "https://example.org/a--b\nnext -- line": "https://example.org/a--b\nnext — line",
  };
  for (const [source, result] of Object.entries(shown)) expect(wordpressTypography(source)).toBe(result);
});

it("shows the photos that exist for the old site's codes and sends the others to review", () => {
  const { blocks, report } = convert(story("1", {
    html: "<p>Text.</p>\n[gallery:/assets/1|/assets/2|/assets/3]\n[img-wide:/assets/1]\n[link:https://example.org/|\nthe report]",
  }), [photo("8", "a.jpg", { guid: "/assets/1" }), photo("9", "b.jpg", { guid: "/assets/2" })]);
  expect(blocks.map(block => block.type)).toEqual(["prose", "image_gallery", "image", "prose"]);
  expect(blocks[1].data.images.map(image => image.assetId)).toEqual(["asset-8", "asset-9"]);
  expect(JSON.stringify(blocks[3])).toContain('"href":"https://example.org/"');
  expect(report.issues.map(issue => issue.code)).toContain("missing_media");
});

it("puts neighboring related stories in one row with their photos", () => {
  const category = [{ taxonomy: "category", slug: "energy", label: "Energy &amp; Environment" }];
  const related = id => story(id, { featuredAttachmentId: "9", taxonomy: category });
  const { blocks } = convert(story("1", { html: '[story id="2"]\n[story id="3"]\n<p>End.</p>\n[story id="4"]' }),
    [related("2"), related("3"), story("4"), photo("9", "a.jpg")]);
  expect(blocks.map(block => block.type)).toEqual(["promotion_playlist", "prose", "link_card"]);
  expect(blocks[0].data.cards).toEqual(["2", "3"].map(id => expect.objectContaining({
    title: `Story ${id}`, summary: "Energy & Environment", imageAssetId: "asset-9", href: `/njspotlight/story-${id}/`,
  })));
  // An article before 2020 shows no photo, also not on a card in a later story.
  const old = convert(story("1", { html: '[story id="2"]' }),
    [{ ...related("2"), postType: "post", postDate: "2019-12-31T10:00:00" }, photo("9", "a.jpg")]);
  expect(old.blocks.map(block => block.type)).toEqual(["link_card"]);
});

it("adds the author box that WordPress shows", () => {
  const author = (login, setting) => ({
    kind: "guestAuthor", postId: "7", login, displayName: "Ann Writer", linkedLogin: null,
    revision: { modifiedAt: "2024-05-06T07:08:09Z" },
    meta: { "cap-description": "Ann covers <b>water</b>.", _thumbnail_id: "9", ...setting },
  });
  const by = (login, category = "energy") => story("1", {
    html: "<p>Text.</p>",
    taxonomy: [{ taxonomy: "author", slug: `cap-${login}`, label: "" }, { taxonomy: "category", slug: category, label: "" }],
  });
  const box = (target, setting) =>
    convert(target, [author("ann", setting), photo("9", "ann.jpg")]).blocks.find(block => block.type === "bio_card");
  const { data } = box(by("ann"), { allow_guest_author_bio: "1" });
  expect(data).toMatchObject({
    name: "Ann Writer", role: "Author", summary: "Ann covers water.", image: { assetId: "asset-9" },
    sourceUrl: "https://njpbs.org/authors/ann-writer/", sourceLabel: "All stories by Ann Writer",
  });
  expect(renderBioCard(data)).toContain('href="/authors/ann-writer/"');
  // Nobody checked these facts on a known day, so the card names none.
  expect(renderBioCard(data)).toContain("Ann covers water.");
  expect(renderBioCard(data)).not.toContain("Checked");
  expect(box(by("ann"), {})).toBeUndefined();
  expect(box(by("ann", "opinion"), {})).toBeDefined();
  expect(box(by("ann", "opinion"), { allow_guest_author_bio: "0" })).toBeUndefined();
});

it("shows a cover's photo once, without the headline it repeats", () => {
  const cover = photo("9", "2022/04/bags.jpg");
  const { blocks, leadMedia, report } = convert(story("1", {
    featuredAttachmentId: "9", excerpt: "The summary",
    html: `<!-- wp:cover {"id":9} --><div class="wp-block-cover"><div role="img" class="wp-block-cover__image-background" style="background-image:url(${cover.attachmentUrl})"></div><div class="wp-block-cover__inner-container"><!-- wp:heading --><h1>Story 1</h1><!-- /wp:heading --><p><strong>The summary</strong></p></div></div><!-- /wp:cover --><p>Text.</p><h2>Story 1</h2>`,
  }), [cover]);
  expect(leadMedia.data.assetId).toBe("asset-9");
  expect(blocks.map(block => block.type)).toEqual(["prose"]);
  expect(blocks[0].data.content.content.map(node => node.type)).toEqual(["paragraph", "heading"]);
  expect(JSON.stringify(blocks)).not.toMatch(/The summary/);
  expect(report.issues.map(issue => issue.code)).toEqual(["missing_alt"]);
  const reworded = convert(story("1", {
    excerpt: "Rising water threatens an old forest in the south",
    html: '<!-- wp:cover --><div class="wp-block-cover"><video class="wp-block-cover__video-background" src="/a.mp4"></video><h2>Rising water threatens to drown an old forest</h2><p>One reader wrote about an old forest path near home</p></div><!-- /wp:cover -->',
  }));
  expect(reworded.report.issues).toEqual([]);
  expect(reworded.blocks[0].data.content.content).toHaveLength(1);
  const logo = photo("8", "2022/04/logo.jpg");
  const kept = convert(story("1", {
    excerpt: "The summary",
    html: `<!-- wp:cover --><div class="wp-block-cover"><p>The summary<img src="${logo.attachmentUrl}"></p></div><!-- /wp:cover -->`,
  }), [logo]);
  expect(kept.blocks.map(block => block.type)).toContain("image");
});

it("keeps the text of a link to a closed service and shows no byline on a number of the day", () => {
  const { blocks, report } = convert(story("1", {
    html: '<p>See <a href="https://storify.com/a/b">the posts</a>.</p><iframe src="https://a.tiles.mapbox.com/v3/x.html"></iframe>' +
      '<iframe src="https://www.google.com/fusiontables/embedviz?viz=MAP"></iframe>',
  }));
  expect(blocks).toHaveLength(1);
  expect(JSON.stringify(blocks)).toContain("the posts");
  expect(JSON.stringify(blocks)).not.toMatch(/storify|mapbox|fusiontables/);
  expect(report.issues.map(issue => issue.code)).toEqual(["closed_service", "closed_service", "closed_service"]);
  const taxonomy = [
    { taxonomy: "author", slug: "cap-staff", label: "" },
    { taxonomy: "category", slug: "number-of-the-day", label: "" },
  ];
  const names = { users: new Map(), guests: new Map([["staff", "News Staff"]]) };
  expect(storyCredits(story("1", { taxonomy }), names).credits).toEqual([]);
  expect(storyCredits(story("1", { taxonomy: taxonomy.slice(0, 1) }), names).credits).toHaveLength(1);
});

it("points a link to an old address of an imported story at its Post, and only then", () => {
  const old = "https://www.njspotlightnews.org";
  const others = [
    story("2", { permalink: `${old}/2012/07/12-0730-2133/` }),
    story("3", { permalink: `${old}/2013/03/13-03-14-a-school/` }),
    story("4", { permalink: `${old}/video/a-clip/` }),
    story("5", { permalink: `${old}/video/the-budget/` }),
    story("7", { permalink: `${old}/video/a-school/` }),
    story("6", { permalink: `${old}/2020/05/the-budget/` }),
  ];
  const href = (url) => {
    const { blocks } = convert(story("1", { html: `<p><a href="${url}">Read it</a></p>` }), others);
    const [node] = blocks[0].data.content.content[0].content;
    expect(node.text).toBe("Read it");
    return node.marks[0].attrs.href;
  };
  expect(href("http://www.njspotlight.com/stories/12/0730/2133/")).toBe("/njspotlight/story-2/");
  expect(href(`${old}/stories/13/03/14/a-school/?ref=mail#top`)).toBe("/njspotlight/story-3/#top");
  expect(href(`${old}/?p=3`)).toBe("/njspotlight/story-3/");
  for (const folder of ["video", "uncategorized", "2012/01/19"])
    expect(href(`${old}/news/${folder}/a-clip/`)).toBe("/njspotlight/story-4/");
  for (const url of [`${old}/?p=9`, `${old}/news/video/the-budget/`, `${old}/news/a-clip/`, `${old}/news/video/a-school/`,
    "https://example.org/video/a-clip/"])
    expect(href(url)).toBe(url);
  // A character of the sentence around the link.
  for (const end of [")", "%20", "/%3E"]) expect(href(`${old}/2020/05/the-budget${end}`)).toBe("/njspotlight/story-6/");
  // A second story with the name counts when it is not in this load.
  const links = linkIndex({ stories: [others[3]], archive: others, slugs: new Map([["5", "the-budget"]]), media: mediaIndex([]) });
  expect(links.get(`${old}/news/video/the-budget/`)).toBeUndefined();
  expect(links.get(`${old}/video/the-budget/`)).toBe("/njspotlight/the-budget/");
  // Our site leads the path of a section, tag or author to its page. It does not know the others.
  for (const path of ["/nj-decides-2023/", "/category/coronavirus-in-new-jersey/", "/tag/water/", "/author/ann-reed/", "/search-results/?q=clean+water"])
    expect(links.get(`http://www.njspotlight.com${path}#top`)).toBe(path);
  for (const url of [`${old}/`, `${old}/welcome/`, "https://example.org/politics/", "not an address"])
    expect(links.get(url)).toBeUndefined();
  // An old link to a file can end with a quotation mark.
  const plan = photo("9", "2024/01/plan.pdf");
  const { blocks } = convert(story("1", { html: `<p><a href="${plan.attachmentUrl}&quot;">Read it</a></p>` }), [plan]);
  expect(JSON.stringify(blocks)).toContain('"https://media.example.org/9.jpg"');
});

it("drops the link from a photo to its own old page, and leads no text to a photo", () => {
  const page = `${site}/2020/05/another-story/ann/`;
  const file = `${site}/wp-content/uploads/sites/12/2015/01/ann.jpg`;
  const { blocks } = convert(story("1", {
    html: `<a href="${page}"><img src="${file}" alt="Ann Reed" /></a><p><a href="${page}">Ann Reed</a></p>`,
  }), [photo("9", "2015/01/ann.jpg", { permalink: page }), story("2", { permalink: `${site}/2020/05/another-story/` })]);
  expect(blocks.map(({ type }) => type)).toEqual(["image", "prose"]);
  expect(blocks[0].data.href).toBeUndefined();
  expect(blocks[1].data.content.content[0].content[0].marks[0].attrs.href).toBe(page);
});

it("says in one line that a chart of the old site is gone when the story has nothing else", () => {
  const chart = '<iframe src="//www.njspotlightnews.org/static/e17_chart.html" width="900" height="600"></iframe>';
  const text = (html) => JSON.stringify(convert(story("1", { html, permalink: "https://www.njspotlightnews.org/2017/11/results/" })).blocks).match(/"text":"[^"]*"/g);
  expect(text(chart)).toEqual(['"text":"This chart is no longer available."']);
  expect(text(`<p>Results by county.</p>${chart}`)).toEqual(['"text":"Results by county."']);
});

it("leads a file address of the site before 2020 to a copy, and keeps only the words when no copy exists", () => {
  const copy = "https://web.archive.org/web/20120105000000/http://www.njspotlight.com/assets/12/0104/2";
  const file = (number, words) => `<a href="/assets/12/0104/${number}">${words}</a>`;
  const { blocks } = convert(story("1", { permalink: "https://www.njspotlightnews.org/2012/01/a-bill/", html:
    `<p>${file(1, "our copy")} ${file(2, "web archive")} ${file(3, "lost")} ${file(4, "unknown")} <a href="https://assets.njspotlight.com/assets/12/0104/1">other host</a></p>` }),
  [photo("9", "2012/01/bill.pdf", { guid: "/assets/12/0104/1" })],
  { oldFiles: new Map([["/assets/12/0104/2", copy], ["/assets/12/0104/3", null]]) });
  const { content } = blocks[0].data.content.content[0];
  expect(content.map(({ text }) => text).join("")).toBe("our copy web archive lost unknown other host");
  expect(content.filter(({ marks }) => marks).map(({ text, marks }) => [text, marks[0].attrs.href])).toEqual([
    ["our copy", "https://media.example.org/9.jpg"], ["web archive", copy],
    ["unknown", "https://www.njspotlightnews.org/assets/12/0104/4"], ["other host", "https://media.example.org/9.jpg"]]);
});

it("drops a first line that only repeats the byline", () => {
  const guests = new Map([["ann", "Ann Reed"], ["lee", "Lee Park"], ["sam", "Sam Cole"]]);
  const taxonomy = [...guests.keys()].map(login => ({ taxonomy: "author", slug: `cap-${login}`, label: "" }));
  const first = (line) => convertStory(story("1", { taxonomy, html: `<p><em>${line}</em></p><p>Text.</p>` }), {
    source: "example-news", lookup: storyLookup([]), media: mediaIndex([]), links: new Map(), names: { users: new Map(), guests },
  }).blocks[0].data.content.content[0].content[0].text;
  expect(first("— Ann Reed, Lee Park and Sam Cole")).toBe("Text.");
  expect(first("Ann Reed and Lee Park report")).toBe("Ann Reed and Lee Park report");
});

it("keeps the parts of a special together", () => {
  const special = (postId, slug, fields = {}) => story(postId, {
    postType: "special", slug, title: `Title ${postId}`, permalink: `${site}/special/${slug}/`, parentPostId: null,
    postDate: "2019-07-16T10:00:00", postDateUtc: "2019-07-16T14:00:00Z", ...fields,
  });
  const event = special("1", "water-event", {
    postDate: "2014-07-02T10:00:00", postDateUtc: "2014-07-02T14:00:00Z", permalink: "https://www.njspotlight.com/special/water-event/",
    taxonomy: [{ taxonomy: "category", slug: "roundtables", label: "Roundtables" }], html: '[toc]<p>Watch <a href="/water-video1/">one</a>.</p>',
  });
  const part = special("2", "water-video1", {
    parentPostId: "1", permalink: "https://www.njspotlight.com/special/water-event/water-video1/", html: "<p>https://www.youtube.com/watch?v=abcdefghijk</p>",
  });
  const draft = special("3", "water-video2", { parentPostId: "1", sourceStatus: "draft" });
  completeStories([event, part, draft]);
  expect(part).toMatchObject({ postDate: "2014-07-02T10:00:00", postDateUtc: "2014-07-02T14:00:00Z", excerpt: "Title 1", taxonomy: event.taxonomy });
  expect([special("4", "clean_water-video1"), special("5", "budget")].map(preferredSlug)).toEqual(["clean-water-video1", "title-5"]);

  const [text, ...none] = convert(event, [part, draft]).blocks;
  expect(none).toEqual([]);
  expect(JSON.stringify(text)).not.toContain("toc");
  expect(JSON.stringify(text)).not.toContain("Title 3");
  // The link in the text and the link in the list.
  expect(JSON.stringify(text).split("/njspotlight/water-video1/")).toHaveLength(3);
  const shown = convert(part, [event, draft]).blocks;
  expect(shown.map(({ type }) => type)).toEqual(["embed", "prose"]);
  expect(JSON.stringify(shown[1])).toContain("/njspotlight/water-event/");
  part.lostVideo = true;
  part.html = "<p>Words.</p>";
  expect(JSON.stringify(convert(part, [event]).blocks[0])).toContain("This video is no longer available.");

  // Nothing of a special that was never published reaches the page of its part.
  const hidden = special("6", "hidden-event", { title: "Unannounced", sourceStatus: "draft" });
  const orphan = special("7", "hidden-video1", { parentPostId: "6", html: "<p>Words.</p>" });
  completeStories([hidden, orphan]);
  expect(orphan).toMatchObject({ excerpt: "", taxonomy: [] });
  expect(JSON.stringify(convert(orphan, [hidden]).blocks)).not.toMatch(/Unannounced|hidden-event/);
});

it("shows the district, party and election of a candidate", () => {
  const term = (taxonomy, label) => ({ taxonomy, slug: label.toLowerCase(), label });
  const candidate = (postId, district, status) => story(postId, {
    postType: "in-the-seat", html: "<strong>Hometown:</strong> Trenton", authorLogin: "editor",
    taxonomy: [term("district", district), term("political-party", "Democrat")],
    meta: { _coveam_cove_player_id: "3001", _coveam_covestatus: status, transcript: "My name is Ann Reed." },
  });
  const [ann, lee] = [candidate("1", "24", "available"), candidate("2", "1-Senate", "not_published")];
  completeStories([ann, lee]);
  expect(ann.taxonomy.slice(2).map(({ label }) => label)).toEqual(["Elections 2019", "In the Seat", "Legislative District 24"]);
  expect(storyCredits(ann, { users: new Map([["editor", "Ed Itor"]]), guests: new Map() }).credits).toEqual([]);
  const shown = convert(ann);
  expect(shown.leadMedia.data.url).toContain("3001");
  expect(JSON.stringify(shown.blocks)).toMatch(/District:.*24.*Political party:.*Democrat.*Election:.*General Assembly, November 5, 2019.*Hometown:.*Transcript.*My name is Ann Reed/);
  expect(convert(lee).leadMedia).toBeNull();
  expect(JSON.stringify(convert(lee).blocks)).toMatch(/District:.*"text":" 1".*State Senate, November 5, 2019/);
  // An incomplete record goes to review and does not stop the import of the others.
  for (const taxonomy of [[], [term("district", "24")], [term("political-party", "Democrat")]]) {
    const incomplete = { ...candidate("3", "24", "available"), taxonomy };
    completeStories([incomplete]);
    expect(importExclusion(incomplete)).toBe("no-district-or-party");
  }
});

it("shows a small table of the old site inside its story", () => {
  const table = { title: "Hospital data", csv: "Hospital,County\nMercy,Essex" };
  const html = '<p>Before.</p>\n[datatable slug="Hospital stats"]After.\n[datatable slug="sal17"]';
  const { blocks, report } = convert(story("1", { html }), [], { tables: new Map([["hospitalstats", table]]) });
  expect(blocks.map(({ type }) => type)).toEqual(["prose", "data_table", "prose"]);
  expect(blocks[1].data).toEqual({ ...table, source: "", sourceHref: "" });
  // The other table has no data in the list. Its code does not reach the page, and the report counts it.
  expect(JSON.stringify(blocks)).not.toContain("sal17");
  expect(report.issues.map(({ code }) => code)).toEqual(["shortcode"]);
  // The text of a theme block is in its comment, as JSON.
  const box = JSON.stringify({ data: { title: "Data", content: 'Before. [datatable slug="Hospital stats"] After.' } });
  const boxed = convert(story("1", { html: `<!-- wp:acf/spotlight-content-sidebar ${box} /-->` }), [], { tables: new Map([["hospitalstats", table]]) });
  expect(boxed.blocks.map(({ type }) => type)).toEqual(["prose", "data_table", "prose"]);
  expect(JSON.stringify(boxed.blocks)).toMatch(/Before\..*Mercy.*After\./);
});

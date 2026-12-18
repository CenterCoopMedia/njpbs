import { describe, expect, it } from "vitest";
import {
  inArticleSegments,
  placeInArticleUnderwriting,
  underwritingPlacements,
  underwritingSlot,
} from "../src/lib/underwriting-render";
import { blocksUnderwriting, underwritingMarkers, withoutUnderwriting } from "../src/lib/underwriting-page";
import { renderHtmlBlock } from "../../packages/content-core/src/content-render";
import type { UnderwritingBuildData } from "../src/lib/underwriting-settings";

const asset = (width: number, height: number) => ({
  url: `/media/${width}x${height}.png`,
  mimeType: "image/png",
  width,
  height,
});
const data = (assets: UnderwritingBuildData["assets"]): UnderwritingBuildData => ({
  settingId: "public-underwriting",
  sourceVersion: 1,
  publishedAt: "2026-12-01T05:00:00.000Z",
  label: "Underwriting",
  labelHref: "/sponsorship/",
  items: [
    {
      id: "njea",
      advertiser: "NJEA",
      href: "https://www.njea.org/",
      spots: ["banner"],
      sites: ["njpbs"],
      paused: false,
      startsAt: "2026-12-01T05:00:00.000Z",
      endsAt: "2027-03-01T05:00:00.000Z",
      excludedTags: [],
      creatives: { billboard: { assetId: "wide", alt: "NJEA" }, mobile: { assetId: "phone", alt: "NJEA" } },
    },
  ],
  assets,
});
const context = { site: "njpbs" as const, now: Date.parse("2027-01-15T12:00:00.000Z") };

describe("underwritingPlacements", () => {
  it("carries a later booking hidden, so a cached page can start it on time", () => {
    const [placement] = underwritingPlacements(data({ wide: asset(970, 250) }), "banner", {
      site: "njpbs",
      now: Date.parse("2026-11-20T12:00:00.000Z"),
    });
    expect(placement).toMatchObject({ id: "njea", live: false, startsAt: "2026-12-01T05:00:00.000Z" });
  });
  it("accepts a 2x wide creative and adds the phone image when its shape fits", () => {
    const [placement] = underwritingPlacements(
      data({ wide: asset(1940, 500), phone: asset(320, 100) }),
      "banner",
      context,
    );
    expect(placement?.live).toBe(true);
    expect(placement?.labelHref).toBe("/sponsorship/");
    expect(Object.keys(placement?.images ?? {})).toEqual(["billboard", "mobile"]);
    expect(placement?.images.billboard).toMatchObject({ width: 970, height: 250, url: "/media/1940x500.png" });
  });
  it("drops a misshapen phone image but keeps the banner", () => {
    expect(
      Object.keys(
        underwritingPlacements(data({ wide: asset(970, 250), phone: asset(300, 250) }), "banner", context)[0]?.images ??
          {},
      ),
    ).toEqual(["billboard"]);
  });
  it("shows nothing when the required image is missing or misshapen", () => {
    expect(underwritingPlacements(data({ phone: asset(320, 100) }), "banner", context)).toEqual([]);
    expect(underwritingPlacements(data({ wide: asset(728, 90) }), "banner", context)).toEqual([]);
  });
});

describe("underwritingSlot", () => {
  const placements = underwritingPlacements(data({ wide: asset(970, 250), phone: asset(320, 100) }), "banner", context);
  const classes = (variant: string) =>
    underwritingSlot({ placements, variant }).placements.map(({ links }) => links.map((link) => link.className));
  it("links the wide and phone images on a banner, and only the spot image elsewhere", () => {
    expect(classes("banner")).toEqual([["underwriting__link--wide", "underwriting__link--phone"]]);
    expect(classes("rail")).toEqual([]);
  });
  it("resolves in-article placements using the 300x250 rectangle creative for inline slots", () => {
    const inArticleData: UnderwritingBuildData = {
      ...data({ rect: asset(600, 500) }),
      items: [
        {
          ...data({}).items[0],
          spots: ["in-article"],
          sites: ["njpbs", "spotlight"],
          creatives: { rectangle: { assetId: "rect", alt: "NJEA in-article" } },
        },
      ],
    };
    const njpbs = underwritingPlacements(inArticleData, "in-article", context);
    const spotlight = underwritingPlacements(inArticleData, "in-article", { ...context, site: "spotlight" });
    expect(njpbs).toHaveLength(1);
    expect(spotlight).toHaveLength(1);
    expect(njpbs[0]?.images.rectangle).toMatchObject({ width: 300, height: 250, url: "/media/600x500.png" });
    expect(underwritingSlot({ placements: njpbs, variant: "inline", lazy: true }).placements).toHaveLength(1);
  });
  it("shows the booking's own label, credit and in-article size, and places it after its paragraph", () => {
    const base = data({ wide: asset(970, 250) });
    const custom: UnderwritingBuildData = {
      ...base,
      items: [
        {
          ...base.items[0],
          spots: ["in-article"],
          label: "Supported by",
          credit: "NJEA, representing New Jersey educators.",
          inArticleSize: "billboard",
          inArticleAfterParagraph: 2,
          creatives: { billboard: { assetId: "wide", alt: "NJEA" } },
        },
      ],
    };
    const placements = underwritingPlacements(custom, "in-article", context);
    expect(placements[0]).toMatchObject({
      label: "Supported by",
      advertiser: "NJEA",
      credit: "NJEA, representing New Jersey educators.",
      inArticleSize: "billboard",
      afterParagraph: 2,
    });
    const [slot] = underwritingSlot({ placements, variant: "in-article" }).placements;
    expect(slot).toMatchObject({ size: "billboard", links: [{ image: { width: 970, height: 250 } }] });
    const blocks = [
      {
        id: "body",
        type: "prose",
        order: 0,
        visible: true,
        data: {
          content: {
            type: "doc",
            content: ["One", "Two", "Three"].map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
          },
        },
      },
    ];
    const placed = placeInArticleUnderwriting(blocks as never, placements);
    expect(placed.slots).toEqual([{ at: 1, placements }]);
    expect(placeInArticleUnderwriting(blocks.slice(0, 0) as never, placements).slots).toEqual([]);
    expect(
      inArticleSegments(placed.blocks, placed.slots).map((segment) => [segment.start, segment.after.length]),
    ).toEqual([
      [0, 1],
      [1, 0],
    ]);
  });
  it("falls back to the site-wide label and the rectangle after paragraph 3", () => {
    const base = data({ rect: asset(300, 250) });
    const items = [
      { ...base.items[0], spots: ["in-article" as const], creatives: { rectangle: { assetId: "rect", alt: "NJEA" } } },
    ];
    expect(underwritingPlacements({ ...base, items }, "in-article", context)[0]).toMatchObject({
      label: "Underwriting",
      inArticleSize: "rectangle",
      afterParagraph: 3,
    });
  });
});

describe("blocksUnderwriting", () => {
  const nonce = "6d1c2b3a-4e5f-4a7b-8c9d-0e1f2a3b4c5d";
  const { start, end } = underwritingMarkers(nonce);

  // Custom HTML as staff write it, rendered into its frame.
  const custom = (html: string) => renderHtmlBlock({ html });

  it.each([
    custom('<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>'),
    custom('<video src="https://media.njpbs.org/clip.mp4"></video>'),
    custom("<p>Chart</p><script>document.body.append(document.createElement('video'))</script>"),
    custom('<script src="https://public.flourish.studio/resources/embed.js"></script>'),
    custom('<img src="/a.png" onload="build()">'),
    custom('<a href=" java\tscript:build()">Play</a>'),
    custom('<meta http-equiv="Refresh" content="0; url=https://www.youtube.com/embed/abcdefghijk">'),
    custom('<object data="https://www.youtube.com/v/abcdefghijk"></object>'),
    custom('<iframe src="/watch/programs/river-stories/"></iframe>'),
    custom(
      `<iframe srcdoc="${'<iframe src="https://player.pbs.org/viralplayer/1/"></iframe>'.replaceAll('"', "&quot;")}"></iframe>`,
    ),
    custom('<svg><a href="javascript:build()"><text>Play</text></a></svg>'),
    custom(
      '<iframe name="player"></iframe><a target="player" href="https://www.youtube.com/embed/abcdefghijk">Play</a>',
    ),
    custom('<a href="https://www.youtube.com/embed/abcdefghijk" target="_self">Play</a>'),
    custom('<a href="https://www.youtube.com/embed/abcdefghijk">Play</a>'),
    custom(
      '<iframe name="_blan\u212a"></iframe><a target="_blan\u212a" href="https://www.youtube.com/embed/abcdefghijk">Play</a>',
    ),
    custom('<base target="_blank"><a href="https://www.youtube.com/embed/abcdefghijk">Play</a>'),
    custom(
      '<base href="https://www.youtube.com/embed/abcdefghijk"><iframe name="p"></iframe><a target="p" href="#x">Play</a>',
    ),
    custom(
      '<iframe name=" _blank "></iframe><a target=" _blank " href="https://www.youtube.com/embed/abcdefghijk">Play</a>',
    ),
    custom(
      '<form action="https://www.youtube.com/embed/abcdefghijk" target="_blank"><button formtarget="_self">Play</button></form>',
    ),
    custom(
      `<iframe srcdoc="${'<a href="https://www.youtube.com/embed/abcdefghijk">Play</a>'.replaceAll('"', "&quot;")}"></iframe>`,
    ),
    '<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>',
    '<iframe src="https://www.youtube.com/embed/abcdefghijk" src="/local"></iframe>',
    '<iframe title="Video" data-deferred-youtube-src="https://www.youtube.com/embed/abcdefghijk"></iframe>',
    '<script src="//platform.twitter.com/widgets.js"></script>',
    '<video src="/clip.mp4"></video>',
    "<section data-post-lead-player></section>",
    "<template><section data-home-newscast-player></section></template>",
  ])("removes underwriting beside a player or Custom HTML that can play video: %s", (html) => {
    expect(blocksUnderwriting(`<p>Story</p>${html}`, nonce)).toBe(true);
  });

  it.each([
    '<iframe src="https://interactives.apelections.org/election-results/2026-11-03/"></iframe>',
    "<p>Set the srcdoc= attribute, or use &lt;video&gt; in HTML.</p>",
    `${start}<aside><img alt="Use <video> in HTML" src="/a.png"></aside>${end}`,
    '<iframe src="https://datawrapper.dwcdn.net/abc/1/"></iframe>',
    '<a href="https://www.youtube.com/watch?v=abcdefghijk">Watch</a>',
    custom("<p>Chart</p>"),
    custom('<a href="https://example.org/" target="_BLANK">Source</a>'),
    custom(
      '<h2>Results</h2><iframe src="https://flo.uri.sh/visualisation/123/embed"></iframe><img src="/a.png" alt="Map">',
    ),
    custom(
      '<p>Paste &lt;script&gt; or onload= code, or a javascript: link.</p><a href="https://www.youtube.com/watch?v=abcdefghijk" target="_blank">Watch</a>',
    ),
  ])("keeps underwriting beside maps, embeds, code-free Custom HTML and text about markup: %s", (html) => {
    expect(blocksUnderwriting(`<p>Story</p>${html}`, nonce)).toBe(false);
  });
});

describe("withoutUnderwriting", () => {
  const nonce = "0b4f6c1e-9d7a-4c8e-8f21-5a3b2c1d0e9f";
  const { start, end } = underwritingMarkers(nonce);
  // Astro leaves < and > unescaped in attribute values, so staff text can look like markup.
  const slot = (id: string) =>
    `${start}<aside class="underwriting" aria-label="Support > sponsors </aside> <!--/underwriting:guess-->"><img alt="${id}"></aside>${end}`;
  it("removes every slot between this render's markers, whatever staff text holds", () => {
    const page = `<main><p>Story</p>${slot("one")}<aside class="note">Keep</aside>${slot("two")}</main>`;
    expect(withoutUnderwriting(page, nonce)).toBe('<main><p>Story</p><aside class="note">Keep</aside></main>');
  });
  it("drops the rest of an unclosed slot instead of leaking it", () => {
    expect(withoutUnderwriting(`<p>Story</p>${start}<aside>ad`, nonce)).toBe("<p>Story</p>");
  });
});

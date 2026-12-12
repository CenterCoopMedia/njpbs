import { describe, it, expect } from "vitest";
import { parseBlocks, SCROLL_STORY_LIMITS } from "../../packages/content-core/src/content-model";

// Block validation cases for parseBlocks. Functions runs the same code, compiled
// to functions/lib/content-blocks.js by `npm run functions:build`.

// A well-formed TipTap document, the shape prose/faq/card bodies must carry.
const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const videoHash = "0123456789abcdef".repeat(4);
const videoPublic = {
  url: `https://media.njpbs.org/cms-media/video/abc123/${videoHash}.mp4`,
  posterUrl: `https://media.njpbs.org/cms-media/video/abc123/${videoHash}.jpg`,
  width: 1920,
  height: 1080,
  mimeType: "video/mp4",
};

const step = { text: "Morning commuters arrive.", assetId: "platform", alt: "A railway platform", caption: "" };
const mediaStep = { ...step, assetId: "", alt: "" };
const stepVideo = { sourceId: "video-library", assetId: "train-clip", title: "Train arrival" };
const stepFigure = {
  datasetId: "on-time-trips",
  version: { mode: "pinned", releaseId: "september" },
  display: "expanded",
};

// A valid block of every catalog type, so the accept path is exercised per type.
const validBlocks = [
  { id: "h", type: "headline", order: 0, visible: true, data: { text: "Tonight", level: 2 } },
  { id: "h2", type: "headline", order: 1, visible: true, data: { text: "No level" } },
  { id: "p", type: "prose", order: 2, visible: true, data: { content: doc("Body") } },
  {
    id: "img",
    type: "image",
    order: 3,
    visible: false,
    section: "hero",
    data: { assetId: "a1", alt: "Alt", caption: "Cap" },
  },
  {
    id: "gal",
    type: "image_gallery",
    order: 4,
    visible: true,
    data: { images: [{ itemId: "image-1", assetId: "a2", alt: "A" }] },
  },
  {
    id: "scroll",
    type: "scroll_story",
    order: 30,
    visible: true,
    data: {
      steps: [step, { ...mediaStep, video: stepVideo }, { ...mediaStep, figure: stepFigure }],
    },
  },
  {
    id: "cta",
    type: "cta_row",
    order: 5,
    visible: true,
    data: { ctas: [{ label: "Give", href: "https://x", variant: "primary" }] },
  },
  {
    id: "cards",
    type: "card_grid",
    order: 6,
    visible: true,
    data: { cards: [{ itemId: "card-1", label: "Watch", title: "T", body: doc("b"), href: "/x" }] },
  },
  {
    id: "link",
    type: "link_card",
    order: 17,
    visible: true,
    data: {
      title: "Story",
      url: "https://example.com/story",
      source: "Outlet",
      date: "2026-09-17",
      summary: "Summary",
    },
  },
  { id: "faq", type: "faq_item", order: 7, visible: true, data: { question: "Q?", answer: doc("A") } },
  {
    id: "coverage",
    type: "coverage_list",
    order: 16,
    visible: true,
    data: { entries: [{ title: "Story", outlet: "Outlet", date: "2026-09-17", url: "https://example.com/story" }] },
  },
  {
    id: "emb",
    type: "embed",
    order: 8,
    visible: true,
    data: { url: "https://y", host: "youtube", caption: "c", width: 640, height: 360 },
  },
  {
    id: "ap-map",
    type: "embed",
    order: 28,
    visible: true,
    data: {
      url: "https://interactives.apelections.org/election-results/customers/layouts/organization-layouts/published/111593/29191.html",
      heading: "June archive",
      caption: "June 2 primary",
      mapSize: "large",
      mobileHeight: 1100,
      mapWidth: "wide",
    },
  },
  {
    id: "shelf",
    type: "content_shelf",
    order: 9,
    visible: true,
    data: { title: "Featured", source: "pbs_featured", itemLimit: 8, moreLabel: "Browse all", moreHref: "/watch/" },
  },
  {
    id: "topic",
    type: "topic_shelf",
    order: 10,
    visible: true,
    data: {
      title: "More on Delaney Hall",
      topic: "delaney-hall",
      source: "njpbs_related_index",
      itemLimit: 4,
      sort: "newest",
      pinned: [{ id: "a-story" }],
    },
  },
  {
    id: "topic2",
    type: "topic_shelf",
    order: 11,
    visible: true,
    data: { title: "Related", topic: "budget", source: "njpbs_related_index", itemLimit: 12, sort: "curated" },
  },
  {
    id: "play",
    type: "video_playlist",
    order: 12,
    visible: true,
    data: { title: "Watch", topic: "immigration", library: "njpbs_watch", itemLimit: 6, sort: "oldest" },
  },
  {
    id: "sponsors",
    type: "sponsor_strip",
    order: 18,
    visible: true,
    data: { heading: "Sponsors", sponsorIds: ["sponsor-1"], layout: "row" },
  },
  {
    id: "promo",
    type: "promotion_playlist",
    order: 13,
    visible: true,
    data: {
      title: "Remembering Dolly Parton",
      placement: "before_featured",
      cards: [
        {
          itemId: "promo-1",
          title: "Program one",
          summary: "Summary one",
          imageAssetId: "promo-a",
          alt: "Program one",
          href: "/watch/one/",
        },
        {
          itemId: "promo-2",
          title: "Program two",
          summary: "Summary two",
          imageAssetId: "promo-b",
          alt: "Program two",
          href: "https://www.pbs.org/video/two/",
        },
        {
          itemId: "promo-3",
          title: "Program three",
          summary: "Summary three",
          imageAssetId: "promo-c",
          alt: "",
          altDecorative: true,
          href: "/watch/three/",
        },
      ],
    },
  },
  {
    id: "newsletter",
    type: "newsletter_signup",
    order: 18,
    visible: true,
    data: { newsletterIds: ["newsletter-one"], heading: "Get updates" },
  },
  {
    id: "table",
    type: "data_table",
    order: 14,
    visible: true,
    data: {
      title: "County population",
      csv: "County,Population\nEssex,854917",
      source: "U.S. Census Bureau",
      sourceHref: "https://www.census.gov/",
    },
  },
  { id: "div", type: "divider", order: 15, visible: true, data: {} },
  {
    id: "vid",
    type: "video",
    order: 19,
    visible: true,
    data: { sourceId: "video-library", assetId: "abc123", title: "Clip" },
  },
  {
    id: "vid2",
    type: "video",
    order: 20,
    visible: true,
    data: { sourceId: "video-library", assetId: "abc123", title: "Clip", caption: "A caption", public: videoPublic },
  },
  {
    id: "record",
    type: "record_card",
    order: 18,
    visible: true,
    data: { recordKind: "program", recordId: "program_1", variant: "compact" },
  },
];

describe("parseBlocks", () => {
  it("accepts the full valid set", () => {
    expect(parseBlocks(validBlocks).ok).toBe(true);
  });

  it.each([
    { steps: [], draft: true },
    { steps: [{ ...step, text: " " }], draft: true },
    { steps: [{ ...step, alt: "" }], draft: true },
    { steps: [{ ...step, privateNote: "working copy" }], draft: false },
    { steps: [{ ...step, video: stepVideo }], draft: false },
    { steps: [{ ...mediaStep, video: stepVideo, figure: stepFigure }], draft: false },
    { steps: [{ ...mediaStep, video: { ...stepVideo, title: "" } }], draft: true },
    { steps: [{ ...mediaStep, figure: { ...stepFigure, version: { mode: "pinned", releaseId: "" } } }], draft: true },
    { steps: [{ ...mediaStep, figure: { ...stepFigure, privateNotes: "Unpublished notes" } }], draft: false },
    { steps: Array(SCROLL_STORY_LIMITS.steps + 1).fill(step), draft: false },
  ])("enforces scroll story limits and draft completeness", ({ steps, draft }) => {
    const input = [{ id: "scroll", type: "scroll_story", order: 0, visible: true, data: { steps } }];
    expect(parseBlocks(input, { complete: false }).ok).toBe(draft);
    expect(parseBlocks(input, { complete: true }).ok).toBe(false);
  });

  it("rejects source-owned fields copied into a content shelf", () => {
    const copiedShelf = [
      {
        id: "shelf",
        type: "content_shelf",
        order: 0,
        visible: true,
        data: {
          title: "Featured",
          source: "pbs_featured",
          itemLimit: 8,
          moreLabel: "Browse all",
          moreHref: "/watch/",
          items: [{ title: "A stale copied card" }],
          cards: [{ title: "Another stale copied card" }],
        },
      },
    ];
    const rejection = {
      ok: false,
      error: "blocks[0] has invalid data for content_shelf",
    };

    expect(parseBlocks(copiedShelf)).toEqual(rejection);
  });
});

it("keeps incomplete visible drafts typed without admitting them for publication", () => {
  const blocks = [
    {
      id: "draft-shelf",
      type: "promotion_playlist",
      order: 0,
      visible: true,
      data: { title: "", placement: "before_featured", cards: [] },
    },
  ];
  expect(parseBlocks(blocks, { complete: false }).ok).toBe(true);
  expect(parseBlocks(blocks).ok).toBe(false);
  expect(parseBlocks([{ ...blocks[0], data: { ...blocks[0].data, title: 42 } }], { complete: false }).ok).toBe(false);
});

it("keeps an incomplete link card draft and reject it from publication", () => {
  const blocks = [
    {
      id: "draft-link",
      type: "link_card",
      order: 0,
      visible: true,
      data: { title: "", url: "javascript:alert(1)" },
    },
  ];
  expect(parseBlocks(blocks, { complete: false }).ok).toBe(true);
  expect(parseBlocks(blocks).ok).toBe(false);
});

it.each([
  "https://user:secret@example.test/",
  "http://user@example.test/",
  "https://:secret@example.test/",
  "HTTPS://us%65r:p%40ss@example.test/",
  "https://",
])("publication refuses unsafe web links: %s", (href) => {
  const inputs = [
    [{ id: "link", type: "link_card", order: 0, visible: true, data: { title: "Story", url: href } }],
    [
      {
        id: "promo",
        type: "promotion_playlist",
        order: 0,
        visible: true,
        data: {
          title: "Programs",
          placement: "before_featured",
          cards: [{ itemId: "one", title: "Program", summary: "Summary", imageAssetId: "image", alt: "Program", href }],
        },
      },
    ],
  ];
  for (const input of inputs) {
    expect(parseBlocks(input).ok).toBe(false);
  }
});

describe("incomplete record card drafts", () => {
  it("accepts an unselected card only in an incomplete save", () => {
    const input = [
      { id: "card", type: "record_card", order: 0, visible: true, data: { recordKind: "program", recordId: "" } },
    ];
    expect(parseBlocks(input, { complete: false }).ok).toBe(true);
    expect(parseBlocks(input, { complete: true }).ok).toBe(false);
  });
});

describe("Kids record card policy", () => {
  it("rejects newsletter cards on Kids for draft and publish", () => {
    const cards = [
      {
        id: "card",
        type: "record_card",
        order: 0,
        visible: true,
        data: { recordKind: "newsletter", recordId: "newsletter_1" },
      },
    ];
    expect(parseBlocks(cards, { pageId: "kids", complete: false })).toMatchObject({ ok: false });
    expect(parseBlocks(cards, { pageId: "kids" })).toMatchObject({ ok: false });
    expect(parseBlocks(cards, { pageId: "about", complete: false }).ok).toBe(true);
  });
});

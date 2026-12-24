import { defineCollection } from "astro:content";
import { collections as production } from "../../../src/content.config";
import type { UnderwritingBuildData } from "../../../src/lib/underwriting-settings";
import { staticFixtureContent } from "../published-pages/fixtures";

const fixture = staticFixtureContent();
const post = fixture.posts[0];
const artwork = "/brand/spotlight/energy-environment.jpg";
const creative = (width: number, height: number) => ({ url: artwork, mimeType: "image/jpeg" as const, width, height });
const underwriting: UnderwritingBuildData = {
  settingId: "public-underwriting",
  sourceVersion: 1,
  publishedAt: "2020-01-01T00:00:00.000Z",
  label: "Support provided by",
  labelHref: "/sponsorship/",
  // Two back-to-back bookings in every spot; the audit crosses their boundary.
  items: [
    { id: "fixture-booking", startsAt: "2020-01-01T00:00:00.000Z", endsAt: "2098-01-01T00:00:00.000Z" },
    { id: "fixture-next-booking", startsAt: "2098-01-01T00:00:00.000Z", endsAt: "2099-01-01T00:00:00.000Z" },
  ].map((booking) => ({
    ...booking,
    advertiser: "Fixture sponsor",
    credit: "Supporting reporting on New Jersey schools and the communities around them.",
    href: "https://example.org/",
    spots: ["banner", "rail", "in-article"],
    sites: ["njpbs", "spotlight"],
    paused: false,
    excludedTags: [],
    creatives: {
      billboard: { assetId: "banner", alt: "Fixture sponsor" },
      mobile: { assetId: "phone", alt: "Fixture sponsor" },
      rectangle: { assetId: "rail", alt: "Fixture sponsor" },
    },
  })),
  assets: { banner: creative(970, 250), phone: creative(320, 100), rail: creative(300, 250) },
};

function collection(name: string, rows: { id: string; data: object }[]) {
  return defineCollection({
    loader: {
      name: `public-cls-${name}`,
      async load({ store }) {
        store.clear();
        for (const { id, data } of rows) store.set({ id, data: { ...data } });
      },
    },
  });
}

const paragraph = (text: string) => ({ type: "paragraph" as const, content: [{ type: "text" as const, text }] });
const fourParagraphBlocks = [
  {
    id: "body",
    type: "prose" as const,
    visible: true,
    order: 0,
    data: {
      content: {
        type: "doc" as const,
        content: [
          paragraph("First reporting paragraph introduces the New Jersey story."),
          paragraph("Second reporting paragraph adds regional background and context."),
          paragraph("Third reporting paragraph precedes the in-article underwriting slot."),
          paragraph("Fourth reporting paragraph follows the in-article underwriting slot."),
        ],
      },
    },
  },
];

const heading = (text: string) => ({
  type: "heading" as const,
  attrs: { level: 2 },
  content: [{ type: "text" as const, text }],
});
const readingBlocks = [
  {
    id: "body",
    type: "prose" as const,
    visible: true,
    order: 0,
    data: {
      content: {
        type: "doc" as const,
        content: [
          paragraph("The reading layout keeps a long story to a comfortable line length on wide screens."),
          heading("What changed this year"),
          paragraph("Towns along the shore rebuilt dunes and moved bus routes away from flooded streets."),
          paragraph("Residents asked for earlier warnings and clearer maps of the evacuation routes."),
          heading("What comes next"),
          paragraph("The county plans a second round of public meetings before the summer season."),
        ],
      },
    },
  },
];

const posts = [
  {
    ...post,
    blocks: fourParagraphBlocks,
    categories: ["News"],
    tags: ["Education"],
    credits: [{ name: "NJ PBS staff" }],
  },
  {
    ...post,
    postId: "cls-second-post",
    slug: "more-community-reporting",
    previousSlugs: [],
    path: "/posts/more-community-reporting/",
    title: "More community reporting",
    categories: ["Culture"],
    tags: ["Community"],
  },
  {
    ...post,
    blocks: fourParagraphBlocks,
    postId: "cls-spotlight-post",
    slug: "spotlight-community-reporting",
    previousSlugs: [],
    spotlightNews: true,
    path: "/njspotlight/spotlight-community-reporting/",
    title: "Spotlight community reporting",
    corrections: [
      { date: "2026-12-24", text: "An earlier version gave the wrong year for the county vote. It was 2025." },
    ],
    categories: ["News"],
    tags: [],
  },
  // Reading layout with related links: two live Posts and one id with no live Post.
  {
    ...post,
    blocks: readingBlocks,
    postId: "cls-reading-post",
    slug: "reading-related-fixture",
    previousSlugs: [],
    path: "/posts/reading-related-fixture/",
    title: "Shore towns plan for the next storm season",
    summary: "Residents and county planners describe the changes since the last flood.",
    publishedLayout: "reading" as const,
    relatedPostIds: ["cls-second-post", "cls-spotlight-post", "cls-withdrawn-post"],
    categories: ["News"],
    tags: ["Community"],
  },
  {
    ...post,
    blocks: readingBlocks,
    postId: "cls-reading-video",
    slug: "reading-video-fixture",
    previousSlugs: [],
    path: "/posts/reading-video-fixture/",
    title: "Coastal voices: a New Jersey story",
    summary: "Community members share the places and people shaping their towns.",
    heroImage: null,
    leadMedia: {
      kind: "embed" as const,
      data: { url: "https://youtu.be/dQw4w9WgXcQ", title: "Coastal voices", caption: "Produced by NJ PBS" },
    },
    publishedLayout: "reading" as const,
    categories: ["News"],
    tags: ["Community"],
  },
];

export const collections = {
  ...production,
  cmsPosts: collection(
    "posts",
    posts.map((data) => ({ id: data.postId, data })),
  ),
  cmsPrograms: collection(
    "programs",
    fixture.programs.map((data) => ({
      id: data.programId,
      data: { ...data, keyArt: { ...data.keyArt, url: artwork }, watchUrl: "/watch/" },
    })),
  ),
  cmsPublicSiteChrome: collection("underwriting", [{ id: underwriting.settingId, data: underwriting }]),
};

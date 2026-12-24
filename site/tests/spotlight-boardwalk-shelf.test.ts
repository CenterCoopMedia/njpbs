import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

// The media origin and the section address come from the deployment environment.
vi.stubEnv("CMS_DEPLOYMENT_ENVIRONMENT", "development");
const { main } = await import("../scripts/sync-spotlight-news.mjs");
const { adaptHomeSpotlight } = await import("../../packages/content-core/src/home-spotlight-source");
const { resolveHomeShelf } = await import("../../packages/content-core/src/home-source-catalog");
const { CMS_MEDIA_ORIGIN } = await import("../../packages/content-core/src/media-origin");
const { renderHomeNewsRail } = await import("../../packages/content-core/src/home-rail-render");
const { createHomeSourceSnapshot } = await import("../src/lib/home-sources");
const { homeCompositionDefaults } = await import("../../packages/content-core/src/home-composition");
const shared = await import("../../packages/content-core/src/home-composition-contract");
const server = createRequire(import.meta.url)("../../functions/lib/home-composition-contract.js");

it("fills the home shelf from the stories in Boardwalk, and never from the old site", async () => {
  const hash = "a".repeat(64);
  const file = `${CMS_MEDIA_ORIGIN}/cms-media/general/photo/`;
  const image = {
    url: `${file}${hash}.jpg`,
    mimeType: "image/jpeg",
    width: 1152,
    height: 648,
    thumbnails: [{ url: `${file}thumbs/${hash}-w480.webp`, width: 480, height: 270 }],
  };
  const story = {
    title: "Budget & schools",
    byline: "Ann Reed",
    publishedAt: "2026-12-08T10:00:00Z",
    topics: ["Budget"],
  };
  const fetchImpl = vi.fn<typeof fetch>(async () =>
    Response.json([
      { ...story, slug: "first", image },
      { ...story, slug: "second", image: null },
    ]),
  );
  const directory = await mkdtemp(path.join(tmpdir(), "shelf-"));
  const output = path.join(directory, "news.json");
  await main({ CMS_DEPLOYMENT_ENVIRONMENT: "development", SPOTLIGHT_NEWS_OUTPUT: output }, fetchImpl);
  const saved = JSON.parse(await readFile(output, "utf8"));
  await rm(directory, { recursive: true });
  expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/spotlight/newest"]);

  const cutoffAt = saved.checkedAt;
  const source = adaptHomeSpotlight({ status: "ready", ...saved }, { cutoffAt });
  expect(source.browseHref).toBe("/njspotlight/");
  expect(source.cards).toMatchObject([
    { href: "/njspotlight/first/", byline: "Ann Reed", image: { url: image.url, thumbnails: image.thumbnails } },
    { href: "/njspotlight/second/", image: { url: expect.stringContaining("/brand/spotlight/budget") } },
  ]);

  // Staff saved this shelf before the move.
  const block = {
    type: "content_shelf",
    section: "home-spotlight",
    data: { source: "spotlight_news", moreHref: "https://www.njspotlightnews.org/", itemLimit: 8 },
  } as unknown as Parameters<typeof resolveHomeShelf>[0];
  const catalog = { cutoffAt, sources: { "home-spotlight": { status: "ready", ...source, checkedAt: cutoffAt } } };
  const shelf = resolveHomeShelf(block, catalog as unknown as Parameters<typeof resolveHomeShelf>[1]);
  expect([shelf.browseHref, shelf.cards.length]).toEqual(["/njspotlight/", 2]);

  const news = createHomeSourceSnapshot({ cards: [] }, saved).spotlight.cards;
  const html = renderHomeNewsRail(news);
  expect(html).toContain('href="/njspotlight/first/">');
  expect(html).toContain(`${hash}-w480.webp 480w`);
  expect(html).not.toMatch(/njspotlightnews\.org|_blank|new tab/);
});

it("accepts the new and the saved address of the shelf when staff save Home", () => {
  expect(server.HOME_DESTINATIONS).toEqual(shared.HOME_DESTINATIONS);
  const errors = ["/njspotlight/", "https://www.njspotlightnews.org/", "/watch/"].map((moreHref) => {
    const blocks = structuredClone(homeCompositionDefaults());
    const shelf = blocks.find(({ section }) => section === "home-spotlight")!;
    Object.assign(shelf.data, { moreHref });
    const error = shared.homeCompositionError("home", 2, blocks);
    expect(server.homeCompositionError("home", 2, blocks)).toBe(error);
    return error;
  });
  expect(errors).toEqual([null, null, "Keep the Home shelf's assigned source and approved destination."]);
});

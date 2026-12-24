// @vitest-environment node
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { ContentShelfBlock } from "../../packages/content-core/src/content-model";
import { resolveHomeShelf } from "../../packages/content-core/src/home-source-catalog";
import { resolveHomeHeroItems } from "../src/lib/home-hero-items";
import { projectPublishedPageRead } from "../src/lib/published-page-render";
import { now, publishedPageRead, retainedHomeSources } from "./fixtures/published-pages/fixtures";
import { registeredAuthor } from "./fixtures/shadow-posts/fixtures";

const { selectHomePosts } = createRequire(import.meta.url)("../../functions/lib/home-post-selection.js");
const sha = "a".repeat(40);

/** 200 Posts, the newest first. Each third one belongs to NJ Spotlight News; each seventh has the hero tag. */
const cards = Array.from({ length: 200 }, (_, index) => {
  const card = structuredClone(registeredAuthor) as unknown as {
    document: {
      id: string;
      publishAt: string;
      published: { publishedAt: string; metadata: Record<string, unknown> };
    };
  };
  const publishedAt = new Date(now.getTime() - (index + 1) * 3_600_000).toISOString();
  const { metadata } = card.document.published;
  card.document.id = `post-${String(index).padStart(3, "0")}`;
  card.document.publishAt = card.document.published.publishedAt = publishedAt;
  Object.assign(metadata, {
    title: `Post ${index}`,
    slug: `post-${index}`,
    previousSlugs: [],
    tags: index % 7 === 0 ? ["top story"] : ["other"],
  });
  for (const key of ["date", "editorialDateSource"]) delete metadata[key];
  metadata.firstPublishedAt = publishedAt;
  if (index % 3 === 0) metadata.spotlightNews = true;
  return card;
});
const shelf = (id: string, itemLimit: number, selectedIds?: string[], visible = true) => ({
  id,
  type: "content_shelf",
  section: "home-posts",
  order: 1,
  visible,
  data: {
    title: "Posts",
    source: "station_posts",
    itemLimit,
    moreLabel: "All Posts",
    moreHref: "/posts/",
    ...(selectedIds ? { selectedIds } : {}),
  },
});
const tagHero = { mode: "tag", source: "cms_posts", value: "top story", limit: 5 };
const homes = {
  "one automatic shelf": { blocks: [shelf("a", 8)] },
  "two automatic shelves": { blocks: [shelf("a", 8), shelf("b", 24)] },
  "picked Posts": { blocks: [shelf("a", 3, ["post-150", "post-160"])] },
  "a hero rule": { blocks: [shelf("a", 6)], homeHero: tagHero },
  "a hidden shelf": { blocks: [shelf("a", 24, undefined, false)] },
};
const select = (page: object, shownOnly: boolean) =>
  selectHomePosts({
    page,
    rows: cards.map((card, index) => ({ id: card.document.id, document: card.document, sort: -index })),
    shownOnly,
  }).map((row: { id: string }) => cards.find((card) => card.document.id === row.id)!);

/** Everything that this Home shows from Posts, resolved as the Home page resolves it. */
async function shown(home: { blocks: unknown[]; homeHero?: unknown }, posts: unknown[]) {
  const read = { ...publishedPageRead("home", sha), posts };
  const { posts: projected, homeSources } = await projectPublishedPageRead(
    read,
    "home",
    sha,
    now,
    retainedHomeSources(sha),
  );
  return {
    hero: resolveHomeHeroItems(home.homeHero, homeSources, projected, {}, [], [], now.getTime()),
    shelves: (home.blocks as (ContentShelfBlock & { visible: boolean })[])
      .filter((block) => block.visible)
      .map((block) => resolveHomeShelf(block, homeSources!.editorial!.catalog).cards),
  };
}

describe("Posts that the public Home reads", () => {
  it.each(Object.entries(homes))("give the same hero and shelves as the full list: %s", async (name, home) => {
    const page = { homeCompositionVersion: 2, ...home };
    const few = select(page, true);
    const all = select(page, false);
    expect(all).toHaveLength(200);
    expect(few.length).toBeLessThan(100);
    const result = await shown(home, few);
    expect(result).toEqual(await shown(home, all));
    expect(result.shelves.map((list) => list.length)).toEqual(
      { "two automatic shelves": [8, 24], "a hero rule": [6], "a hidden shelf": [], "picked Posts": [2] }[name] ?? [8],
    );
    expect(result.hero).toHaveLength(name === "a hero rule" ? 5 : 0);
  });

  it("grow with the largest automatic shelf and stop when no shelf needs them", () => {
    const count = (blocks: unknown[]) => select({ homeCompositionVersion: 2, blocks }, true).length;
    expect(count([])).toBe(0);
    expect(count([shelf("a", 3)])).toBe(9);
    expect(count([shelf("a", 3), shelf("b", 12)])).toBe(36);
    // The first arrangement of Home has no saved shelf size, so it keeps the largest one.
    expect(select({ blocks: [] }, true)).toHaveLength(72);
  });
});

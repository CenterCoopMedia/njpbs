// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  fitHomePostCards,
  homeCatalogJson,
  homePostPool,
  resolveHomeShelf,
} from "../../packages/content-core/src/home-source-catalog";
import { createHomeEditorialCatalog } from "../src/lib/home-editorial-catalog";
import { createHomeSourceSnapshot } from "../src/lib/home-sources";
import media from "../src/data/launch-media-manager.json";
import spotlightFeed from "./fixtures/home-sources/spotlight-feed.json";
import posts from "./fixtures/home-sources/station-posts.json";
import fixture from "./fixtures/home-v2-selections.json";

const station = (index: number) => ({
  ...posts[0],
  postId: `post-${index}`,
  slug: `story-${index}`,
  path: `/posts/story-${index}/`,
  sortInstant: index,
  title: `Story ${index}`,
});
const spotlight = (index: number) => ({
  ...posts[0],
  postId: `spot-${index}`,
  slug: `spot-story-${index}`,
  path: `/njspotlight/spot-story-${index}/`,
  spotlightNews: true,
  sortInstant: 1000 + index,
  title: `Spotlight ${index}`,
});
const shelf = (data: Record<string, unknown>) => ({
  ...structuredClone(fixture.home.blocks[7]),
  section: "home-posts",
  data: { source: "station_posts", moreHref: "/posts/", itemLimit: 3, ...data },
});

describe("Home station news", () => {
  it("reserves the station shelf in the bounded Post pool and fills the rest by date", () => {
    const card = (id: string) => ({ id, href: id.startsWith("spot") ? `/njspotlight/${id}/` : `/posts/${id}/` });
    const cards = ["spot-2", "spot-1", "post-3", "post-2", "post-1"].map(card);
    const ids = (pool: { id: string }[]) => pool.map((value) => value.id);
    expect(ids(homePostPool(cards, [], 3, 2))).toEqual(["spot-2", "post-3", "post-2"]);
    expect(ids(homePostPool(cards, ["spot-1"], 3, 2))).toEqual(["spot-1", "post-3", "post-2"]);
    expect(ids(homePostPool(cards, [], 5, 2))).toEqual(["spot-2", "spot-1", "post-3", "post-2", "post-1"]);
  });

  it("drops the oldest optional cards when long summaries fill the catalog, and still answers (#1500, #2067)", () => {
    const source = createHomeSourceSnapshot(media, spotlightFeed, fixture.editorial.receipt);
    const long = Array.from({ length: 250 }, (_, index) => ({ ...station(250 - index), summary: "é".repeat(4000) }));
    const { catalog } = createHomeEditorialCatalog(
      source,
      spotlightFeed,
      long as never,
      fixture.editorial.catalog.cutoffAt,
      ["post-1"],
    );
    const pool = catalog.sources["home-posts"];
    if (pool.status !== "ready") throw new Error("fixture");
    const ids = pool.cards.map((card) => card.id);
    expect(ids.length).toBeGreaterThan(24);
    expect(ids.length).toBeLessThan(200);
    expect(ids).toEqual([...Array.from({ length: ids.length - 1 }, (_, index) => `post-${250 - index}`), "post-1"]);
    expect(new TextEncoder().encode(homeCatalogJson(catalog)).byteLength).toBeLessThanOrEqual(400_000);
  });

  it("keeps saved picks and the station shelf before newer optional cards", () => {
    const card = (id: string) => ({
      id,
      href: id.startsWith("spot") ? `/njspotlight/${id}/` : `/posts/${id}/`,
      summary: "x".repeat(10_000),
    });
    const cards = [...Array.from({ length: 40 }, (_, index) => card(`spot-${index}`)), card("post-2"), card("post-1")];
    const ids = fitHomePostCards(cards, {}, ["spot-39"]).map((value) => value.id);
    expect(ids).toHaveLength(31);
    expect(ids).toEqual(expect.arrayContaining(["spot-0", "spot-39", "post-2", "post-1"]));
    expect(ids).not.toContain("spot-38");
  });

  it("keeps a new Spotlight post available to pick when station posts fill the pool", () => {
    const source = createHomeSourceSnapshot(media, spotlightFeed, fixture.editorial.receipt);
    const many = [spotlight(1), ...Array.from({ length: 250 }, (_, index) => station(250 - index))];
    const pool = createHomeEditorialCatalog(
      source,
      spotlightFeed,
      many as never,
      fixture.editorial.catalog.cutoffAt,
      [],
    ).catalog.sources["home-posts"];
    if (pool.status !== "ready") throw new Error("fixture");
    expect(pool.cards).toHaveLength(200);
    expect(pool.cards[0].id).toBe("spot-1");
  });

  it("reserves only eligible station posts, so hidden posts cannot empty the automatic shelf", () => {
    const source = createHomeSourceSnapshot(media, spotlightFeed, fixture.editorial.receipt);
    const hidden = Array.from({ length: 24 }, (_, index) => ({ ...station(900 + index), noindex: true }));
    const many = [...Array.from({ length: 205 }, (_, index) => spotlight(index)), ...hidden, station(1)];
    const { catalog } = createHomeEditorialCatalog(
      source,
      spotlightFeed,
      many as never,
      fixture.editorial.catalog.cutoffAt,
      [],
    );
    expect(resolveHomeShelf(shelf({}) as never, catalog).cards.map((card) => card.id)).toEqual(["post-1"]);
  });

  it("treats a Spotlight post with a custom destination as Spotlight, not station news", () => {
    const source = createHomeSourceSnapshot(media, spotlightFeed, fixture.editorial.receipt);
    const custom = Array.from({ length: 24 }, (_, index) => ({
      ...spotlight(500 + index),
      sortInstant: 500 + index,
      contentLinkMode: "custom",
      contentLinkUrl: `https://example.org/story-${index}/`,
    }));
    const many = [...Array.from({ length: 200 }, (_, index) => spotlight(index)), ...custom, station(1)];
    const { catalog } = createHomeEditorialCatalog(
      source,
      spotlightFeed,
      many as never,
      fixture.editorial.catalog.cutoffAt,
      [],
    );
    const pool = catalog.sources["home-posts"];
    if (pool.status !== "ready") throw new Error("fixture");
    expect(pool.cards.some((card) => card.href.startsWith("https://example.org/"))).toBe(false);
    expect(pool.cards.some((card) => card.id === "spot-1")).toBe(true);
    expect(pool.cards.some((card) => card.id === "post-1")).toBe(true);
    expect(resolveHomeShelf(shelf({}) as never, catalog).cards.map((card) => card.id)).toEqual(["post-1"]);
  });

  it("leaves Spotlight posts out of automatic station news but keeps a staff pick", () => {
    const source = createHomeSourceSnapshot(media, spotlightFeed, fixture.editorial.receipt);
    const many = [...Array.from({ length: 205 }, (_, index) => spotlight(index)), station(1), station(2)];
    const { catalog } = createHomeEditorialCatalog(
      source,
      spotlightFeed,
      many as never,
      fixture.editorial.catalog.cutoffAt,
      [],
    );
    const pool = catalog.sources["home-posts"];
    if (pool.status !== "ready") throw new Error("fixture");
    expect(pool.cards.some((card) => card.id === "spot-204")).toBe(true);
    expect(resolveHomeShelf(shelf({}) as never, catalog).cards.map((card) => card.id)).toEqual(["post-2", "post-1"]);
    expect(
      resolveHomeShelf(shelf({ selectedIds: ["spot-204", "post-1"] }) as never, catalog).cards.map((card) => card.id),
    ).toEqual(["spot-204", "post-1"]);
  });
});

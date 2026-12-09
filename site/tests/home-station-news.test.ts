// @vitest-environment node
import { describe, expect, it } from "vitest";
import { homePostPoolIds, resolveHomeShelf } from "../../packages/content-core/src/home-source-catalog";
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
    const sorted = [spotlight(2), spotlight(1), station(3), station(2), station(1)];
    expect([...homePostPoolIds(sorted, [], 3, 2)]).toEqual(["post-3", "post-2", "spot-2"]);
    expect([...homePostPoolIds(sorted, ["spot-1"], 3, 2)]).toEqual(["spot-1", "post-3", "post-2"]);
    expect([...homePostPoolIds(sorted, [], 5, 2)]).toEqual(["post-3", "post-2", "spot-2", "spot-1", "post-1"]);
  });

  it("keeps a new Spotlight post available to pick when station posts fill the pool", () => {
    const sorted = [spotlight(1), ...Array.from({ length: 250 }, (_, index) => station(250 - index))];
    const pool = homePostPoolIds(sorted, []);
    expect(pool.size).toBe(200);
    expect(pool.has("spot-1")).toBe(true);
    expect(pool.has("post-250")).toBe(true);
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

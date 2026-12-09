// @vitest-environment node
import { describe, expect, it } from "vitest";
import posts from "./fixtures/home-sources/station-posts.json";
import { adaptHomeStationPosts } from "../../packages/content-core/src/home-station-posts-source";

const cutoffAt = "2026-10-11T15:00:00Z";
const spotlight = {
  ...posts[1],
  postId: "spotlight-daily-story",
  spotlightNews: true,
  path: "/njspotlight/daily-story/",
};
const snapshot = { status: "ready" as const, checkedAt: "2026-10-11T14:56:00Z", posts: [posts[0], spotlight] };

describe("Home station news", () => {
  it("leaves NJ Spotlight News section posts out of the automatic list", () => {
    const result = adaptHomeStationPosts(snapshot, { cutoffAt });
    expect(result.cards.map((card) => card.id)).toEqual([posts[0].postId]);
  });

  it("keeps a Spotlight post that staff picked", () => {
    const result = adaptHomeStationPosts(snapshot, { cutoffAt, selectedIds: ["spotlight-daily-story"] });
    expect(result.cards.map((card) => [card.id, card.href, card.sourceLabel])).toEqual([
      ["spotlight-daily-story", "/njspotlight/daily-story/", "NJ Spotlight News"],
    ]);
    expect(result.missingIds).toEqual([]);
  });
});

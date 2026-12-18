import { describe, expect, it } from "vitest";
import { isRelatedPostLinks, relatedPostIds, relatedPostIdsError } from "../../packages/content-core/src/related-posts";
import { liveRelatedLinks } from "../src/lib/related-links";
import type { CmsPostBuildData } from "../src/lib/cms-posts-projection";

describe("related Post ids", () => {
  it.each([
    [undefined, null],
    [[], null],
    [["a", "b", "c", "d", "e"], null],
    [["a", "b", "c", "d", "e", "f"], "Related links hold up to 5 published Posts."],
    [["a", "a"], "Each related Post can appear once."],
    [["own"], "A Post cannot list itself as a related link."],
    [["a/b"], "Related links hold up to 5 published Posts."],
    [[" a"], "Related links hold up to 5 published Posts."],
    ["a", "Related links hold up to 5 published Posts."],
  ])("validates %j", (value, error) => {
    expect(relatedPostIdsError(value, "own")).toBe(error);
  });

  it("reads a malformed historical value as no links", () => {
    expect(relatedPostIds(["a", "a"])).toEqual([]);
    expect(relatedPostIds(["a", "b"])).toEqual(["a", "b"]);
  });
});

describe("resolved related links", () => {
  const link = { title: "Storm recovery", path: "/posts/storm-recovery/" };
  it.each([
    [
      [link, { title: "Spotlight", path: "/njspotlight/budget/" }, { title: "Edición", path: "/es/posts/tormenta/" }],
      true,
    ],
    [[{ ...link, path: "https://example.org/" }], false],
    [[{ ...link, path: "/programs/nj-spotlight-news/" }], false],
    [[{ ...link, title: " " }], false],
    [[{ ...link, title: "A".repeat(2000) }], true],
    [[{ ...link, extra: true }], false],
    [[link, link], false],
  ])("accepts only live Post titles and addresses (%#)", (value, valid) => {
    expect(isRelatedPostLinks(value)).toBe(valid);
  });
});

describe("live related links for built and preview Post sets", () => {
  const live = (postId: string, title: string, extra: Partial<CmsPostBuildData> = {}) =>
    ({ postId, title, path: `/posts/${postId}/`, ...extra }) as CmsPostBuildData;
  const posts = new Map(
    [
      live("a", "Storm recovery"),
      live("b", "Shore budget"),
      live("own", "This story"),
      live("out", "Elsewhere", { contentLinkMode: "custom", contentLinkUrl: "https://example.org/" }),
    ].map((post) => [post.postId, post]),
  );

  it("keeps saved order and drops ids with no live Post, the Post itself and outbound Posts", () => {
    expect(liveRelatedLinks({ postId: "own", relatedPostIds: ["b", "gone", "own", "out", "a"] }, posts)).toEqual([
      { title: "Shore budget", path: "/posts/b/" },
      { title: "Storm recovery", path: "/posts/a/" },
    ]);
    expect(liveRelatedLinks({ postId: "own" }, posts)).toEqual([]);
  });
});

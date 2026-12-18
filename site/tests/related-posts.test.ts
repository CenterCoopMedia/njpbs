import { describe, expect, it } from "vitest";
import { isRelatedPostLinks, relatedPostIds, relatedPostIdsError } from "../../packages/content-core/src/related-posts";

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
    [[{ ...link, extra: true }], false],
    [[link, link], false],
  ])("accepts only live Post titles and addresses (%#)", (value, valid) => {
    expect(isRelatedPostLinks(value)).toBe(valid);
  });
});

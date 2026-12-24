import { expect, it } from "vitest";
import { inheritedShareTitle } from "../packages/content-core/src/post-share-title.ts";

it("shares an NJ Spotlight story with its search title, and every other Post with its headline", () => {
  const seo = { title: " Primary spending is low " };
  expect(inheritedShareTitle({ title: "5", spotlightNews: true, seo }).title).toBe("Primary spending is low");
  expect(inheritedShareTitle({ title: "5", spotlightNews: true, seo: { title: " " } }).title).toBe("5");
  expect(inheritedShareTitle({ title: "5", spotlightNews: true }).title).toBe("5");
  expect(inheritedShareTitle({ title: "Headline", seo }).title).toBe("Headline");
});

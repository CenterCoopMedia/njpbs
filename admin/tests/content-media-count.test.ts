import { describe, expect, it } from "vitest";
import type { AdminBlock } from "../src/lib/block-factory";
import { contentMediaCount } from "../src/lib/content-media-count";

const block = (type: string, data: Record<string, unknown>) =>
  ({ id: type, type, order: 0, visible: true, data }) as AdminBlock;

describe("contentMediaCount", () => {
  it("counts each different file once, as the save does", () => {
    expect(
      contentMediaCount(
        [
          block("image", { assetId: "a" }),
          block("image_gallery", { images: [{ assetId: "a" }, { assetId: "b" }, { assetId: "" }] }),
          block("card_grid", { cards: [{ imageAssetId: "c" }] }),
          block("bio_card", { image: { assetId: "d" } }),
          block("document_list", { documents: [{ assetId: "e" }] }),
          block("video", { assetId: "not-counted" }),
        ],
        { heroImage: "f", heroBackgroundImage: "g", social: { imageAssetId: "a" } },
      ),
    ).toBe(7);
  });

  it("ignores the older lead image when the post has lead media", () => {
    expect(contentMediaCount([], { heroImage: "old", leadMedia: null })).toBe(0);
  });
});

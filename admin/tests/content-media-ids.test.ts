import { describe, expect, it } from "vitest";
import type { AdminBlock } from "../src/lib/block-factory";
import { contentMediaIds } from "../src/lib/content-media-ids";

const block = (type: string, data: Record<string, unknown>) =>
  ({ id: type, type, order: 0, visible: true, data }) as AdminBlock;

describe("contentMediaIds", () => {
  it("lists each different file once, as the save does", () => {
    expect(
      contentMediaIds(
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
    ).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
  });

  it("ignores the older lead image when the post has lead media", () => {
    expect(contentMediaIds([], { heroImage: "old", leadMedia: null })).toEqual([]);
  });
});

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { AdminBlock } from "../src/lib/block-factory";
import { contentMediaIds } from "../src/lib/content-media-ids";

const { collectWorkingMediaUsage } = createRequire(import.meta.url)("../../functions/lib/media-usage.js") as {
  collectWorkingMediaUsage: (source: { collection: string; document: object }) => { assetIds: string[] };
};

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

  it("counts a scroll story as the save does, without the videos of its steps", () => {
    const blocks = [
      block("scroll_story", {
        steps: [
          { text: "One", assetId: "photo", alt: "A pier", caption: "" },
          { text: "Two", assetId: "", alt: "", caption: "", video: { assetId: "clip", caption: "" } },
        ],
      }),
    ];
    const saved = collectWorkingMediaUsage({ collection: "cmsPosts", document: { type: "post", blocks } });
    expect(contentMediaIds(blocks)).toEqual(["photo"]);
    expect(saved.assetIds).toEqual(["photo"]);
  });

  it("ignores the older lead image when the post has lead media", () => {
    expect(contentMediaIds([], { heroImage: "old", leadMedia: null })).toEqual([]);
  });
});

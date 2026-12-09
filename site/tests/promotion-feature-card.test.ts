import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { renderCustomShelf } from "../../packages/content-core/src/content-render";
import { cmsResponsiveImageRequests } from "../src/lib/cms-responsive-image";
import { parseBlocks, type PromotionPlaylistBlock } from "../../packages/content-core/src/content-model";

const require = createRequire(import.meta.url);
const { parseBlocks: parseBlocksCjs } = require("../../functions/lib/content-blocks.js");

const feature: PromotionPlaylistBlock = {
  id: "premiere",
  type: "promotion_playlist",
  order: 0,
  visible: true,
  data: {
    title: "Premieres Sunday",
    placement: "before_featured",
    presentation: "feature",
    cards: [
      {
        itemId: "ayalon",
        title: "Code Name: Ayalon",
        summary: "The story of 45 teens who changed the course of history.",
        imageAssetId: "ayalon-art",
        alt: "Key art",
        href: "/programs/ayalon/",
      },
    ],
  },
};

describe("feature promotion card", () => {
  it("is a saved layout in both the browser and Functions block contracts", () => {
    expect(parseBlocks([feature]).ok).toBe(true);
    expect(parseBlocksCjs([feature]).ok).toBe(true);
  });

  it("renders one large linked card with content-width art and no rail controls", () => {
    const resolveAsset = vi.fn(() => ({ url: "/brand/story.jpg", width: 1280, height: 720 }));
    const html = renderCustomShelf(feature, { resolveAsset });
    expect(resolveAsset).toHaveBeenCalledWith("ayalon-art", "content");
    expect(html).toContain("custom-shelf--feature");
    expect(html).not.toContain("data-shelf-direction");
    expect(html).toContain('href="/programs/ayalon/"');
    expect(html.match(/Code Name: Ayalon/g)).toHaveLength(1);
  });

  it("has the page build prepare the content-size art it renders", () => {
    expect(cmsResponsiveImageRequests([feature])).toEqual([{ assetId: "ayalon-art", placement: "content" }]);
    const rail = { ...feature, data: { ...feature.data, presentation: "rail" as const } };
    expect(cmsResponsiveImageRequests([rail])).toEqual([{ assetId: "ayalon-art", placement: "grid" }]);
  });
});

// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CONTENT_SHELF_PRESENTATIONS, type ContentShelfBlock } from "../../packages/content-core/src/content-model";
import { renderHomeCuratedShelf } from "../../packages/content-core/src/home-curated-render";
import fixture from "./fixtures/home-v2-selections.json";

const block = (index: number, data: Record<string, unknown>) =>
  ({
    ...structuredClone(fixture.home.blocks[index]),
    data: { ...fixture.home.blocks[index].data, ...data },
  }) as ContentShelfBlock;

describe("Home NJ Spotlight News panel", () => {
  it("is a shelf layout on the TypeScript and Functions contracts", () => {
    expect(CONTENT_SHELF_PRESENTATIONS).toContain("panel");
  });

  it("draws the brand side, the section button and one row per headline", () => {
    const html = renderHomeCuratedShelf(
      block(6, { presentation: "panel", itemLimit: 4 }),
      fixture.editorial.catalog as never,
    );
    expect(html).toContain('class="home-curated__panel-frame"');
    expect(html).toContain("More NJ Spotlight News");
    expect(html).toMatch(/class="btn btn--primary" href="https:\/\/www\.njspotlightnews\.org\/"/);
    const rows = html.match(/<li data-home-card-id=/g) ?? [];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(4);
    expect(html).toMatch(/<img [^>]*width="640" height="360"/);
  });

  it("draws other Home shelves as a rail when panel is saved on them", () => {
    const html = renderHomeCuratedShelf(block(7, { presentation: "panel" }), fixture.editorial.catalog as never);
    expect(html).toContain("home-shelf--rail");
    expect(html).not.toContain("home-curated__panel-frame");
  });
});

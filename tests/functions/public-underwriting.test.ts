import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import * as core from "../../packages/content-core/src/public-underwriting";
import { contentLayoutError } from "../../packages/content-core/src/content-layout";
import * as cms from "../../packages/content-core/src/cms-settings";

const mirror = createRequire(import.meta.url)("../../functions/lib/public-underwriting.js");
const cmsMirror = createRequire(import.meta.url)("../../functions/lib/cms-settings-contract.js") as typeof cms;
const image = (assetId: string) => ({ assetId, alt: "Advertiser logo" });
const booking = (patch: Partial<core.UnderwritingItem> = {}): core.UnderwritingItem => ({
  id: "njea", advertiser: "NJEA", href: "https://www.njea.org/", spots: ["banner", "rail"], sites: ["njpbs"],
  startsAt: "2026-12-01T05:00:00.000Z", endsAt: "2027-03-01T05:00:00.000Z", paused: false, excludedTags: ["NJEA"],
  creatives: { billboard: image("bill"), rectangle: image("rect") },
  ...patch,
});

describe.each([["content-core", core.validateUnderwritingItems], ["functions mirror", mirror.validateUnderwritingItems]])(
  "%s validation", (_name, validate: (value: unknown) => string | null) => {
    it("accepts a complete booking and an adjacent booking in the same spot", () => {
      expect(validate([booking(), booking({ id: "next", advertiser: "Next", startsAt: "2027-03-01T05:00:00.000Z", endsAt: "2027-04-01T04:00:00.000Z" })])).toBeNull();
    });
    it("refuses two live bookings in one spot on one site", () => {
      expect(validate([booking(), booking({ id: "rival", advertiser: "Rival", spots: ["rail"], creatives: { rectangle: image("r2") } })]))
        .toBe("NJEA and Rival overlap in the rail spot on NJ PBS.");
      expect(
        validate([
          booking({ spots: ["in-article"], creatives: { rectangle: image("r1") } }),
          booking({ id: "rival", advertiser: "Rival", spots: ["in-article"], creatives: { rectangle: image("r2") } }),
        ]),
      ).toBe("NJEA and Rival overlap in the in-article spot on NJ PBS.");
    });
    it("allows the same window on another site, or when one booking is paused", () => {
      expect(validate([booking(), booking({ id: "spot", sites: ["spotlight"] })])).toBeNull();
      expect(validate([booking(), booking({ id: "held", paused: true })])).toBeNull();
    });
    it("takes one image per spot, with an optional phone banner", () => {
      expect(validate([booking({ creatives: { billboard: image("bill"), mobile: image("phone"), rectangle: image("rect") } })])).toBeNull();
    });
    it("refuses more different images than one settings document may use", () => {
      const day = (index: number) => new Date(Date.parse("2027-01-01T05:00:00.000Z") + index * 86_400_000).toISOString();
      const many = Array.from({ length: 34 }, (_, index) => booking({ id: `b${index}`, advertiser: `A${index}`, startsAt: day(index), endsAt: day(index + 1),
        creatives: { billboard: image(`w${index}`), mobile: image(`p${index}`), rectangle: image(`r${index}`) } }));
      expect(validate(many)).toBe("Use at most 100 different underwriting images.");
      expect(validate(many.slice(0, 33))).toBeNull();
    });
    it("names the missing creative size for a spot", () => {
      expect(validate([booking({ creatives: { rectangle: image("rect") } })])).toBe("NJEA: add the 970x250 image for the banner.");
      expect(validate([booking({ spots: ["in-article"], creatives: { billboard: image("bill") } })])).toBe(
        "NJEA: add the 300x250 image for the in-article spot.",
      );
    });
    it("accepts an in-article booking with a 300x250 creative on either or both sites", () => {
      expect(
        validate([booking({ spots: ["in-article"], sites: ["njpbs", "spotlight"], creatives: { rectangle: image("rect") } })]),
      ).toBeNull();
    });
    it("takes a per-booking label, credit, in-article size and paragraph", () => {
      const custom = {
        spots: ["in-article"] as core.UnderwritingSpot[],
        label: "Supported by",
        credit: "NJEA, representing New Jersey educators.",
        inArticleSize: "billboard" as const,
        inArticleAfterParagraph: 5,
      };
      expect(validate([booking({ ...custom, creatives: { billboard: image("bill") } })])).toBeNull();
      expect(validate([booking({ ...custom, creatives: { rectangle: image("rect") } })])).toBe(
        "NJEA: add the 970x250 image for the in-article spot.",
      );
    });
    it.each([
      [{ label: "" }, "NJEA: use a label of at most 40 bytes, or leave it empty."],
      [{ label: "x".repeat(41) }, "NJEA: use a label of at most 40 bytes, or leave it empty."],
      [{ credit: "Line one\nline two" }, "NJEA: use a credit line of at most 160 bytes, or leave it empty."],
      [{ credit: " padded" }, "NJEA: use a credit line of at most 160 bytes, or leave it empty."],
      [{ credit: "é".repeat(81) }, "NJEA: use a credit line of at most 160 bytes, or leave it empty."],
      [{ inArticleSize: "skyscraper" }, "NJEA: choose an in-article image size."],
      [{ inArticleAfterParagraph: 0 }, "NJEA: place the in-article spot after paragraph 1 to 20."],
      [{ inArticleAfterParagraph: 21 }, "NJEA: place the in-article spot after paragraph 1 to 20."],
      [{ inArticleAfterParagraph: 2.5 }, "NJEA: place the in-article spot after paragraph 1 to 20."],
      [{ href: "http://www.njea.org/" }, "NJEA: the link must be an https web address."],
      [{ endsAt: "2026-12-01T05:00:00.000Z" }, "NJEA: the end must come after the start."],
      [{ excludedTags: ["NJEA", "njea "] }, "NJEA: use at most 20 different story tags."],
      [{ spots: [] }, "NJEA: choose at least one spot."],
      [{ id: "Bad Id" }, "Each booking needs a unique valid id."],
    ])("refuses %o", (patch, message) => {
      expect(validate([booking(patch as Partial<core.UnderwritingItem>)])).toBe(message);
    });
  });

describe("underwritingSchedule", () => {
  const now = Date.parse("2027-01-15T12:00:00.000Z");
  const ids = (items: core.UnderwritingItem[], context: Partial<core.UnderwritingContext> = {}) =>
    core.underwritingSchedule(items, { spot: "banner", site: "njpbs", tags: [], now, ...context }).map(item => item.id);
  it("lists the live booking and later ones, oldest first, and drops ended ones", () => {
    const later = booking({ id: "later", startsAt: "2027-03-01T05:00:00.000Z", endsAt: "2027-06-01T04:00:00.000Z" });
    const ended = booking({ id: "ended", startsAt: "2026-06-01T04:00:00.000Z", endsAt: "2026-12-01T05:00:00.000Z" });
    expect(ids([later, ended, booking()])).toEqual(["njea", "later"]);
    expect(ids([booking()], { now: Date.parse("2027-03-01T05:00:00.000Z") })).toEqual([]);
  });
  it("keeps a booking off stories tagged with an excluded tag, ignoring case and spaces", () => {
    expect(ids([booking()], { tags: [" njea "] })).toEqual([]);
    expect(ids([booking()], { tags: ["Schools"] })).toEqual(["njea"]);
  });
  it("skips other sites, other spots and paused bookings", () => {
    expect(ids([booking()], { site: "spotlight" })).toEqual([]);
    expect(ids([booking({ spots: ["rail"] })])).toEqual([]);
    expect(ids([booking({ paused: true })])).toEqual([]);
  });
});

describe("splitBlocksAfterParagraph", () => {
  const para = (text: string) => ({ type: "paragraph" as const, content: [{ type: "text" as const, text }] });
  const heading = (text: string) => ({
    type: "heading" as const,
    attrs: { level: 2 as const },
    content: [{ type: "text" as const, text }],
  });
  const prose = (id: string, order: number, nodes: ReturnType<typeof para | typeof heading>[], extra: Record<string, unknown> = {}) => ({
    id,
    type: "prose" as const,
    order,
    visible: true,
    data: { content: { type: "doc" as const, content: nodes } },
    ...extra,
  });

  it("skips stories with fewer than three visible paragraphs", () => {
    const blocks = [prose("p1", 0, [para("One"), heading("Section"), para("Two")])];
    const result = core.splitBlocksAfterParagraph(blocks as never, 3);
    expect(result.insertAt).toBeNull();
    expect(result.blocks).toHaveLength(1);
  });

  it("splits a multi-paragraph prose block right after the third paragraph", () => {
    const blocks = [prose("body", 0, [para("One"), para("Two"), heading("Mid"), para("Three"), para("Four")])];
    const result = core.splitBlocksAfterParagraph(blocks as never, 3);
    expect(result.insertAt).toBe(1);
    expect(result.blocks).toHaveLength(2);
    expect((result.blocks[0] as { data: { content: { content: unknown[] } } }).data.content.content).toHaveLength(4);
    expect((result.blocks[1] as { data: { content: { content: unknown[] } } }).data.content.content).toHaveLength(1);
    expect(result.blocks[0].id).toBe("body");
    expect(result.blocks[1].id).toBe("body-uw-after");
  });

  it("does not count leading empty paragraphs toward the third visible paragraph", () => {
    const blocks = [prose("body", 0, [para(""), para(" "), para("One"), para("Two"), para("Three"), para("Four")])];
    const result = core.splitBlocksAfterParagraph(blocks as never, 3);
    expect(result.insertAt).toBe(1);
    expect((result.blocks[0] as { data: { content: { content: unknown[] } } }).data.content.content).toHaveLength(5);
    expect((result.blocks[1] as { data: { content: { content: unknown[] } } }).data.content.content).toHaveLength(1);
  });

  it("inserts after the third paragraph when an article has exactly three paragraphs across multiple blocks", () => {
    const blocks = [
      prose("a", 0, [para("One"), para("Two")]),
      { id: "div", type: "divider" as const, order: 1, visible: true, data: {} },
      prose("hidden", 2, [para("Ignored hidden")], { visible: false }),
      prose("b", 3, [para("Three")]),
    ];
    const result = core.splitBlocksAfterParagraph(blocks as never, 3);
    expect(result.insertAt).toBe(4);
    expect(result.blocks).toHaveLength(4);
  });

  it("splits single-column rows right after the third paragraph and preserves valid row layout", () => {
    const blocks = [
      { id: "row-1", type: "row" as const, order: 0, visible: true, data: { columns: [12] } },
      prose("body", 1, [para("One"), para("Two"), para("Three"), para("Four"), para("Five")], {
        layout: { rowId: "row-1", column: 0 },
      }),
      prose("tail", 2, [para("Six")], { layout: { rowId: "row-1", column: 0 } }),
    ];
    const result = core.splitBlocksAfterParagraph(blocks as never, 3);
    expect(result.insertAt).toBe(2);
    expect(result.blocks.map((block) => block.id)).toEqual(["row-1", "body", "row-1-uw-after", "body-uw-after", "tail"]);
    expect((result.blocks[1] as { data: { content: { content: unknown[] } } }).data.content.content).toHaveLength(3);
    expect((result.blocks[3] as { data: { content: { content: unknown[] } } }).data.content.content).toHaveLength(2);
    expect(result.blocks[3].layout).toEqual({ rowId: "row-1-uw-after", column: 0 });
    expect(result.blocks[4].layout).toEqual({ rowId: "row-1-uw-after", column: 0 });
    expect(contentLayoutError(result.blocks.slice(0, result.insertAt!))).toBeNull();
    expect(
      contentLayoutError(result.blocks.slice(result.insertAt!).map((block, order) => ({ ...block, order }))),
    ).toBeNull();
  });

  it("keeps multi-column rows intact by placing the split after the row", () => {
    const blocks = [
      { id: "row-1", type: "row" as const, order: 0, visible: true, data: { columns: [6, 6] } },
      prose("left", 1, [para("One"), para("Two"), para("Three"), para("Four")], { layout: { rowId: "row-1", column: 0 } }),
      prose("right", 2, [para("Side")], { layout: { rowId: "row-1", column: 1 } }),
      prose("after", 3, [para("Bottom")]),
    ];
    const result = core.splitBlocksAfterParagraph(blocks as never, 3);
    expect(result.insertAt).toBe(3);
    expect(result.blocks).toHaveLength(4);
  });

  it("splits at several paragraphs in one block with unique ids, and skips paragraphs the story lacks", () => {
    const blocks = [prose("body", 0, [para("One"), para("Two"), para("Three"), para("Four"), para("Five"), para("Six")])];
    const result = core.splitBlocksAtParagraphs(blocks as never, [5, 2, 9, 5]);
    expect(result.inserts).toEqual([
      { at: 1, paragraph: 2 },
      { at: 2, paragraph: 5 },
    ]);
    const text = (block: unknown) =>
      (block as { data: { content: { content: { content: { text: string }[] }[] } } }).data.content.content.map(
        (node) => node.content[0].text,
      );
    expect(result.blocks.map(text)).toEqual([["One", "Two"], ["Three", "Four", "Five"], ["Six"]]);
    expect(new Set(result.blocks.map((block) => block.id)).size).toBe(3);
    expect(result.blocks.map((block) => block.order)).toEqual([0, 1, 2]);
  });
});

describe("underwriting settings schema", () => {
  const values = { label: "Underwriting", items: [booking()] };
  it.each([["content-core", cms], ["functions mirror", cmsMirror]])("%s accepts the optional label link and contact", (_name, catalog) => {
    const schema = catalog.currentCmsSettingsSchemaFor(cms.PUBLIC_UNDERWRITING_SETTINGS_ID)!;
    expect(catalog.validateCmsSettingsValues(schema, values)).toBeNull();
    expect(catalog.validateCmsSettingsValues(schema, { ...values, labelHref: "/sponsorship/", contact: "Revenue and development" })).toBeNull();
    expect(catalog.validateCmsSettingsValues(schema, { ...values, labelHref: "//elsewhere.example/" })).not.toBeNull();
  });
});

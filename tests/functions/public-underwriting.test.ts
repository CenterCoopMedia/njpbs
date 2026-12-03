import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import * as core from "../../packages/content-core/src/public-underwriting";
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
    });
    it.each([
      [{ href: "http://www.njea.org/" }, "NJEA: the link must be an https web address."],
      [{ endsAt: "2026-12-01T05:00:00.000Z" }, "NJEA: the end must come after the start."],
      [{ excludedTags: ["NJEA", "njea "] }, "NJEA: use at most 20 different story tags."],
      [{ spots: [] }, "NJEA: choose the banner, the rail, or both."],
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

describe("underwriting settings schema", () => {
  const values = { label: "Underwriting", items: [booking()] };
  it.each([["content-core", cms], ["functions mirror", cmsMirror]])("%s accepts the optional label link and contact", (_name, catalog) => {
    const schema = catalog.currentCmsSettingsSchemaFor(cms.PUBLIC_UNDERWRITING_SETTINGS_ID)!;
    expect(catalog.validateCmsSettingsValues(schema, values)).toBeNull();
    expect(catalog.validateCmsSettingsValues(schema, { ...values, labelHref: "/sponsorship/", contact: "Revenue and development" })).toBeNull();
    expect(catalog.validateCmsSettingsValues(schema, { ...values, labelHref: "//elsewhere.example/" })).not.toBeNull();
  });
});

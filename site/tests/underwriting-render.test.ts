import { describe, expect, it, vi } from "vitest";
import { underwritingPlacement } from "../src/lib/underwriting-render";
import type { UnderwritingBuildData } from "../src/lib/underwriting-settings";

const asset = (width: number, height: number) => ({ url: `/media/${width}x${height}.png`, mimeType: "image/png", width, height });
const data = (assets: UnderwritingBuildData["assets"]): UnderwritingBuildData => ({
  settingId: "public-underwriting", sourceVersion: 1, publishedAt: "2026-12-01T05:00:00.000Z", label: "Underwriting", labelHref: "/sponsorship/",
  items: [{ id: "njea", advertiser: "NJEA", href: "https://www.njea.org/", spots: ["banner"], sites: ["njpbs"], paused: false,
    startsAt: "2026-12-01T05:00:00.000Z", endsAt: "2027-03-01T05:00:00.000Z", excludedTags: [],
    creatives: { billboard: { assetId: "wide", alt: "NJEA" }, mobile: { assetId: "phone", alt: "NJEA" } } }],
  assets,
});
const context = { site: "njpbs" as const, now: Date.parse("2027-01-15T12:00:00.000Z") };

describe("underwritingPlacement", () => {
  it("accepts a 2x wide creative and adds the phone image when its shape fits", () => {
    const placement = underwritingPlacement(data({ wide: asset(1940, 500), phone: asset(320, 100) }), "banner", context);
    expect(placement?.labelHref).toBe("/sponsorship/");
    expect(Object.keys(placement?.images ?? {})).toEqual(["billboard", "mobile"]);
    expect(placement?.images.billboard).toMatchObject({ width: 970, height: 250, url: "/media/1940x500.png" });
  });
  it("drops a misshapen phone image but keeps the banner", () => {
    expect(Object.keys(underwritingPlacement(data({ wide: asset(970, 250), phone: asset(300, 250) }), "banner", context)?.images ?? {}))
      .toEqual(["billboard"]);
  });
  it("shows nothing when the required image is missing or misshapen", () => {
    expect(underwritingPlacement(data({ phone: asset(320, 100) }), "banner", context)).toBeNull();
    expect(underwritingPlacement(data({ wide: asset(728, 90) }), "banner", context)).toBeNull();
  });
});

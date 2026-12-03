import { describe, expect, it, vi } from "vitest";
import { underwritingPlacements } from "../src/lib/underwriting-render";
import { withoutUnderwriting } from "../src/lib/underwriting-page";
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

describe("underwritingPlacements", () => {
  it("carries a later booking hidden, so a cached page can start it on time", () => {
    const [placement] = underwritingPlacements(data({ wide: asset(970, 250) }), "banner", { site: "njpbs", now: Date.parse("2026-11-20T12:00:00.000Z") });
    expect(placement).toMatchObject({ id: "njea", live: false, startsAt: "2026-12-01T05:00:00.000Z" });
  });
  it("accepts a 2x wide creative and adds the phone image when its shape fits", () => {
    const [placement] = underwritingPlacements(data({ wide: asset(1940, 500), phone: asset(320, 100) }), "banner", context);
    expect(placement?.live).toBe(true);
    expect(placement?.labelHref).toBe("/sponsorship/");
    expect(Object.keys(placement?.images ?? {})).toEqual(["billboard", "mobile"]);
    expect(placement?.images.billboard).toMatchObject({ width: 970, height: 250, url: "/media/1940x500.png" });
  });
  it("drops a misshapen phone image but keeps the banner", () => {
    expect(Object.keys(underwritingPlacements(data({ wide: asset(970, 250), phone: asset(300, 250) }), "banner", context)[0]?.images ?? {}))
      .toEqual(["billboard"]);
  });
  it("shows nothing when the required image is missing or misshapen", () => {
    expect(underwritingPlacements(data({ phone: asset(320, 100) }), "banner", context)).toEqual([]);
    expect(underwritingPlacements(data({ wide: asset(728, 90) }), "banner", context)).toEqual([]);
  });
});

describe("withoutUnderwriting", () => {
  it("removes every underwriting slot and keeps the rest of the page", () => {
    const slot = (id: string) => `<aside class="underwriting underwriting--banner" aria-label="Underwriting" data-underwriting hidden data-starts-at="x"><a href="https://${id}.example/"><img alt="${id}"></a></aside>`;
    const page = `<main><p>Story</p>${slot("one")}<aside class="note">Keep</aside>${slot("two")}</main>`;
    expect(withoutUnderwriting(page)).toBe('<main><p>Story</p><aside class="note">Keep</aside></main>');
  });
});

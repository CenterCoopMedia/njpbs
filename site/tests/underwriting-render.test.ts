import { describe, expect, it } from "vitest";
import { underwritingPlacements, underwritingSlot } from "../src/lib/underwriting-render";
import { hasCustomHtmlFrame, underwritingMarkers, withoutUnderwriting } from "../src/lib/underwriting-page";
import { renderHtmlBlock } from "../../packages/content-core/src/content-render";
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

describe("underwritingSlot", () => {
  const placements = underwritingPlacements(data({ wide: asset(970, 250), phone: asset(320, 100) }), "banner", context);
  const classes = (variant: string) => underwritingSlot({ placements, variant }).placements.map(({ links }) => links.map(link => link.className));
  it("links the wide and phone images on a banner, and only the spot image elsewhere", () => {
    expect(classes("banner")).toEqual([["underwriting__link--wide", "underwriting__link--phone"]]);
    expect(classes("rail")).toEqual([]);
  });
});

describe("hasCustomHtmlFrame", () => {
  it("finds any Custom HTML block, which may build a player at run time", () => {
    expect(hasCustomHtmlFrame(`<p>Story</p>${renderHtmlBlock({ html: "<script>document.body.append(document.createElement('iframe'))</script>" })}`)).toBe(true);
    expect(hasCustomHtmlFrame("<p>Story</p>")).toBe(false);
  });
});

describe("withoutUnderwriting", () => {
  const nonce = "0b4f6c1e-9d7a-4c8e-8f21-5a3b2c1d0e9f";
  const { start, end } = underwritingMarkers(nonce);
  // Astro leaves < and > unescaped in attribute values, so staff text can look like markup.
  const slot = (id: string) => `${start}<aside class="underwriting" aria-label="Support > sponsors </aside> <!--/underwriting:guess-->"><img alt="${id}"></aside>${end}`;
  it("removes every slot between this render's markers, whatever staff text holds", () => {
    const page = `<main><p>Story</p>${slot("one")}<aside class="note">Keep</aside>${slot("two")}</main>`;
    expect(withoutUnderwriting(page, nonce)).toBe('<main><p>Story</p><aside class="note">Keep</aside></main>');
  });
  it("drops the rest of an unclosed slot instead of leaking it", () => {
    expect(withoutUnderwriting(`<p>Story</p>${start}<aside>ad`, nonce)).toBe("<p>Story</p>");
  });
});

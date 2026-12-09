import { describe, expect, it } from "vitest";
import {
  isLeadImagePlacement,
  leadImagePlacementStyle,
  placedLeadImageStyle,
  type LeadImagePlacement,
} from "../../packages/content-core/src/lead-image-placement";
import { isPostLeadMedia } from "../../packages/content-core/src/post-lead-media";
import { postCardImage } from "../../packages/content-core/src/post-card-image";
import { renderHomeEditorialHero } from "../../packages/content-core/src/home-editorial-render";
import { homeShelfCardMedia } from "../../packages/content-core/src/home-curated-render";
import { readHomeHeroCatalog, type HomeHeroCard } from "../../packages/content-core/src/home-hero";
import { homeSourceImage } from "../../packages/content-core/src/home-source-curation";

const focal: LeadImagePlacement = { mode: "focal", x: 0.3, y: 0.15 };
const fit: LeadImagePlacement = { mode: "fit", background: "paper" };
const url = "https://media.example.org/chart.png";
const lead = (placement?: LeadImagePlacement) => ({
  kind: "image",
  data: { assetId: "chart", alt: "Pension chart", ...(placement ? { placement } : {}) },
});
const card = (placement?: LeadImagePlacement, id = "lead"): HomeHeroCard => ({
  id,
  title: "Pension portfolio",
  summary: "",
  href: `/posts/${id}/`,
  image: { url, width: 800, height: 2000, alt: "Pension chart", ...(placement ? { placement } : {}) },
});
const imageTag = (html: string, marker: string) => html.match(new RegExp(`<img[^>]*${marker}[^>]*>`))?.[0] ?? "";

describe("lead image placement contract", () => {
  it("accepts focal and fit placements and refuses anything else", () => {
    expect(isLeadImagePlacement(focal)).toBe(true);
    expect(isLeadImagePlacement(fit)).toBe(true);
    for (const value of [
      { mode: "focal", x: 1.2, y: 0 },
      { mode: "focal", x: 0.5 },
      { mode: "fit", background: "red" },
      { mode: "fit", background: "paper", x: 0 },
      { mode: "cover" },
      null,
      "fit",
    ])
      expect(isLeadImagePlacement(value)).toBe(false);
    expect(isPostLeadMedia(lead(focal))).toBe(true);
    expect(isPostLeadMedia(lead(fit))).toBe(true);
    expect(
      isPostLeadMedia({ ...lead(), data: { ...lead().data, placement: { mode: "fit", background: "#ff0000" } } }),
    ).toBe(false);
  });

  it("keeps the centered crop without a placement and draws focal and fit styles", () => {
    expect(leadImagePlacementStyle(undefined)).toBe("object-position: center;");
    expect(leadImagePlacementStyle(focal)).toBe("object-position: 30% 15%;");
    expect(leadImagePlacementStyle(fit)).toBe(
      "object-fit: contain; object-position: center; background-color: var(--color-paper);",
    );
    expect(placedLeadImageStyle(undefined)).toBeUndefined();
  });

  it("carries the placement into card images and Home sources", () => {
    const post = { leadMedia: lead(focal), assets: { chart: { url, width: 800, height: 2000 } } };
    expect(postCardImage(post)?.placement).toEqual(focal);
    expect(postCardImage({ ...post, leadMedia: lead() })).not.toHaveProperty("placement");
    // Public projections resolve an image lead into heroImage as well as assets.
    const projected = { ...post, heroImage: { url, width: 800, height: 2000 }, heroImageAlt: "Pension chart" };
    expect(postCardImage(projected)?.placement).toEqual(focal);
    expect(postCardImage({ ...projected, leadMedia: null })).not.toHaveProperty("placement");
    expect(homeSourceImage({ url: "/brand/home/chart.png", alt: "", placement: fit })?.placement).toEqual(fit);
    expect(
      homeSourceImage({ url: "/brand/home/chart.png", alt: "", placement: { mode: "fit", background: "red" } }),
    ).not.toHaveProperty("placement");
    const [catalog] = readHomeHeroCatalog([
      {
        id: "p",
        source: "cms_posts",
        title: "T",
        summary: "",
        href: "/posts/p/",
        categories: [],
        tags: [],
        image: { url, alt: "", placement: focal },
      },
    ]);
    expect(catalog.image?.placement).toEqual(focal);
  });
});

describe("Home editorial top story", () => {
  it("renders today's centered crop for a lead without a placement", () => {
    const html = renderHomeEditorialHero([card(), card(undefined, "support")]);
    expect(imageTag(html, "data-home-hero-image")).toContain('style="object-position: center;"');
    expect(html).not.toContain("home-editorial__lead-link--fit");
    expect(imageTag(html, "data-home-story-image")).not.toContain("style=");
  });

  it("applies a focal point to the top story and supporting stories", () => {
    const html = renderHomeEditorialHero([card(focal), card(focal, "support")]);
    expect(imageTag(html, "data-home-hero-image")).toContain('style="object-position: 30% 15%;"');
    expect(imageTag(html, "data-home-story-image")).toContain('style="object-position: 30% 15%;"');
  });

  it("fits the whole image on its palette background above the copy", () => {
    const html = renderHomeEditorialHero([card(fit), card(fit, "support")]);
    expect(html).toContain('class="home-editorial__lead-link home-editorial__lead-link--fit"');
    expect(imageTag(html, "data-home-hero-image")).toContain("object-fit: contain;");
    expect(imageTag(html, "data-home-story-image")).toContain("background-color: var(--color-paper);");
    expect(html).toContain("home-editorial__headline--image home-editorial__headline--fit");
  });
});

describe("Home story card", () => {
  it("keeps its CSS crop without a placement and applies focal or fit", () => {
    const image = { url, alt: "" };
    expect(homeShelfCardMedia(image, "50vw")).not.toContain("style=");
    expect(homeShelfCardMedia({ ...image, placement: focal }, "50vw")).toContain('style="object-position: 30% 15%;"');
    expect(homeShelfCardMedia({ ...image, placement: fit }, "50vw")).toContain("object-fit: contain;");
  });
});

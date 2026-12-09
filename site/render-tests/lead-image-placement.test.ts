import { beforeAll, describe, expect, it } from "vitest";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import HomeHero from "../src/components/HomeHero.astro";
import AuthorPage from "../src/components/AuthorPage.astro";
import type { LeadImagePlacement } from "../../packages/content-core/src/lead-image-placement";
import type { CmsRenderContext } from "../src/lib/cms-render-context";
import { projectPublishedPostRead } from "../src/lib/published-post-shadow";
import { homeHeroCatalog } from "../src/lib/home-hero-items";
import { postLeadFixture } from "../tests/fixtures/post-lead-media";

let container: Awaited<ReturnType<typeof AstroContainer.create>>;
beforeAll(async () => {
  container = await AstroContainer.create();
});

const focal: LeadImagePlacement = { mode: "focal", x: 0.25, y: 0 };
const fit: LeadImagePlacement = { mode: "fit", background: "navy" };
const chart = "https://media.example.org/pension-chart.png";
const locals = { cmsRender: { content: { settings: [] }, homeSources: {} } as unknown as CmsRenderContext };
const request = new Request("https://njpbs.org/");
const chartImage = (html: string) => (html.match(/<img\b[^>]*>/g) ?? []).find((tag) => tag.includes(chart)) ?? "";

async function homeHero(presentation: "carousel" | "editorial", placement?: LeadImagePlacement) {
  const items = ["lead", "second"].map((id) => ({
    id,
    title: `Story ${id}`,
    summary: "",
    href: `/posts/${id}/`,
    image: { url: chart, width: 800, height: 2000, alt: "Pension chart", ...(placement ? { placement } : {}) },
  }));
  return container.renderToString(HomeHero, {
    props: {
      items,
      config: { presentation, items: [] },
      title: "NJ PBS",
      subtitle: "",
      watchHref: "/watch/",
      watchLabel: "Watch",
      giveHref: "/give/",
      aboutHref: "/about/",
    },
    locals,
    request,
  });
}

async function authorPage(placement?: LeadImagePlacement) {
  const listing = (postId: string, pinned: boolean) => ({
    postId,
    path: `/posts/${postId}/`,
    title: `Story ${postId}`,
    spotlightNews: false,
    summary: "",
    displayDate: "2026-11-30",
    pinned,
    thumbnail: { url: chart, width: 800, height: 2000, alt: "", ...(placement ? { placement } : {}) },
  });
  return container.renderToString(AuthorPage, {
    props: {
      author: { displayName: "Example Author", jobTitle: null, bio: null, photo: null, links: [] },
      listings: [listing("featured", true), listing("recent", false)],
    },
    locals,
    request: new Request("https://njpbs.org/authors/example/"),
  });
}

describe("lead image placement at each cropped spot", () => {
  it.each(["carousel", "editorial"] as const)(
    "keeps the %s top story centered without a placement",
    async (presentation) => {
      expect(chartImage(await homeHero(presentation))).toContain("object-position: center;");
    },
  );

  it.each(["carousel", "editorial"] as const)(
    "moves the %s top story crop to the focal point",
    async (presentation) => {
      expect(chartImage(await homeHero(presentation, focal))).toContain("object-position: 25% 0%;");
    },
  );

  it.each(["carousel", "editorial"] as const)(
    "fits the whole %s top story image on the chosen background",
    async (presentation) => {
      const image = chartImage(await homeHero(presentation, fit));
      expect(image).toContain("object-fit: contain;");
      expect(image).toContain("background-color: var(--bg-2);");
    },
  );

  it("shows a fitted carousel image in its slide instead of the dimmed backdrop", async () => {
    const html = await homeHero("carousel", fit);
    const backdrop = html.slice(html.indexOf("home-hero__backgrounds"), html.indexOf("home-hero__slides"));
    expect(backdrop).not.toContain(chart);
    expect(
      html.match(/class="home-hero__media"[^>]*>\s*<img\b[^>]*>/g)?.filter((tag) => tag.includes(chart)),
    ).toHaveLength(2);
  });

  it("leaves author page cards on their CSS crop without a placement", async () => {
    const html = await authorPage();
    const images = (html.match(/<img\b[^>]*>/g) ?? []).filter((tag) => tag.includes(chart));
    expect(images).toHaveLength(2);
    for (const image of images) expect(image).not.toContain("style=");
  });

  it.each([
    [focal, "object-position: 25% 0%;"],
    [fit, "object-fit: contain;"],
  ] as const)("applies %o to author page cards", async (placement, style) => {
    const images = ((await authorPage(placement)).match(/<img\b[^>]*>/g) ?? []).filter((tag) => tag.includes(chart));
    expect(images).toHaveLength(2);
    for (const image of images) expect(image).toContain(style);
  });

  it("carries a saved placement from a published Post to the Home top story card", () => {
    const fixture = postLeadFixture("standard", "image");
    const metadata = fixture.document.published.metadata as unknown as {
      leadMedia: { data: Record<string, unknown> };
      slug: string;
    };
    metadata.leadMedia.data.placement = fit;
    const content = projectPublishedPostRead(fixture, metadata.slug, "a".repeat(40), new Date("2026-10-07T13:00:00Z"))!;
    const post = content.posts[0];
    expect(post.heroImage).not.toBeNull();
    expect(homeHeroCatalog(undefined, [post]).find((card) => card.id === post.postId)?.image?.placement).toEqual(fit);
  });
});

// @vitest-environment node
// Pins the JSON-LD builders (issue #222) and their wiring in the public layout.
// The dist-side companion (scripts/structured-data-dist.test.ts) validates what
// a build actually emits; these lock the shapes and the layout gating at the
// source so a refactor cannot quietly change what the builders claim.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { PostLeadMedia } from "../../packages/content-core/src/post-lead-media";
import {
  breadcrumbJsonLd,
  jsonLdHtml,
  newsArticleJsonLd,
  organizationJsonLd,
  profilePageJsonLd,
  tvSeriesJsonLd,
} from "../src/lib/structured-data";

const SITE = "https://njpbs.org";

describe("organization JSON-LD (#222)", () => {
  it("claims only site-stated facts, on the njpbs.org origin", () => {
    expect(organizationJsonLd(SITE)).toEqual({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "NJ PBS",
      alternateName: "New Jersey PBS",
      url: "https://njpbs.org/",
      logo: "https://njpbs.org/brand/njpbs-horizontal-color.png",
    });
  });
});

describe("breadcrumb JSON-LD (#222)", () => {
  it("builds a two-level home-to-page trail with absolute urls", () => {
    expect(breadcrumbJsonLd("About", "/about/", SITE)).toEqual({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Home",
          item: "https://njpbs.org/",
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "About",
          item: "https://njpbs.org/about/",
        },
      ],
    });
  });
});

describe("news article JSON-LD (#1044)", () => {
  const credits = [{ name: "Ada Reporter", slug: "ada-reporter" }, { name: "NJ PBS staff" }];

  it("states the ordered credits, linking only a public profile", () => {
    const data = newsArticleJsonLd({
      title: "Trenton budget hearing draws a crowd",
      description: "Residents filled the room.",
      canonicalPath: "/posts/trenton-budget-hearing/",
      datePublished: "2026-08-20",
      dateModified: null,
      credits,
      site: SITE,
    });
    expect(data["@type"]).toBe("NewsArticle");
    expect(data.author).toEqual([
      {
        "@type": "Person",
        name: "Ada Reporter",
        url: "https://njpbs.org/authors/ada-reporter/",
      },
      // A custom credit names no person with a page, so it carries no url.
      { "@type": "Person", name: "NJ PBS staff" },
    ]);
    expect(data.url).toBe("https://njpbs.org/posts/trenton-budget-hearing/");
  });

  it("leads an archive author to their page, and names a newsroom as an organization", () => {
    const data = newsArticleJsonLd({
      title: "A story",
      description: "",
      canonicalPath: "/njspotlight/a-story/",
      datePublished: "2019-03-15",
      dateModified: null,
      credits: [
        { name: "Ada Reporter", href: "/authors/ada-reporter/" },
        { name: "Bob Writer", href: "/posts/?by=Bob+Writer" },
        { name: "NJ Spotlight News", href: null },
      ],
      site: SITE,
    });
    expect(data.author).toEqual([
      { "@type": "Person", name: "Ada Reporter", url: "https://njpbs.org/authors/ada-reporter/" },
      { "@type": "Person", name: "Bob Writer" },
      { "@type": "Organization", name: "NJ Spotlight News" },
    ]);
  });

  it("describes the opening video when it has a player and a picture", () => {
    const article = (leadMedia: PostLeadMedia, imageUrl: string | null = "https://media.example/still.jpg") =>
      newsArticleJsonLd({
        title: "A story",
        description: "What happened.",
        canonicalPath: "/njspotlight/a-story/",
        datePublished: "2019-03-15",
        dateModified: null,
        imageUrl,
        leadMedia,
        credits: [],
        site: SITE,
      }).video;
    const embed = (url: string): PostLeadMedia => ({ kind: "embed", data: { url, title: "The hearing" } });
    const details = {
      "@type": "VideoObject",
      name: "The hearing",
      description: "What happened.",
      thumbnailUrl: "https://media.example/still.jpg",
      uploadDate: "2019-03-15",
    };
    expect(article(embed("https://player.pbs.org/viralplayer/2365296119/"))).toEqual({
      ...details,
      embedUrl: "https://player.pbs.org/widget/partnerplayer/2365296119/",
    });
    const copy = {
      url: "https://media.example/copy.mp4",
      posterUrl: "https://media.example/poster.jpg",
      ...{ width: 1920, height: 1080, mimeType: "video/mp4" as const, durationSeconds: 95 },
    };
    const library = { sourceId: "video-library" as const, assetId: "clip", title: "The hearing" };
    expect(article({ kind: "library-video", data: { ...library, public: copy } }, null)).toEqual({
      ...details,
      thumbnailUrl: copy.posterUrl,
      contentUrl: copy.url,
      duration: "PT95S",
    });
    // Nothing to list: no picture, no public copy, a link that has no player, or a photo.
    expect(article(embed("https://player.pbs.org/viralplayer/2365296119/"), null)).toBeUndefined();
    expect(article({ kind: "library-video", data: library })).toBeUndefined();
    expect(article({ kind: "linked-video", data: { url: "https://example.org/watch", title: "A" } })).toBeUndefined();
    expect(article({ kind: "image", data: { assetId: "photo", alt: "A room" } })).toBeUndefined();
  });

  it("states each correction with its day, and nothing when there is none", () => {
    const article = (corrections?: { date: string; text: string }[]) =>
      newsArticleJsonLd({
        title: "A story",
        description: "",
        canonicalPath: "/posts/a-story/",
        datePublished: "2026-08-20",
        dateModified: null,
        corrections,
        credits: [],
        site: SITE,
      });
    expect(article([{ date: "2026-08-22", text: "The vote was in 2025." }])).toMatchObject({
      datePublished: "2026-08-20",
      correction: [{ "@type": "CorrectionComment", text: "The vote was in 2025.", datePublished: "2026-08-22" }],
    });
    expect(article([])).not.toHaveProperty("correction");
    expect(article()).not.toHaveProperty("correction");
  });

  it("omits the modified date unless the newsroom chose to show one", () => {
    const silent = newsArticleJsonLd({
      title: "A story",
      description: "",
      canonicalPath: "/posts/a-story/",
      datePublished: "2026-08-20",
      dateModified: null,
      credits: [],
      site: SITE,
    });
    expect(silent.dateModified).toBeUndefined();
    expect(silent.description).toBeUndefined();
    expect(silent.author).toBeUndefined();

    const shown = newsArticleJsonLd({
      title: "A story",
      description: "",
      canonicalPath: "/posts/a-story/",
      datePublished: "2026-08-20",
      dateModified: "2026-08-21",
      credits: [],
      site: SITE,
    });
    expect(shown.dateModified).toBe("2026-08-21");
  });

  it("stays parseable through the serializer", () => {
    const html = jsonLdHtml(
      newsArticleJsonLd({
        title: "A </script> title",
        description: "",
        canonicalPath: "/posts/a-story/",
        datePublished: "2026-08-20",
        dateModified: null,
        credits,
        site: SITE,
      }),
    );
    expect(html).not.toContain("</script>");
    expect(JSON.parse(html.replaceAll("\\u003c", "<"))).toMatchObject({
      "@type": "NewsArticle",
    });
  });
});

describe("profile page JSON-LD (#1044)", () => {
  it("describes the person and only the profiles the page links", () => {
    const data = profilePageJsonLd({
      displayName: "Ada Reporter",
      jobTitle: "Statehouse reporter",
      bio: "Covers the Legislature.",
      canonicalPath: "/authors/ada-reporter/",
      sameAs: ["https://x.com/adareporter"],
      site: SITE,
    });
    expect(data["@type"]).toBe("ProfilePage");
    expect(data.mainEntity).toMatchObject({
      "@type": "Person",
      name: "Ada Reporter",
      jobTitle: "Statehouse reporter",
      url: "https://njpbs.org/authors/ada-reporter/",
      sameAs: ["https://x.com/adareporter"],
    });
  });

  it("claims no account for an author who entered none", () => {
    const data = profilePageJsonLd({
      displayName: "Ada Reporter",
      jobTitle: null,
      bio: null,
      canonicalPath: "/authors/ada-reporter/",
      sameAs: [],
      site: SITE,
    });
    expect((data.mainEntity as Record<string, unknown>).sameAs).toBeUndefined();
    expect((data.mainEntity as Record<string, unknown>).jobTitle).toBeUndefined();
  });
});

describe("TV series JSON-LD (#923)", () => {
  it("describes the program with only what the page itself prints", () => {
    const data = tvSeriesJsonLd({
      title: "Due Process",
      genre: "public affairs",
      canonicalPath: "/programs/due-process/",
      site: SITE,
    });
    expect(data).toEqual({
      "@context": "https://schema.org",
      "@type": "TVSeries",
      name: "Due Process",
      url: "https://njpbs.org/programs/due-process/",
      genre: "public affairs",
      publisher: {
        "@type": "Organization",
        name: "NJ PBS",
        url: "https://njpbs.org/",
      },
    });
  });

  it("claims no genre for a program whose editor left it blank", () => {
    const data = tvSeriesJsonLd({
      title: "Due Process",
      genre: null,
      canonicalPath: "/programs/due-process/",
      site: SITE,
    });
    expect(data.genre).toBeUndefined();
  });
});

describe("jsonLdHtml serializer", () => {
  it("escapes < so no value can close the script tag early", () => {
    const html = jsonLdHtml({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "bad </script> title",
    });
    expect(html).not.toContain("</script>");
    expect(html).toContain("\\u003c/script>");
    // Round-trips to the same value for JSON readers.
    expect(JSON.parse(html).name).toBe("bad </script> title");
  });
});

describe("public layout wiring", () => {
  const layout = readFileSync(new URL("../src/layouts/PublicSiteLayout.astro", import.meta.url), "utf8");

  it("emits through the escaping serializer, inline", () => {
    expect(layout).toContain('script is:inline type="application/ld+json" set:html={jsonLdHtml(structuredData)}');
    // Never raw-stringified into the tag.
    expect(layout).not.toContain("JSON.stringify(structuredData)");
  });
});

import { beforeAll, describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { projectPublishedPostRead } from "../src/lib/published-post-shadow";
import {
  LEAD_LAYOUTS,
  LEAD_KINDS,
  postLeadFixture,
  leadFixtureVideo,
  leadFixturePoster,
} from "../tests/fixtures/post-lead-media";

let compiled: {
  rendererSha: string;
  renderPublishedPost: (content: NonNullable<ReturnType<typeof projectPublishedPostRead>>) => Promise<string>;
};
beforeAll(async () => {
  compiled = await import(/* @vite-ignore */ pathToFileURL(resolve(".shadow-renderer/server/entry.mjs")).href);
});
async function render(layout: (typeof LEAD_LAYOUTS)[number], kind: (typeof LEAD_KINDS)[number] | "legacy" | "invalid") {
  const fixture = postLeadFixture(layout, kind);
  const content = projectPublishedPostRead(
    fixture,
    String(fixture.document.published.metadata.slug),
    compiled.rendererSha,
    new Date("2026-10-07T13:00:00Z"),
  )!;
  return compiled.renderPublishedPost(content);
}

describe("lead media in the actual four Post renderers", () => {
  it.each(LEAD_LAYOUTS.flatMap((layout) => LEAD_KINDS.map((kind) => [layout, kind] as const)))(
    "renders %s / %s with its accessible name and representative image",
    async (layout, kind) => {
      const html = await render(layout, kind);
      expect(html).toContain("Coastal voices: a New Jersey story");
      expect(html.match(/\bdata-post-share(?:\s|>)/g)).toHaveLength(2);
      expect(html).toMatch(/<section[^>]*post-share--top[^>]*aria-label="Share this post"/);
      expect(html).toMatch(/<section[^>]*post-share--bottom[^>]*aria-label="Share this post with others"/);
      if (layout === "standard") expect(html).toContain('data-layout="visual"');
      if (layout !== "standard") expect(html).toContain(`data-post-presentation="${layout}"`);
      if (kind === "image") {
        expect(html).toContain('alt="Residents on the platform"');
        expect(html).not.toContain("data-post-lead-player");
      } else {
        expect(html).toContain("data-post-lead-player");
        expect(html).toContain('aria-label="Coastal voices"');
        expect(html).not.toContain("data-analytics-consent");
        expect(html).not.toMatch(/<video[^>]*\sautoplay(?:\s|=|>)/);
        if (kind === "library-video") {
          expect(html).toContain(`src="${leadFixtureVideo}"`);
          expect(html).toMatch(/<video[^>]*controls[^>]*preload="none"/);
        }
        if (kind === "embed") {
          expect(html).toContain('aria-label="Play Coastal voices"');
          expect(html).toMatch(/<template[^>]*data-lead-template[^>]*>[\s\S]*?<iframe[^>]*youtube-nocookie/);
        }
        if (kind === "linked-video") expect(html).toContain('href="https://watch.njpbs.org/video/coastal-voices/"');
        if (kind !== "library-video") {
          const poster = html.match(/<img\b[^>]*src="https:\/\/media\.njpbs\.org[^>]*alt=""[^>]*>/)?.[0];
          expect(poster).toBeTruthy();
          expect(poster).not.toContain('loading="lazy"');
        }
      }
      expect(html).toContain(
        kind === "library-video" ? 'poster="https://media.njpbs.org/cms-media/video/' : `src="${leadFixturePoster}"`,
      );
    },
  );

  it("removes an existing PBS autoplay flag and rebuilds pasted iframe fallback links", async () => {
    for (const url of [
      "https://player.pbs.org/partnerplayer/123456789/?autoplay=true",
      '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1"></iframe>',
    ]) {
      const fixture = postLeadFixture("standard", "embed");
      (fixture.document.published.metadata as any).leadMedia.data.url = url;
      const content = projectPublishedPostRead(
        fixture,
        String(fixture.document.published.metadata.slug),
        compiled.rendererSha,
        new Date("2026-10-07T13:00:00Z"),
      )!;
      const html = await compiled.renderPublishedPost(content);
      expect(html).not.toContain("autoplay=true");
      expect(html).not.toContain("autoplay=1");
      expect(html).toMatch(/<noscript><a href="https:\/\/(?:player.pbs.org|www.youtube-nocookie.com)\//);
      expect(html).not.toContain('href="&lt;iframe');
    }
  });

  it("retains the shared pasted iframe aspect ratio while stripping autoplay", async () => {
    const fixture = postLeadFixture("standard", "embed");
    (fixture.document.published.metadata as any).leadMedia.data.url =
      '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1" width="640" height="480"></iframe>';
    const content = projectPublishedPostRead(
      fixture,
      String(fixture.document.published.metadata.slug),
      compiled.rendererSha,
      new Date("2026-10-07T13:00:00Z"),
    )!;
    const html = await compiled.renderPublishedPost(content);
    expect(html).toContain("--embed-aspect-ratio:640 / 480");
    expect(html).not.toContain("autoplay=1");
  });

  it.each(LEAD_LAYOUTS)("keeps %s headers when a stored lead kind is unknown", async (layout) => {
    const html = await render(layout, "invalid");
    expect(html).toContain("Coastal voices: a New Jersey story");
    expect(html).not.toContain("data-post-lead-player");
    expect(html).not.toContain("javascript:alert(1)");
    expect(html).not.toContain('class="post-hero"');
  });

  it.each(["missing-image", "invalid", "none"])(
    "keeps the Multimedia header and prose when its only media is %s",
    async (state) => {
      const fixture = postLeadFixture("multimedia", state === "invalid" ? "invalid" : "image");
      const metadata = fixture.document.published.metadata as Record<string, any>;
      if (state === "missing-image") metadata.leadMedia.data.assetId = "unavailable-image";
      if (state === "none") metadata.leadMedia = null;
      const prose: import("../../packages/content-core/src/content-model").PageBlock = {
        id: "prose",
        type: "prose",
        order: 0,
        visible: true,
        data: {
          content: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "The community story remains readable." }] },
            ],
          },
        },
      };
      Object.assign(fixture.document.published, { blocks: [prose] });
      const content = projectPublishedPostRead(
        fixture,
        metadata.slug,
        compiled.rendererSha,
        new Date("2026-10-07T13:00:00Z"),
      )!;
      expect(content).toBeTruthy();
      const html = await compiled.renderPublishedPost(content);
      expect(html).toContain("Coastal voices: a New Jersey story");
      expect(html).toContain("The community story remains readable.");
      expect(html).toContain('data-post-presentation="multimedia"');
      expect(html).not.toContain("Media in this feature:");
      expect(html).not.toContain('class="multimedia-feature__lead-media"');
      expect(html).not.toContain("data-post-lead-player");
    },
  );

  it.each(LEAD_LAYOUTS)("keeps the %s legacy image branch identical to the explicit image branch", async (layout) => {
    // Route slugs differ, so compare just the owned lead figure's semantic markup.
    const image = await render(layout, "image");
    const legacy = await render(layout, "legacy");
    const figure = (html: string) =>
      html.match(/<figure class="(?:post-hero|[^\"]+__lead-media)"[^>]*>[\s\S]*?<\/figure>/)?.[0];
    expect(figure(image)).toBeTruthy();
    expect(figure(image)).toEqual(figure(legacy));
  });

  it("renders visual, mixed and text standard Posts without letting hidden media change the layout", async () => {
    for (const { layout, mediaVisible, categories, tags, eyebrow } of [
      {
        layout: "visual",
        mediaVisible: true,
        categories: ["Station news"],
        tags: ["Announcement"],
        eyebrow: "Station news Announcement",
      },
      {
        layout: "mixed",
        mediaVisible: true,
        categories: [],
        tags: ["Station news", "Announcement"],
        eyebrow: "Station news Announcement",
      },
      { layout: "text", mediaVisible: false, categories: [], tags: [], eyebrow: "NJ PBS" },
    ] as const) {
      const fixture = postLeadFixture("standard", "image");
      const published = fixture.document.published;
      const metadata = published.metadata as Record<string, unknown>;
      if (layout !== "visual") {
        delete metadata.leadMedia;
        delete metadata.heroImage;
      }
      metadata.categories = categories;
      metadata.tags = tags;
      published.blocks = [
        {
          id: "prose",
          type: "prose",
          order: 0,
          visible: true,
          data: {
            content: {
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Public layout body." }] }],
            },
          },
        },
        {
          id: "image",
          type: "image",
          order: 1,
          visible: mediaVisible,
          data: { assetId: "upload", alt: "Layout media" },
        },
      ] as typeof published.blocks;
      const content = projectPublishedPostRead(
        fixture,
        String(metadata.slug),
        compiled.rendererSha,
        new Date("2026-10-07T13:00:00Z"),
      )!;
      const html = await compiled.renderPublishedPost(content);
      expect(html).toContain(`data-layout="${layout}"`);
      expect(html).toContain("Public layout body.");
      const eyebrowHtml = html.match(/<p\b[^>]*class="post-head__eyebrow"[^>]*>[\s\S]*?<\/p>/)?.[0];
      expect(
        eyebrowHtml
          ?.replace(/<[^>]+>/g, "")
          .trim()
          .replace(/\s+/g, " "),
      ).toBe(eyebrow);
      if (!mediaVisible) expect(html).not.toContain('alt="Layout media"');
    }
  });
});

describe("the video-first text path", () => {
  it.each(["standard", "reading"] as const)(
    "links a %s video-first Post's text path around the player",
    async (publishedLayout) => {
      const fixture = postLeadFixture("standard", "linked-video");
      (fixture.document.published.metadata as Record<string, unknown>).publishedLayout = publishedLayout;
      const content = projectPublishedPostRead(
        fixture,
        String(fixture.document.published.metadata.slug),
        compiled.rendererSha,
        new Date("2026-10-07T13:00:00Z"),
      )!;
      const html = await compiled.renderPublishedPost(content);
      const summary = "Community members share the places and people shaping their towns.";
      expect(html.split(summary)).toHaveLength(2);
      if (publishedLayout === "standard") {
        expect(html).not.toContain('href="#post-summary"');
        expect(html.indexOf(summary)).toBeLessThan(html.indexOf("data-post-lead-player"));
        return;
      }
      const jump = html.search(/<a href="#post-summary"[^>]*>Read the summary<\/a>/);
      const player = html.indexOf("data-post-lead-player");
      const target = html.search(/<h2 id="post-summary" tabindex="-1"[^>]*>\s*Summary\s*<\/h2>/);
      expect(jump).toBeGreaterThan(-1);
      expect(jump).toBeLessThan(player);
      expect(player).toBeLessThan(target);
      expect(target).toBeLessThan(html.indexOf(summary));
    },
  );
});

describe("a story list (#351)", () => {
  const image = {
    id: "list-picture",
    url: "https://media.njpbs.org/cms-media/list/one.jpg",
    mimeType: "image/jpeg",
    width: 800,
    height: 450,
  };
  function storyList(path: string) {
    return {
      name: "The cost of clean water",
      items: [
        { title: "River towns & prices", path: "/posts/member-a/", date: "2026-12-02", assetId: image.id },
        { title: "This story", path, current: true },
        { title: "Old address story", path: "/njspotlight/member-c/", date: "2026-12-11" },
      ],
      assets: [image],
    };
  }
  async function renderWith(list: boolean, layout: (typeof LEAD_LAYOUTS)[number] = "standard") {
    const fixture = postLeadFixture(layout, "image") as ReturnType<typeof postLeadFixture> & { storyList?: unknown };
    const slug = String(fixture.document.published.metadata.slug);
    if (list) fixture.storyList = storyList(`/posts/${slug}/`);
    return compiled.renderPublishedPost(
      projectPublishedPostRead(fixture, slug, compiled.rendererSha, new Date("2026-10-07T13:00:00Z"))!,
    );
  }
  it.each(LEAD_LAYOUTS)("shows the same list under the headline and after a %s story", async (layout) => {
    const html = await renderWith(true, layout);
    const line = html.match(/<details class="story-list-line"[^>]*>[\s\S]*?<\/details>/)?.[0] ?? "";
    const box = html.match(/<section class="story-list-box[^"]*"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(line).toMatch(/Part 2 of 3: <strong[^>]*>The cost of clean water<\/strong>/);
    expect(box).toContain("Three stories");
    for (const part of [line, box]) {
      expect([...part.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([
        "/posts/member-a/",
        "/njspotlight/member-c/",
      ]);
      expect(part).toMatch(/<li aria-current="page"[^>]*>[\s\S]*?This story[\s\S]*?You are reading this/);
      expect(part).toContain("River towns &amp; prices");
    }
    expect(box).toMatch(
      /<img src="https:\/\/media\.njpbs\.org\/cms-media\/list\/one\.jpg" width="800" height="450" alt="" loading="lazy"/,
    );
    expect(html.indexOf("</h1>")).toBeLessThan(html.indexOf("story-list-line"));
    const story = { standard: "post-body", "special-report": "special-report__body" }[layout as string];
    expect(
      html.indexOf(story ?? `${layout === "interactive" ? "interactive-data" : "multimedia-feature"}__body`),
    ).toBeLessThan(html.indexOf('class="story-list-box'));
  });
  it.each(LEAD_LAYOUTS)("adds nothing to a %s story in no list", async (layout) => {
    expect(await renderWith(false, layout)).not.toMatch(/class="story-list-/);
  });
});

describe("related links in the Reading layout", () => {
  const links = [
    { title: "First related story", path: "/posts/related-a/" },
    { title: "Second related story", path: "/njspotlight/related-b/" },
  ];
  async function renderRelated(publishedLayout: "standard" | "reading", relatedLinks?: typeof links, postId?: string) {
    const fixture = postLeadFixture("standard", "image") as ReturnType<typeof postLeadFixture> & {
      relatedLinks?: typeof links;
    };
    (fixture.document.published.metadata as Record<string, unknown>).publishedLayout = publishedLayout;
    if (relatedLinks) fixture.relatedLinks = relatedLinks;
    if (postId) fixture.document.id = postId;
    const content = projectPublishedPostRead(
      fixture,
      String(fixture.document.published.metadata.slug),
      compiled.rendererSha,
      new Date("2026-10-07T13:00:00Z"),
    )!;
    return compiled.renderPublishedPost(content);
  }

  it("lists live related Posts after the body, with print addresses", async () => {
    const html = await renderRelated("reading", links);
    const aside = html.match(/<aside class="related-links[^"]*"[^>]*>[\s\S]*?<\/aside>/)?.[0] ?? "";
    expect(aside).toMatch(/aria-labelledby="related-links-title"/);
    expect(aside).toMatch(/<h2 id="related-links-title"[^>]*>Related links<\/h2>/);
    expect([...aside.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((match) => [match[1], match[2]])).toEqual(
      links.map((link) => [link.path, link.title]),
    );
    expect(aside).toContain("(https://njpbs.org/posts/related-a/)");
    expect(html.indexOf("post-body")).toBeLessThan(html.indexOf("related-links-title"));
  });

  it("lists related stories after the text of an NJ Spotlight story, never beside it", async () => {
    const html = await renderRelated("standard", links, "wp-njspotlight-news-62");
    expect(html).toMatch(/<h2 id="related-links-title"[^>]*>Related stories<\/h2>/);
    expect(html.indexOf("post-body")).toBeLessThan(html.indexOf("related-links-title"));
    expect(html).not.toMatch(/class="related-flow__grid/);
  });

  it.each([
    ["standard", links],
    ["reading", undefined],
  ] as const)("renders no region in %s without live links", async (layout, relatedLinks) => {
    const html = await renderRelated(layout, relatedLinks && [...relatedLinks]);
    expect(html).not.toContain("related-links");
    expect(html).not.toContain("related-flow");
  });
});

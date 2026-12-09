import { beforeAll, describe, expect, it } from "vitest";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import CmsPage from "../src/components/CmsPage.astro";
import PostPresentation from "../src/components/PostPresentation.astro";
import { projectCmsPreviewContent } from "../src/lib/cms-preview-content";
import { projectCmsPage } from "../src/lib/cms-loader";
import { projectPublishedPostRead } from "../src/lib/published-post-shadow";
import { now, blocks, input, fixture, rendererSha } from "../tests/fixtures/cms-preview-content";
import { postLeadFixture } from "../tests/fixtures/post-lead-media";
import CmsBlocks from "../src/components/CmsBlocks.astro";
import SchedulePageContent from "../src/components/SchedulePageContent.astro";
import type { BakedScheduleData } from "../src/lib/schedule-feed";
import { defaultDataHubBlocks } from "../../packages/content-core/src/data-hub-composition";
import type { CmsRenderContext } from "../src/lib/cms-render-context";
import { readFileSync } from "node:fs";
import DataHubRoute from "../src/pages/data-hub/[...hub].astro";
import { readHubElectricity } from "../../packages/content-core/src/data-hub-electricity";
import { electricityProjection } from "../tests/fixtures/hub-electricity";
import { dataHubSectionHtml } from "../src/lib/data-hub-composition-render";

let container: Awaited<ReturnType<typeof AstroContainer.create>>;
beforeAll(async () => {
  container = await AstroContainer.create({ astroConfig: { site: "https://njpbs.org" } });
});

describe("existing templates with request-scoped content", () => {
  it.each([
    ["schedule", "/schedule/"],
    ["tv-listings", "/tv-listings/"],
  ])(
    "renders the exact saved Schedule copy at %s without reading it from the working copy of a legacy publication",
    async (slug, route) => {
      const scheduleCopy = { version: 1, heading: "Upcoming broadcasts", introduction: "Browse the week ahead." };
      const draft = {
        id: "schedule",
        version: 7,
        title: "Search title",
        description: "Search summary",
        slug,
        template: "programLanding",
        blocks: [],
        scheduleCopy,
      };
      const sealed = fixture({ ...input(), pageId: "schedule", snapshot: draft });
      const content = projectCmsPreviewContent(sealed.bytes, sealed.request, now);
      expect(content.target).toMatchObject({ pagePath: route, sourceVersion: 7 });
      const day = "2026-09-11";
      const data: BakedScheduleData = {
        source: "pbs-tvss",
        generatedAt: now.toISOString(),
        timeZone: "America/New_York",
        request: { station: "WNJT", dates: [day] },
        days: {
          broadcast: [
            {
              date: day,
              callsign: "wnjt",
              kind: "broadcast",
              feedCid: "fixture",
              timeZone: "America/New_York",
              entries: [],
            },
          ],
          kids: [],
        },
      };
      const render = (page: NonNullable<ReturnType<typeof projectCmsPage>>) =>
        container.renderToString(SchedulePageContent, {
          props: { entry: { id: "schedule", collection: "cmsPages", data: page }, data },
          request: new Request(`https://njpbs.org${route}`),
          locals: { cmsRender: { content, homeSources: {} } as CmsRenderContext },
        });
      const published = {
        sourceVersion: 6,
        publishedAt: now.toISOString(),
        blocks: [],
        metadata: { title: "Legacy search title", description: "Legacy search summary", slug },
      };
      const working = { ...draft, published, publiclyVisible: true, status: "draft" };
      const options = { mode: "published" as const, now, assets: new Map() };
      const legacyHtml = await render(projectCmsPage(working, options)!);
      expect(legacyHtml).toMatch(/id="schedule-page-title"[^>]*>TV schedule<\/h1>/);
      expect(legacyHtml).toContain("Now, next, and upcoming NJ PBS listings. All times are Eastern.");
      expect(legacyHtml).not.toContain("Upcoming broadcasts");
      const publicPage = projectCmsPage(
        {
          ...working,
          published: {
            ...published,
            metadata: {
              ...published.metadata,
              scheduleCopy,
            },
          },
        },
        options,
      )!;
      for (const page of [content.pages[0], publicPage]) {
        expect(page.path).toBe(route);
        const html = await render(page);
        expect(html).toMatch(/id="schedule-page-title"[^>]*>Upcoming broadcasts<\/h1>/);
        expect(html).toContain("Browse the week ahead. All times are Eastern.");
      }
    },
  );

  it("renders different Page inputs through the same imported component without a content-store update", async () => {
    const a = fixture(input("cmsPages", "Page Alpha", "A".repeat(20)));
    const b = fixture(input("cmsPages", "Page Beta", "B".repeat(20)));
    const render = async (f: typeof a) => {
      const content = projectCmsPreviewContent(f.bytes, f.request, now);
      return container.renderToString(CmsPage, {
        props: { entry: { id: "contact", collection: "cmsPages", data: content.pages[0] } },
        request: new Request("https://preview.njpbs.org/contact/"),
      });
    };
    const first = await render(a);
    const second = await render(b);
    expect(first).toContain("Page Alpha");
    expect(first).not.toContain("Page Beta");
    expect(second).toContain("Page Beta");
    expect(second).not.toContain("Page Alpha");
    expect(first).toContain('data-cms-content-mode="draft"');
    expect(await render(a)).toBe(first);
  });

  it("renders independent Post inputs through the same presentation component", async () => {
    const render = async (title: string, queueId: string) => {
      const f = fixture(input("cmsPosts", title, queueId));
      const post = projectCmsPreviewContent(f.bytes, f.request, now).posts[0];
      return container.renderToString(PostPresentation, {
        props: {
          entry: { id: post.postId, collection: "cmsPosts", data: post },
          credits: post.credits,
          canonicalUrl: "https://njpbs.org/posts/exact-story/",
        },
        request: new Request("https://preview.njpbs.org/posts/exact-story/"),
      });
    };
    const [first, second] = await Promise.all([
      render("Post Alpha", "A".repeat(20)),
      render("Post Beta", "B".repeat(20)),
    ]);
    expect(first).toContain("Post Alpha");
    expect(first).not.toContain("Post Beta");
    expect(second).toContain("Post Beta");
    expect(second).not.toContain("Post Alpha");
    expect(first).toContain("Only this draft");
    expect(second).toContain("Only this draft");
  });

  it("renders the same ordered Post sidebar for the saved draft and published snapshot", async () => {
    const read = postLeadFixture("interactive", "image");
    const { document } = read;
    const snapshot = {
      ...document.published,
      publishedAt: now.toISOString(),
      sourceVersion: 7,
      blocks: document.published.blocks.filter((block) => block.type === "prose" || block.type === "embed"),
      metadata: {
        ...document.published.metadata,
        categories: ["Local reporting"],
        leadMedia: null,
        postSidebar: {
          enabled: true,
          sections: [
            { id: "topics", visible: true },
            { id: "contents", visible: true },
            { id: "overview", visible: false },
          ],
        },
      },
    };
    const value = input("cmsPosts");
    Object.assign(value.snapshot, { published: snapshot });
    const sealed = fixture(value);
    const draft = projectCmsPreviewContent(sealed.bytes, sealed.request, now);
    const published = projectPublishedPostRead(
      { ...read, document: { ...document, published: snapshot, publishAt: now.toISOString() } },
      String(snapshot.metadata.slug),
      rendererSha,
      now,
    )!;
    const guide = async (content: typeof draft | typeof published) => {
      const post = content.posts[0];
      const html = await container.renderToString(PostPresentation, {
        props: {
          entry: { id: post.postId, collection: "cmsPosts", data: post },
          credits: post.credits,
          canonicalUrl: `https://njpbs.org${post.path}`,
        },
        locals: { cmsRender: { content, homeSources: {} } as CmsRenderContext },
      });
      return html.match(/<aside[^>]+aria-label="Interactive page guide"[^>]*>([\s\S]*?)<\/aside>/)?.[1];
    };
    const previewGuide = await guide(draft);
    expect(previewGuide).toMatch(/Categories[\s\S]*Reporting sections/);
    expect(previewGuide).not.toContain("On this page");
    expect(previewGuide).toBe(await guide(published));
  });

  it("keeps Page body markup identical for the equivalent existing published projection", async () => {
    const f = fixture();
    const draft = projectCmsPreviewContent(f.bytes, f.request, now).pages[0];
    const published = projectCmsPage(
      {
        id: "contact",
        status: "published",
        publishAt: now.toISOString(),
        published: {
          sourceVersion: 7,
          publishedAt: now.toISOString(),
          blocks,
          metadata: { title: "Exact draft", description: "", template: "genericPage" },
        },
      },
      { mode: "published", now, assets: new Map() },
    );
    expect(published).not.toBeNull();
    const render = (data: typeof draft) =>
      container.renderToString(CmsPage, {
        props: { entry: { id: "contact", collection: "cmsPages", data } },
        request: new Request("https://njpbs.org/contact/"),
      });
    const draftHtml = await render(draft);
    const publicHtml = await render(published!);
    expect(draftHtml.replaceAll('data-cms-content-mode="draft"', 'data-cms-content-mode="published"')).toBe(publicHtml);
  });
});

it("renders Data Hub sections and prose through standard CmsBlocks with private/public parity", async () => {
  const source = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
  const value = input();
  value.pageId = "data-hub";
  value.snapshot = {
    id: "data-hub",
    version: 7,
    template: "genericPage",
    title: "Exact Data Hub",
    dataHubCompositionVersion: 1,
    blocks: [
      { ...defaultDataHubBlocks().find((block) => block.data.sectionId === "unemployment")!, order: 0 },
      {
        id: "staff-copy",
        type: "prose",
        order: 1,
        visible: true,
        data: {
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Staff context between the figures." }] }],
          },
        },
      },
    ],
  } as typeof value.snapshot;
  const sealed = fixture(value);
  const draft = projectCmsPreviewContent(sealed.bytes, sealed.request, now);
  const published = projectCmsPage(
    {
      id: "data-hub",
      status: "published",
      publishAt: now.toISOString(),
      published: {
        sourceVersion: 7,
        publishedAt: now.toISOString(),
        blocks: value.snapshot.blocks,
        metadata: { title: "Exact Data Hub", template: "genericPage", dataHubCompositionVersion: 1 },
      },
    },
    { mode: "published", now, assets: new Map() },
  )!;
  const render = (content: typeof draft) =>
    container.renderToString(CmsBlocks, {
      props: {
        entry: { id: "data-hub", collection: "cmsPages", data: content.pages[0] },
        contained: false,
        resolveDataHubSection: (data: Parameters<typeof dataHubSectionHtml>[1], level: number) =>
          dataHubSectionHtml(source, data, level),
      },
      request: new Request("https://njpbs.org/data-hub/"),
      locals: { cmsRender: { content, homeSources: {} } as CmsRenderContext },
    });
  const privateHtml = await render(draft);
  const publicHtml = await render({ ...draft, kind: "public-page", pages: [published] } as unknown as typeof draft);
  expect(privateHtml.replaceAll('data-cms-content-mode="draft"', 'data-cms-content-mode="published"')).toBe(publicHtml);
  for (const html of [privateHtml, publicHtml]) {
    expect(html).toContain('data-cms-page-blocks="data-hub"');
    expect(html).toContain('data-data-hub-section="unemployment"');
    expect(html).toContain("Staff context between the figures.");
    expect(html).toContain("NJ Department of Labor and Workforce Development");
  }
});

it("renders the Data Hub route from its approved electricity release and draws no second chart", async () => {
  const value = input();
  value.pageId = "data-hub";
  value.snapshot = {
    id: "data-hub",
    version: 7,
    template: "genericPage",
    title: "Exact Data Hub",
    dataHubCompositionVersion: 1,
    blocks: defaultDataHubBlocks(),
  } as unknown as typeof value.snapshot;
  const sealed = fixture(value);
  const draft = projectCmsPreviewContent(sealed.bytes, sealed.request, now);
  const figure = electricityProjection();
  const block = {
    id: "price",
    type: "data_figure",
    order: 25,
    visible: true,
    data: { datasetId: figure.datasetId, version: { mode: "latestApproved" }, display: "expanded" },
  };
  const render = (bound: boolean) => {
    const page = projectCmsPage(
      {
        id: "data-hub",
        status: "published",
        publishAt: now.toISOString(),
        published: {
          sourceVersion: 7,
          publishedAt: now.toISOString(),
          blocks: [...defaultDataHubBlocks(), ...(bound ? [block] : [])],
          metadata: { title: "Exact Data Hub", template: "genericPage", dataHubCompositionVersion: 1 },
          ...(bound
            ? {
                datasetFigures: {
                  figures: [
                    {
                      blockId: "price",
                      datasetId: figure.datasetId,
                      releaseId: figure.releaseId,
                      revision: 1,
                      digest: figure.digest,
                    },
                  ],
                  releases: [figure],
                },
              }
            : {}),
        },
      },
      { mode: "published", now, assets: new Map() },
    )!;
    return container.renderToString(DataHubRoute as unknown as typeof CmsBlocks, {
      request: new Request("https://njpbs.org/data-hub/"),
      partial: false,
      locals: {
        cmsRender: {
          content: {
            ...draft,
            kind: "public-page",
            pages: [page],
            navigationPages: [],
            dataHubSources: { posts: [], cutoffAt: now.toISOString() },
          },
          homeSources: {},
        } as unknown as CmsRenderContext,
      },
    });
  };
  const compiled = await render(false);
  const display = JSON.parse(
    readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8").match(
      /<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/,
    )![1],
  ).metrics.find((item: { id: string }) => item.id === "electricity").display;
  expect(compiled).toContain(display);
  expect(readHubElectricity(compiled)).toBeNull();
  const html = await render(true);
  expect(readHubElectricity(html)).toMatchObject({ display: "31.25¢/kWh", period: "February 2027" });
  expect(html).not.toContain(display);
  expect(html).not.toContain("cms-data-figure__");
  expect(html.includes("data-hub--composed")).toBe(compiled.includes("data-hub--composed"));
});

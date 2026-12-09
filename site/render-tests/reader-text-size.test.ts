import { beforeAll, describe, expect, it } from "vitest";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import CmsPage from "../src/components/CmsPage.astro";
import PostPresentation from "../src/components/PostPresentation.astro";
import ReaderTextSize from "../src/components/ReaderTextSize.astro";
import { projectCmsPreviewContent } from "../src/lib/cms-preview-content";
import { projectCmsPost } from "../src/lib/cms-posts-projection";
import { now, fixture } from "../tests/fixtures/cms-preview-content";
import { LEAD_LAYOUTS } from "../tests/fixtures/post-lead-media";
import { readingPostFixture } from "../tests/fixtures/reader-text-size";

let container: Awaited<ReturnType<typeof AstroContainer.create>>;
beforeAll(async () => {
  container = await AstroContainer.create();
});
function expectPicker(html: string) {
  expect(html.match(/\bdata-reader-text-size-picker(?:\s|>)/g)).toHaveLength(1);
  expect(html).toMatch(/<li class="reader-text-size">\s*<details[^>]*data-reader-text-size-picker/);
  expect(html).toMatch(
    /<summary[^>]*>[\s\S]*<span class="reader-text-size__label">Text size<\/span>[\s\S]*<\/summary>/,
  );
  expect(html).toContain("<legend>Text size</legend>");
  for (const label of ["Standard text size", "Large text size", "Largest text size"]) {
    expect(html).toContain(`aria-label="${label}"`);
  }
  expect(html).not.toMatch(/data-reader-text-size-picker[^>]*hidden/);
}

describe("header reading control", () => {
  it.each(["/", "/live/", "/contact/", "/posts/story/"])("renders one accessible picker on %s", async (path) => {
    expectPicker(await container.renderToString(ReaderTextSize, { request: new Request(`https://njpbs.org${path}`) }));
  });

  it.each(["/kids/", "/kids", "/kids/activities/", "/Kids/", "/%6bids/activities/"])(
    "omits the picker and direct preference module on %s",
    async (path) => {
      const request = new Request(`https://njpbs.org${path}`);
      const picker = await container.renderToString(ReaderTextSize, { request });
      expect(picker).not.toContain("data-reader-text-size-picker");
      expect(picker).not.toMatch(/src=["'][^"']*reader-text-size[.-]/);
    },
  );

  it.each(LEAD_LAYOUTS)("leaves no picker or gap above the %s Post body", async (layout) => {
    const read = readingPostFixture(layout);
    const post = projectCmsPost(read.document, {
      now: new Date("2026-10-07T13:00:00Z"),
      assets: new Map(read.assets.map((asset) => [asset.id, asset])),
    })!;
    const html = await container.renderToString(PostPresentation, {
      request: new Request(`https://njpbs.org${post.path}`),
      props: {
        entry: { id: post.postId, collection: "cmsPosts", data: post },
        credits: post.credits,
        canonicalUrl: `https://njpbs.org${post.path}`,
      },
    });
    expect(html).toContain('data-block-type="prose"');
    expect(html).not.toContain("data-reader-text-size-picker");
  });

  it("leaves no picker in a CMS Page body", async () => {
    const f = fixture();
    const page = projectCmsPreviewContent(f.bytes, f.request, now).pages[0];
    const entry = { id: page.pageId, collection: "cmsPages" as const, data: page };
    expect(
      await container.renderToString(CmsPage, { request: new Request("https://njpbs.org/contact/"), props: { entry } }),
    ).not.toContain("data-reader-text-size-picker");
  });
});

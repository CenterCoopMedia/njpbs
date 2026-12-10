// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("astro:content", () => import("astro/content/config"));
import { pageMetadataFromDocument, pageMetadataSaveDocument } from "../../admin/src/lib/page-metadata";
import { editorFieldGroupsFor } from "../../packages/content-core/src/editor-admin";
import { isPublicPageId } from "../../packages/content-core/src/public-pages";
import { createPreviewSnapshot } from "../../functions/lib/preview-snapshot.js";
import { projectPublicPageDocument } from "../../functions/lib/public-content-projection.js";
import { createPublishedSnapshot } from "../../functions/lib/publish-snapshot.js";
import { collections } from "../src/content.config";
import { projectCmsPage } from "../src/lib/cms-page-projection";
import { projectPublishedPageRead } from "../src/lib/published-page-render";
import { customId, now, publishedPageRead } from "./fixtures/published-pages/fixtures";

describe("Standard Page hero background", () => {
  it("offers the fade setting only for pages with an article hero", () => {
    const hasFade = (pageId: string) =>
      editorFieldGroupsFor("page", pageId).some(({ fields }) =>
        fields.some(({ key }) => key === "heroBackgroundFaded"),
      );
    expect(hasFade(customId)).toBe(true);
    expect(hasFade("contact")).toBe(false);
    expect(hasFade("live")).toBe(false);
  });

  it.each([true, false])("keeps the saved fade setting %s in preview and publication", async (heroBackgroundFaded) => {
    if (!isPublicPageId(customId)) throw new Error("Invalid fixture Page ID");
    const read = publishedPageRead(customId);
    const publishedAt = "2026-10-12T11:00:00.000Z";
    const metadata = pageMetadataFromDocument(customId, {
      title: "State House Feed",
      heroBackgroundFaded,
    });
    const working = {
      ...pageMetadataSaveDocument(metadata),
      id: customId,
      slug: "state-house",
      template: "genericPage",
      status: "published",
      publiclyVisible: true,
      publishAt: publishedAt,
      blocks: read.page.blocks,
      version: 4,
    };
    expect(createPreviewSnapshot(customId, working)).toMatchObject({ heroBackgroundFaded });
    const published = createPublishedSnapshot({
      collection: "cmsPages",
      document: working,
      publishedAt,
      publishedBy: "editor",
    });
    expect(published.metadata).toMatchObject({ heroBackgroundFaded });
    const document = { ...working, published };
    const siteProjection = projectCmsPage(document, { mode: "published", now });
    const schema = collections.cmsPages.schema as { parse(data: unknown): unknown };
    expect(schema.parse(siteProjection)).toMatchObject({ heroBackgroundFaded });
    const projection = projectPublicPageDocument({ pageId: customId, document, assets: new Map(), now });
    if (!("page" in projection)) throw new Error("Expected a live Page projection");
    expect(projection.page).toMatchObject({ heroBackgroundFaded });
    const render = await projectPublishedPageRead(
      { ...read, page: projection.page },
      customId,
      read.sourceSeal.rendererSha,
      now,
    );
    expect(render.pages).toMatchObject([{ heroBackgroundFaded }]);
  });
});

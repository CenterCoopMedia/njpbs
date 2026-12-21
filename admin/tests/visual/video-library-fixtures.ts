import type { Page } from "@playwright/test";

export const VIDEO_LIBRARY_RECORD = {
  id: "asset-1",
  sourceId: "video-library",
  name: "County interview",
  description: "Synthetic video fixture.",
  originalName: "county-interview.mp4",
  mimeType: "video/mp4",
  kind: "video",
  sizeBytes: 10_485_760,
  preview: "download_only",
  license: "NJ PBS owned",
  credit: "Sample newsroom",
  tags: ["County"],
  rightsStatus: "pending",
  version: 1,
  uploadedBy: { name: "Sample editor" },
  createdAt: "2026-09-15T12:00:00.000Z",
  updatedAt: "2026-09-15T12:00:00.000Z",
};

export async function routeVideoLibraryFixture(page: Page, delay: number): Promise<void> {
  await page.route("**/cmsListSourceMedia", async route => {
    await new Promise(resolve => setTimeout(resolve, delay));
    await route.fulfill({ json: {
      success: true, records: [VIDEO_LIBRARY_RECORD], nextCursor: null, hasMore: false, total: 1, posters: [],
    } });
  });
  await page.route("**/cmsListMediaSources", async route => {
    await new Promise(resolve => setTimeout(resolve, delay));
    await route.fulfill({ json: { success: true, sources: [{
      id: "video-library", label: "Video library", description: "Browse private staff videos.", mediaKind: "video",
      canBrowse: true, canUpload: true, canEditMetadata: true, canReplace: true, canRequestProduction: true, canDelete: true,
    }] } });
  });
  await page.route("**/cmsSourceMediaMetadataBatch", route => route.fulfill({ json: { batch: null } }));
  await page.route("**/cmsListMediaFavorites", route => route.fulfill({ json: { success: true, states: [] } }));
}

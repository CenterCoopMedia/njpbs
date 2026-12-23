import { expect, test, type Page } from "./fixtures";
import { openSpecimen } from "./capture";

// #1490 piece 12: at 62rem to 1200px the media library panels float over the results, and a card
// keyboard focus reaches under a panel paints above it. Upload no longer opens a panel (piece 11):
// it opens the upload dialog over the library.
const records = ["County interview", "Evening report", "Budget hearing", "Shore b-roll", "School board", "Port cranes"].map(
  (name, index) => ({
    id: `video-${index + 1}`, sourceId: "video-library", name, description: "Synthetic video fixture.",
    originalName: `video-${index + 1}.mp4`, mimeType: "video/mp4", kind: "video", sizeBytes: 10485760,
    preview: "download_only", license: "NJ PBS owned", credit: "Sample newsroom", tags: [], rightsStatus: "pending",
    version: 1, createdAt: null, updatedAt: null,
  }),
);

async function openVideoLibrary(page: Page) {
  await page.route("**/cmsListSourceMedia", (route) => route.fulfill({ json: {
    success: true, records, nextCursor: null, hasMore: false, total: records.length, posters: [],
  } }));
  await page.route("**/cmsListMediaFavorites", (route) => {
    const body = route.request().postDataJSON() as { refs: unknown[] };
    return route.fulfill({ json: { success: true, states: body.refs.map((ref) => ({ ref, favorite: false })) } });
  });
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/gallery.html?embed=video-library&presentation=text");
  await expect(page.getByRole("checkbox", { name: "Select County interview", exact: true })).toBeVisible();
}

test("1024px Upload on Videos opens the upload dialog over the library, inside the viewport", async ({ page }) => {
  await openVideoLibrary(page);
  await page.getByRole("button", { name: "Upload media", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Upload media", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Videos, images, PDFs and WAV audio. Each file goes to its own tab.")).toBeVisible();
  await expect(page.locator(".source-media-library-layout > .ui-inspector:not([hidden])")).toHaveCount(0);
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1024);
  expect(box.y + box.height).toBeLessThanOrEqual(768);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

test("1024px keyboard focus on a card under the details panel stays visible", async ({ page }) => {
  await openSpecimen(page, { id: "media-metadata", title: "Media metadata", width: 1024, presentation: "icons" });
  await page.setViewportSize({ width: 1024, height: 768 });
  const panel = page.locator(".media-library-layout > .ui-inspector:not([hidden])");
  await expect(panel).toBeVisible();
  // Staff can widen the panel to the inspector-max token; then it covers the third card's title.
  await panel.evaluate((element) => { element.style.width = "28rem"; });
  const card = page.getByRole("button", { name: /^NJ PBS brand guide, /, exact: false });
  const [cardBox, panelBox] = [(await card.boundingBox())!, (await panel.boundingBox())!];
  expect(cardBox.x + cardBox.width / 2).toBeGreaterThan(panelBox.x);
  await page.keyboard.press("Shift");
  await card.focus();
  await expect(card).toBeFocused();
  const onTop = await card.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(hit && element.closest(".media-tile")?.contains(hit));
  });
  expect(onTop).toBe(true);
});

test("the video list with every column fits its panel, and the selection bar leaves Review free (#832)", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("njpbs-admin:media-display:video", JSON.stringify({
    layout: "list", rightsOffByDefault: true,
    fields: { type: true, size: true, duration: true, rights: true, updated: true, tags: true, shootLocation: true, uploader: true },
  })));
  await openVideoLibrary(page);
  const header = page.locator(".media-row-header .media-row-track");
  // Under and over 90rem: the most columns never push the row's actions out of the list.
  for (const width of [1130, 1430, 1450, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await header.evaluate((track) => track.scrollWidth - track.clientWidth)).toBe(0);
    await expect(page.getByRole("columnheader", { name: "Where it was shot" })).toBeVisible({ visible: width >= 1450 });
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("checkbox", { name: "Select County interview", exact: true }).check();
  await page.getByRole("button", { name: "Edit selected", exact: true }).click();
  await page.getByRole("button", { name: "Where it was shot: Leave unchanged" }).click();
  await page.getByRole("menuitem", { name: "Set the same value" }).click();
  await page.getByRole("combobox", { name: "Where it was shot for all selected videos" }).fill("Studio 2");
  await page.getByRole("button", { name: "Review 1 changes" }).click();
  await expect(page.getByRole("dialog", { name: "Edit selected videos" })).toBeVisible();
});

import { expect, test, type Page } from "./fixtures";
import { openSpecimen } from "./capture";

// #1490 piece 12: at 62rem to 1200px the media library panels float over the results. The
// upload panel keeps its own top (no in-flow alignment margin), and a card keyboard focus reaches
// under a panel paints above it.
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

test("1024px upload panel floats at its own top, with no alignment margin", async ({ page }) => {
  await openVideoLibrary(page);
  await page.getByRole("button", { name: "Upload media", exact: true }).click();
  const panel = page.locator(".source-media-library-layout > .ui-inspector:not([hidden])");
  await expect(panel).toBeVisible();
  const placement = await panel.evaluate((element) => ({
    position: getComputedStyle(element).position,
    margin: getComputedStyle(element).marginBlockStart,
    top: Math.round(element.getBoundingClientRect().top),
    cssTop: Math.round(Number.parseFloat(getComputedStyle(element).top)),
  }));
  expect(placement).toEqual({ position: "fixed", margin: "0px", top: placement.cssTop, cssTop: placement.cssTop });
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

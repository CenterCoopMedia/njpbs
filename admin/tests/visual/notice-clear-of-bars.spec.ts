import { expect, test, type Page } from "./fixtures";
import { VIDEO_LIBRARY_RECORD } from "./video-library-fixtures";

// The notice shares the bottom of the screen with the selection bar. A failed favorites save
// keeps the selection and keeps its notice, so staff need both at once.
async function openWithFailedFavorites(page: Page, width: number, height: number, videos = 24) {
  await page.route("**/cmsListSourceMedia", route => route.fulfill({ json: {
    success: true, records: Array.from({ length: videos }, (_, index) => ({
      ...VIDEO_LIBRARY_RECORD, id: `video-${index + 1}`, name: `County interview ${index + 1}`,
    })), nextCursor: null, hasMore: false, total: videos, posters: [],
  } }));
  await page.route("**/cmsListMediaFavorites", route => route.fulfill({ json: { success: true, states: [] } }));
  await page.route("**/cmsSetMediaFavorites", route => route.fulfill({ status: 500, json: { error: "Synthetic failure" } }));
  await page.setViewportSize({ width, height });
  await page.goto("/gallery.html?embed=shell-video-library&presentation=text");
  const grid = page.getByRole("grid", { name: "Videos" });
  await expect(grid).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
  await grid.getByRole("checkbox").first().check();
  await expect(page.locator(".media-selection-bar")).toBeVisible();
  await page.locator(".media-selection-bar").getByRole("button", { name: "Add to favorites", exact: true }).click();
  await expect(page.locator(".success-notice[data-tone=error]")).toBeVisible();
}

const covered = (page: Page) => page.evaluate(() => {
  const notice = document.querySelector(".success-notice")!.getBoundingClientRect();
  const bar = document.querySelector(".media-selection-bar")!.getBoundingClientRect();
  return Math.min(notice.right, bar.right) - Math.max(notice.left, bar.left) > 0
    && Math.min(notice.bottom, bar.bottom) - Math.max(notice.top, bar.top) > 0;
});

const inViewport = (page: Page) => page.evaluate(() => {
  const box = document.querySelector(".success-notice")!.getBoundingClientRect();
  return box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth;
});

for (const [width, height] of [[390, 844], [1280, 800], [1440, 660], [1920, 1080]] as const) {
  test(`a notice leaves the selection bar usable at ${width}x${height}`, async ({ page }) => {
    await openWithFailedFavorites(page, width, height);
    await expect.poll(() => covered(page)).toBe(false);
    expect(await inViewport(page)).toBe(true);
    // The bar comes to rest at the end of the results, and the notice still clears it.
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => covered(page)).toBe(false);
    expect(await inViewport(page)).toBe(true);
    // Playwright refuses a click that another element would receive.
    await page.locator(".media-selection-bar").getByRole("button", { name: "Clear selection", exact: true }).click();
    await expect(page.locator(".media-selection-bar")).toBeHidden();
    const notice = page.locator(".success-notice");
    await expect.poll(async () => { const box = (await notice.boundingBox())!; return height - box.y - box.height; })
      .toBeLessThanOrEqual(16);
    await page.getByRole("region", { name: "Notifications" }).getByRole("button", { name: "Dismiss" }).click();
    await expect(notice).toBeHidden();
  });
}

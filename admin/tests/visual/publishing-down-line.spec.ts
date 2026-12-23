import { expect, test } from "./fixtures";
import { openSpecimen } from "./capture";
import { VIDEO_LIBRARY_RECORD } from "./video-library-fixtures";

// The line must not move the page (#2011): it takes space only after the end of a page, and from
// below in an editor.
for (const width of [1440, 390]) {
  for (const id of ["shell-home", "shell-editor"]) {
    test(`the publishing line moves nothing on ${id} at ${width}px`, async ({ page }) => {
      await openSpecimen(page, { id, title: "Home", width, presentation: "icons" }, { normalizeGeneratedIds: false });
      const send = (down: boolean) =>
        page.evaluate((value) => {
          const page = { since: Date.now() - 60_000, checkedAt: Date.now() };
          const status = value ? { failed: { home: page, listings: page } } : null;
          window.dispatchEvent(new CustomEvent("gallery-publishing-status", { detail: status }));
        }, down);
      const places = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".workspace-header, .workspace-tools button, #main-content h1, #main-content h2")].map(
            (element) => {
              const { x, y, width: wide } = element.getBoundingClientRect();
              return [Math.round(x), Math.round(y), Math.round(wide)];
            },
          ),
        );
      const line = page.locator(".publishing-down-line");
      const before = await places();
      const focused = page.locator(".workspace-tools button:visible:enabled").first();
      await focused.focus();

      await send(true);
      await expect(line).toBeVisible();
      expect(await places()).toEqual(before);
      await expect(focused).toBeFocused();
      const box = (await line.boundingBox())!;
      const viewport = page.viewportSize()!;
      expect(Math.round(box.y + box.height)).toBe(viewport.height);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

      // The end of the page stays reachable above the line.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const end = await page.locator(".workspace-body").evaluate((element) => element.getBoundingClientRect().bottom);
      expect(Math.round(end)).toBeLessThanOrEqual(Math.round((await line.boundingBox())!.y) + 1);
      await page.evaluate(() => window.scrollTo(0, 0));

      await send(false);
      await expect(line).toHaveCount(0);
      expect(await places()).toEqual(before);
    });
  }
}

test("a tall upload dock stays between the header and the publishing line", async ({ page }) => {
  await openSpecimen(page, { id: "shell-home", title: "Home", width: 390, presentation: "icons" }, { normalizeGeneratedIds: false });
  await page.evaluate(() => {
    const status = { failed: { home: { since: Date.now(), checkedAt: Date.now() } } };
    window.dispatchEvent(new CustomEvent("gallery-publishing-status", { detail: status }));
  });
  const line = page.locator(".publishing-down-line");
  await expect(line).toBeVisible();
  const dock = await page.evaluate(() => {
    const element = document.createElement("div");
    element.className = "shell-upload-dock";
    element.innerHTML = '<div style="flex: none; height: 3000px"></div>';
    document.body.append(element);
    const { top, bottom } = element.getBoundingClientRect();
    return { top, bottom };
  });
  const header = (await page.locator(".workspace-header").boundingBox())!;
  expect(dock.top).toBeGreaterThanOrEqual(header.y + header.height);
  expect(dock.bottom).toBeLessThanOrEqual((await line.boundingBox())!.y);
});

test("the selection bar in a short window stays between the page tools and the line", async ({ page }) => {
  const records = Array.from({ length: 24 }, (_, index) => ({
    ...VIDEO_LIBRARY_RECORD,
    id: `video-${index + 1}`,
    name: `County interview ${index + 1}`,
  }));
  await page.route("**/cmsListSourceMedia", (route) =>
    route.fulfill({ json: { success: true, records, nextCursor: null, hasMore: false, total: 24, posters: [] } }),
  );
  await page.route("**/cmsListMediaFavorites", (route) => route.fulfill({ json: { success: true, states: [] } }));
  await page.setViewportSize({ width: 390, height: 320 });
  await page.goto("/gallery.html?embed=shell-video-library&presentation=text&publishingDown=1");
  await page.getByRole("checkbox", { name: "Select County interview 1", exact: true }).check();
  const line = (await page.locator(".publishing-down-line").boundingBox())!;
  const bar = page.locator(".media-selection-bar");
  // Enough actions to reach the bar's height limit, whatever this account can do.
  await bar.evaluate((element) => {
    const rows = document.createElement("div");
    rows.style.cssText = "flex: 0 0 100%; height: 300px";
    element.append(rows);
  });
  await bar.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  await page.getByRole("button", { name: /^County interview 12, video/ }).scrollIntoViewIfNeeded();
  const box = (await bar.boundingBox())!;
  const chrome = (await page.locator(".workspace-chrome").boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(chrome.y + chrome.height);
  expect(box.y + box.height).toBeLessThanOrEqual(line.y);
});

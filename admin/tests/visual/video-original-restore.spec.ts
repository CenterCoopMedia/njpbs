import { expect, test } from "./fixtures";
import { openMediaRefinement } from "./media-refinement.fixture";

for (const width of [1280, 390]) {
  test(`archived original restore stays reachable in both video panes at ${width}px`, async ({ page }) => {
    const requests = await openMediaRefinement(page, width, "icons", { originalState: "archived" });
    const restore = page.getByRole("button", { name: "Restore original", exact: true });
    await expect(restore).toBeVisible();
    await expect(page.locator(".media-dialog-notices")).toContainText("up to 12 hours");
    const check = page.getByRole("button", { name: "Check original status", exact: true });
    await restore.focus();
    await restore.press("Enter");
    await expect(page.locator(".media-dialog-notices")).toContainText("Original restoring");
    await expect(restore).toHaveCount(0);
    await expect(check).toBeFocused();
    expect(requests.filter(endpoint => endpoint === "cmsSourceMediaOriginal")).toHaveLength(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.route("**/cmsSourceMediaOriginal", route => route.fulfill({ json: { success: true,
      original: { state: "restored", archiveTier: null, checkedAt: "2026-10-17T18:00:00Z" } } }));
    await check.click();
    await expect(page.locator(".media-dialog-notices")).toContainText("Original restored");
    await expect(check).toBeFocused();
    // At phone width Save is in the Details sheet, opened from the dock (#1490).
    const details = page.locator(".video-viewer-create").getByRole("button", { name: "Details", exact: true });
    if (await details.isVisible()) await details.click();
    const save = page.locator(".ui-action-group", { has: page.getByRole("heading", { name: "Save changes" }) })
      .getByRole("button", { name: "Save details", exact: true });
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeVisible();
    await expect(save).toBeInViewport();
  });
}

test("original status retry keeps its control in the phone transcript pane", async ({ page }) => {
  await openMediaRefinement(page, 390, "icons");
  await page.locator(".video-viewer-create").getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "File information", exact: true }).click();
  const check = page.getByRole("button", { name: "Check original status", exact: true });
  await expect(check).toBeEnabled();
  await page.route("**/cmsSourceMediaOriginal", route => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
  await check.click();
  const notice = page.locator(".media-dialog-notices");
  await expect(notice).toContainText("Original status could not be checked");
  // Closing the Details sheet leaves the notice in view over the player and the transcript.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Details and comments", exact: true })).toBeHidden();
  await page.route("**/cmsSourceMediaOriginal", route => route.fulfill({ json: { success: true,
    original: { state: "available", archiveTier: null, checkedAt: "2026-10-17T18:00:00Z" } } }));
  await notice.getByRole("button", { name: "Check original status", exact: true }).click();
  await expect(notice).toContainText("Original available");
  await expect(check).toBeFocused();
});

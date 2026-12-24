import { expect, test, expectSamePlace } from "./fixtures";
import { openSpecimen } from "./capture";

// A late usage list may not move the dialog's buttons, and published use offers no replacement.
for (const width of [1280, 390]) {
  test(`the replace dialog names the content before staff confirm at ${width}px`, async ({ page }) => {
    await openSpecimen(page, { id: "media-replace-file", title: "Replace an image file", width, presentation: "text" });
    await page.goto(`${page.url()}&delay=1000`);
    await page.locator('input[type="file"]').setInputFiles({ name: "new.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgo=", "base64") });
    const dialog = page.getByRole("dialog", { name: /^Confirm replacement of/ });
    await expect(dialog.getByText("Checking what uses this image…")).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Confirm replacement" });
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    await expect(confirm).toBeDisabled();
    await expect(cancel).toBeFocused();
    await page.evaluate(() => {
      const shifts: number[] = [];
      Object.assign(window, { replaceShifts: shifts });
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) shifts.push((entry as PerformanceEntry & { value: number }).value);
      }).observe({ type: "layout-shift" });
    });
    const before = [await dialog.boundingBox(), await confirm.boundingBox(), await cancel.boundingBox()];

    await expect(dialog.getByText(/Published content uses this image/)).toBeVisible();
    await expect(dialog.getByRole("link")).toHaveCount(4);
    await expect(confirm).toBeDisabled();
    await expect(cancel).toBeFocused();
    expectSamePlace([await dialog.boundingBox(), await confirm.boundingBox(), await cancel.boundingBox()], before);
    expect(await page.evaluate(() => (window as unknown as { replaceShifts: number[] }).replaceShifts)).toEqual([]);
    expect(before[0]!.x).toBeGreaterThanOrEqual(0);
    expect(before[0]!.x + before[0]!.width).toBeLessThanOrEqual(width);
  });
}

import { expect, test } from "./fixtures";
import { openSpecimen } from "./capture";

// At phone width the photo's Details open as a sheet over the photo (#1490).
for (const id of ["image-viewer", "media-favorites-viewer-image", "media-collections-viewer-image"]) {
  test(`${id} phone Details sheet closes with Escape from the sheet or the header and keeps the viewer and draft`, async ({ page }) => {
    await openSpecimen(page, { id, title: "Image details sheet", width: 390, presentation: "text" }, { normalizeGeneratedIds: false });
    const viewer = page.locator("dialog[open]").first();
    const opener = viewer.getByRole("button", { name: "Details", exact: true });
    const sheet = page.getByRole("dialog", { name: "Image details", exact: true });
    const stage = viewer.getByRole("region", { name: "Image viewing surface", exact: true });
    const name = sheet.getByRole("textbox", { name: "Title", exact: true });
    await expect(sheet).toBeHidden();
    await opener.click();
    await expect(sheet.getByRole("heading", { name: "Image details", exact: true })).toBeFocused();
    await expect(stage).toBeVisible();
    await name.fill("A sheet draft");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(viewer).toBeVisible();
    // From the viewer header, Escape closes the sheet first; the next Escape asks about the draft.
    await opener.click();
    await expect(name).toHaveValue("A sheet draft");
    // The sheet takes focus one frame after it opens. Only then can focus move to the viewer header.
    await expect(sheet.getByRole("heading", { name: "Image details", exact: true })).toBeFocused();
    await viewer.locator(".component-editor-dialog-header h2").first().focus();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  });
}

test("image-viewer phone Details sheet keeps Save pinned while the form scrolls", async ({ page }) => {
  await openSpecimen(page, { id: "image-viewer", title: "Image details sheet Save", width: 390, presentation: "text" }, { normalizeGeneratedIds: false });
  await page.setViewportSize({ width: 390, height: 640 });
  const viewer = page.locator("dialog[open]").first();
  await viewer.getByRole("button", { name: "Details", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Image details", exact: true });
  const body = sheet.locator(".ui-sheet-body");
  const save = sheet.locator(".media-image-inspector-footer").getByRole("button", { name: "Save details", exact: true });
  await sheet.getByRole("textbox", { name: "Title", exact: true }).fill("Pinned save draft");
  expect(await body.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  for (const top of [0, 100_000]) {
    await body.evaluate((element, value) => { element.scrollTop = value; }, top);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(save).toBeInViewport({ ratio: 1 });
    const hit = await save.evaluate(element => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
    expect(hit).toBe(true);
  }
});

test("image-viewer phone Save bar keeps its word beside the check and ends at the sheet's bottom edge", async ({ page }) => {
  await openSpecimen(page, { id: "image-viewer", title: "Image details sheet Save word", width: 390, presentation: "icons" }, { normalizeGeneratedIds: false });
  const viewer = page.locator("dialog[open]").first();
  await viewer.getByRole("button", { name: "Details", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Image details", exact: true });
  await sheet.getByRole("textbox", { name: "Title", exact: true }).fill("Pinned save draft");
  const footer = sheet.locator(".ui-inspector-footer");
  const save = footer.getByRole("button", { name: "Save details", exact: true });
  await expect(save.locator(".icon")).toBeVisible();
  const word = await save.getByText("Save details", { exact: true }).evaluate((element) => element.getBoundingClientRect().width);
  expect(word).toBeGreaterThan(40);
  const gap = await footer.evaluate((element) => element.closest(".ui-sheet-body")!.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom);
  expect(Math.abs(gap)).toBeLessThanOrEqual(1);
});

for (const width of [390, 1280]) {
  test(`image details at ${width}px put each category checkbox to the left of its label`, async ({ page }) => {
    await openSpecimen(page, { id: "image-viewer", title: "Image details categories", width, presentation: "text" }, { normalizeGeneratedIds: false });
    const boxes = page.getByRole("group", { name: "Category assignments" }).getByRole("checkbox");
    if (width === 390) await page.locator("dialog[open]").first().getByRole("button", { name: "Details", exact: true }).click();
    await expect(boxes.first()).toBeVisible();
    const rows = await boxes.evaluateAll((inputs) => inputs.map((input) => {
      const box = input.getBoundingClientRect();
      const label = input.nextElementSibling!.getBoundingClientRect();
      return { beside: box.right <= label.left, sameRow: box.top >= label.top && box.bottom <= label.bottom };
    }));
    for (const row of rows) expect(row).toEqual({ beside: true, sameRow: true });
  });
}

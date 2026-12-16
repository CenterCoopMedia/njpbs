import { expect, test } from "./fixtures";
import { openSpecimen } from "./capture";

// #1490 piece 9: one card menu for photos and videos, and Delete… opens one small dialog.
for (const width of [1280, 390]) {
  // The gallery's photos are station seeds, which no one deletes; the Audio library runs the same
  // library surface and card menu with an uploaded file.
  test(`card Delete… opens the delete dialog over the grid at ${width}px`, async ({ page }) => {
    await openSpecimen(page, { id: "audio-library", title: "Media delete dialog", width, presentation: "text" }, { normalizeGeneratedIds: false });
    // The first card that is an upload, so the editor may delete it.
    let name = "";
    let items: string[] = [];
    for (const open of await page.locator(".media-tile-open").all()) {
      name = (await open.innerText()).trim();
      await page.getByRole("button", { name: `More actions: ${name}` }).click();
      items = await page.getByRole("menu").getByRole("menuitem").allInnerTexts();
      if (items.includes("Delete…")) break;
      await page.keyboard.press("Escape");
    }
    expect(items[0]).toBe("Open");
    expect(items.at(-1)).toBe("Delete…");
    expect(items).toContain("Copy link");
    expect(items).not.toContain("Open full size");
    await page.getByRole("menuitem", { name: "Delete…" }).click();

    const dialog = page.getByRole("dialog", { name: `Delete “${name}”?` });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(dialog).toContainText("It moves to the audio recycle bin.");
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    // The viewer does not open behind it.
    await expect(page.getByRole("dialog", { name, exact: true })).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("dialog", { name, exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  });
}

test("Escape in the delete dialog over the photo viewer closes only the dialog", async ({ page }) => {
  await openSpecimen(page, { id: "image-viewer", title: "Viewer delete dialog", width: 1280, presentation: "text" }, { normalizeGeneratedIds: false });
  const viewer = page.locator("dialog[open]").first();
  const trigger = viewer.getByRole("region", { name: "Delete from library" }).getByRole("button", { name: "Delete…" });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: /^Delete “/ });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(viewer).toBeVisible();
  await expect(trigger).toBeFocused();
});

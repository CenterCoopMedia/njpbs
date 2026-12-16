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
    const name = sheet.getByRole("textbox", { name: "Name", exact: true });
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
    await viewer.locator(".component-editor-dialog-header h2").first().focus();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer.getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  });
}

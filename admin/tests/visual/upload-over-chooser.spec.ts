import { expect, test, type Page } from "./fixtures";
import { openSpecimen } from "./capture";

// The details pane becomes a modal sheet at the phone width, and the media chooser inside it is shown
// again over the sheet. The upload window that staff opened from the chooser belongs over both.
const onTop = (page: Page) =>
  page.locator(".upload-dialog").evaluate((dialog) => {
    const { left, top, width, height } = dialog.getBoundingClientRect();
    return dialog.contains(document.elementFromPoint(left + width / 2, top + Math.min(height, innerHeight - top) / 2));
  });

for (const [from, to] of [
  [1280, 390],
  [390, 1280],
]) {
  test(`the upload window stays over the media chooser from ${from}px to ${to}px`, async ({ page }) => {
    await openSpecimen(
      page,
      { id: "shell-post-mobile-draft", title: "Draft Post", width: from, presentation: "text" },
      { normalizeGeneratedIds: false },
    );
    await page.getByRole("button", { name: /^Edit image / }).click();
    await page
      .locator("#editor-details-selection-panel")
      .getByRole("button", { name: "Change image", exact: true })
      .click();
    const chooser = page.getByRole("dialog", { name: "Choose an image", exact: true });
    await chooser.getByRole("button", { name: /^Upload/ }).click();
    const upload = page.locator(".upload-dialog");
    await expect(upload).toBeVisible();
    const choose = upload.getByRole("button", { name: "Cancel", exact: true });
    await choose.focus();
    expect(await onTop(page)).toBe(true);
    for (const width of [to, from]) {
      await page.setViewportSize({ width, height: 900 });
      // The pane follows the width in the next render.
      const pane = page.locator(".editor-workspace-pane-details");
      await expect.poll(() => pane.evaluate((element) => element.matches(":modal"))).toBe(width === 390);
      expect(await onTop(page), `over the chooser at ${width}px`).toBe(true);
      await expect(choose).toBeFocused();
    }
  });
}

test("a problem report keeps its text when the details pane becomes a sheet", async ({ page }) => {
  await openSpecimen(
    page,
    { id: "shell-post-mobile-draft", title: "Draft Post", width: 1280, presentation: "text" },
    { normalizeGeneratedIds: false },
  );
  await page.getByRole("button", { name: "More document actions", exact: true }).click();
  await page.getByRole("button", { name: "Report a problem", exact: true }).click();
  const report = page.getByRole("dialog", { name: "Report a problem", exact: true });
  const text = report.getByRole("textbox").first();
  await text.fill("The picture is gone");
  await page.setViewportSize({ width: 390, height: 900 });
  // The pane opens as a sheet at the phone width and then closes, because nobody asked for it.
  await expect(page.locator(".editor-workspace-pane-details")).toBeHidden();
  await expect(text).toBeFocused();
  await expect(text).toHaveValue("The picture is gone");
});

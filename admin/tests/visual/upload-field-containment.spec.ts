import { expect, test, type Locator, type Page } from "./fixtures";
import { openSpecimen } from "./capture";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const image = { name: "auth-statehouse.jpg", mimeType: "image/jpeg",
  buffer: readFileSync(fileURLToPath(new URL("../../public/brand/auth-statehouse.jpg", import.meta.url))) };

// The image chooser fits narrow screens and large text, and using it inside a Post never
// submits the Post's native form. (Uploading moved out of the chooser into the shell's
// shared upload dialog; the chooser only offers the Upload button.)

async function expectChooserFits(page: Page, picker: Locator) {
  const width = page.viewportSize()!.width;
  const box = (await picker.boundingBox())!;
  expect(box.x, "the chooser starts inside the viewport").toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width, "the chooser ends inside the viewport").toBeLessThanOrEqual(width + 1);
  for (const selector of [
    ".component-editor-dialog-header",
    ".media-chooser-body > .media-chrome",
    ".media-chooser-result-line",
    ".media-chooser-grid",
    ".component-editor-dialog-footer",
  ]) {
    const container = picker.locator(selector);
    const geometry = await container.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
    expect(geometry.scroll, `${selector} stays within its available width`).toBeLessThanOrEqual(geometry.width + 1);
  }
  expect(await picker.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    // Only the filter and sort row scrolls sideways; its controls are reached by scrolling it.
    const scrolled = (control: Element) => {
      const row = control.closest('[aria-label="Filter and sort"], [aria-label="Filters"]');
      return !!row && element.contains(row) && /auto|scroll/.test(getComputedStyle(row).overflowX + getComputedStyle(row.parentElement!).overflowX);
    };
    return [...element.querySelectorAll("input, select, button")].filter(control => control.getClientRects().length && !scrolled(control)).every(control => {
      const rect = control.getBoundingClientRect();
      return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
    });
  }), "every control sits inside the chooser's width").toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
}

for (const [width, text] of [[1280, 100], [1920, 100], [390, 100], [320, 100], [390, 200], [320, 200]]) {
  test(`routed Post image chooser fits and preserves native save at ${width}px, ${text}% text`, async ({ page }) => {
    await openSpecimen(page, { id: "shell-post-mobile-draft", title: "Draft Post", width, presentation: "text" }, { normalizeGeneratedIds: false });
    const headline = page.getByRole("textbox", { name: "Headline", exact: true });
    await headline.fill("Retained chooser draft");
    const save = page.getByRole("button", { name: "Save draft", exact: true });
    await save.evaluate(button => {
      const form = (button as HTMLButtonElement).form!;
      form.dataset.chooserTestSubmissions = "0";
      form.addEventListener("submit", () => { form.dataset.chooserTestSubmissions = String(Number(form.dataset.chooserTestSubmissions) + 1); });
    });
    const submissions = () => save.evaluate(button => (button as HTMLButtonElement).form!.dataset.chooserTestSubmissions);
    await page.getByRole("button", { name: /^Edit image / }).click();
    await page.locator("#editor-details-selection-panel").getByRole("button", { name: "Change image", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Choose an image", exact: true });
    await expect(picker.locator(".media-chooser-grid .media-tile").first()).toBeVisible();
    await page.addStyleTag({ content: `html { font-size: ${text}%; }` });
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    await expectChooserFits(page, picker);
    const search = picker.getByRole("searchbox");
    await search.focus();
    await expect(search).toBeFocused();
    await expect(search).toBeInViewport({ ratio: 1 });
    await search.fill("Spotlight");
    await search.press("Enter");
    await expect(picker).toBeVisible();
    expect(await submissions()).toBe("0");
    await picker.locator(".media-chooser-grid").getByRole("button", { name: /^NJ Spotlight News, image,/ }).click();
    const use = picker.getByRole("button", { name: "Use this image", exact: true });
    await use.scrollIntoViewIfNeeded();
    await expect(use).toBeInViewport({ ratio: 1 });
    await use.click();
    await expect(picker).toBeHidden();
    expect(await submissions()).toBe("0");
    await expect(headline).toHaveValue("Retained chooser draft");
    await expect(page.getByText("Draft saved.", { exact: true })).toHaveCount(0);
    if (width < 780) await page.getByRole("button", { name: "Close details", exact: true }).click();
    await save.click();
    expect(await submissions()).toBe("1");
    await expect(page.locator(".success-notice").getByText("Draft saved.", { exact: true })).toBeVisible();
  });
}

test("standalone image chooser fits at the reported 320px and 200% text boundary", async ({ page }) => {
  await openSpecimen(page, { id: "media-picker", title: "Picker", width: 320, presentation: "icons" }, { normalizeGeneratedIds: false });
  await page.getByRole("button", { name: "Choose image", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose an image", exact: true });
  await expect(picker.locator(".media-chooser-grid .media-tile").first()).toBeVisible();
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
  await expectChooserFits(page, picker);
});

// Upload from the chooser opens the shell's shared upload dialog. Its fields fit narrow screens at
// large text, and Enter in one of them never submits the Post behind it.
for (const [width, text] of [[390, 200], [320, 200]]) {
  test(`shared upload dialog from the Post chooser fits and keeps Enter local at ${width}px, ${text}% text`, async ({ page }) => {
    await openSpecimen(page, { id: "shell-post-mobile-draft", title: "Draft Post", width, presentation: "text" }, { normalizeGeneratedIds: false });
    const headline = page.getByRole("textbox", { name: "Headline", exact: true });
    await headline.fill("Retained upload draft");
    const save = page.getByRole("button", { name: "Save draft", exact: true });
    await save.evaluate(button => {
      const form = (button as HTMLButtonElement).form!;
      form.dataset.uploadTestSubmissions = "0";
      form.addEventListener("submit", () => { form.dataset.uploadTestSubmissions = String(Number(form.dataset.uploadTestSubmissions) + 1); });
    });
    const submissions = () => save.evaluate(button => (button as HTMLButtonElement).form!.dataset.uploadTestSubmissions);
    await page.getByRole("button", { name: /^Edit image / }).click();
    await page.locator("#editor-details-selection-panel").getByRole("button", { name: "Change image", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Choose an image", exact: true });
    await picker.getByRole("button", { name: "Upload media", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Upload media", exact: true });
    await expect(dialog).toBeVisible();
    await dialog.locator('input[type="file"]').setInputFiles(image);
    await expect(dialog.getByRole("list", { name: "Files to upload" }).getByRole("listitem")).toHaveCount(1);
    await page.addStyleTag({ content: `html { font-size: ${text}%; }` });
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), "the dialog has no sideways scroll").toBe(true);
    expect(await dialog.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return [...element.querySelectorAll("input:not([type=file]), select, textarea")].filter(field => field.getClientRects().length).every(field => {
        const rect = field.getBoundingClientRect();
        return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
      });
    }), "every field sits inside the dialog's width").toBe(true);
    const field = dialog.getByRole("textbox").first();
    await field.focus();
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport({ ratio: 1 });
    expect(await field.evaluate(element => (element as HTMLInputElement).form === null), "the field is outside the Post form").toBe(true);
    await field.press("Enter");
    await expect(dialog).toBeVisible();
    expect(await submissions()).toBe("0");
    await expect(headline).toHaveValue("Retained upload draft");
  });
}

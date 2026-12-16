import { expect, test, type Locator, type Page } from "./fixtures";
import { openSpecimen } from "./capture";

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
    // A control inside a horizontal scroller (the filter and sort row) is reached by scrolling it.
    const scrolled = (control: Element) => {
      for (let node = control.parentElement; node && node !== element; node = node.parentElement)
        if (/auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
      return false;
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

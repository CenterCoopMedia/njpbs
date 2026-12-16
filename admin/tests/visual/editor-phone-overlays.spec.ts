import { expect, test, type Locator, type Page } from "./fixtures";
import { openSpecimen } from "./capture";

// The lead media path opens the "Choose lead media" chooser; image fields open the "Choose an image" picker.
const pickerName = (lead: boolean) => (lead ? 'Choose lead media' : 'Choose an image');
const cardSelector = (lead: boolean) => (lead ? '.media-chooser-grid .media-tile' : '.media-picker-card');

async function expectUsablePicker(root: Locator | Page, page: Page, width: number, lead = false) {
  const picker = root.getByRole('dialog', { name: pickerName(lead), exact: true });
  await expect(picker).toBeVisible();
  const card = picker.locator(cardSelector(lead)).filter({ hasText: 'Story image' });
  await expect(card).toBeVisible();
  // The card is not covered by editor chrome or another layer.
  expect(await card.evaluate(element => {
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  })).toBe(true);
  // At phone width the chooser fills the viewport without horizontal overflow.
  if (width < 780) {
    const box = (await picker.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    expect(await picker.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  }
  if (width === 1280) {
    // The modal layer sits above the editor chrome: the Preview button's point belongs to it.
    const point = await page.getByRole('button', { name: 'Preview', exact: true }).evaluate(element => {
      const box = element.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    const layer = lead ? picker : page.locator('.media-picker-overlay');
    expect(await layer.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)), point)).toBe(true);
  }
  return { picker, card };
}

/** Escape in the library search clears it, then leaves the field; the next Escape closes the chooser. */
async function escapeFromSearch(page: Page, picker: Locator) {
  const search = picker.getByRole('searchbox');
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search).not.toBeFocused();
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
}

/** In the chooser a card click selects and the footer button confirms; in the picker a card click chooses. */
async function chooseStoryImage(picker: Locator, lead = false) {
  if (!lead) {
    await picker.locator('.media-picker-card').filter({ hasText: 'Story image' }).click();
    return;
  }
  await picker.locator('.media-chooser-grid').getByRole('button', { name: /^Story image, image,/ }).click();
  await expect(picker.locator('.media-chooser-selected')).toHaveText('Selected: Story image');
  await picker.getByRole('button', { name: 'Use as lead media', exact: true }).click();
}

test('an open image picker retains search focus and DOM when Details changes modality', async ({ page }) => {
  await openSpecimen(page, { id: 'study-reference-post', title: 'Post', width: 390, presentation: 'icons' }, { normalizeGeneratedIds: false });
  const headline = page.getByRole('textbox', { name: 'Headline', exact: true });
  const draft = `${await headline.inputValue()} retained modal draft`;
  await headline.fill(draft);
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const opener = page.getByRole('button', { name: 'Choose lead media', exact: true });
  await opener.click();
  const picker = page.getByRole('dialog', { name: 'Choose lead media', exact: true });
  const search = picker.getByRole('searchbox');
  await search.fill('Draft search');
  await search.evaluate(element => { (window as any).__pickerSearch = element; });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(picker).toBeVisible();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('Draft search');
    expect(await search.evaluate(element => (window as any).__pickerSearch === element)).toBe(true);
    await page.keyboard.press('Tab');
    expect(await picker.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Shift+Tab'); await expect(search).toBeFocused();
  }
  await escapeFromSearch(page, picker); await expect(picker).toHaveCount(0);
  // Without an image, the lead media dialog stays open on its type choice; a second Escape closes it.
  await expect(page.getByRole('combobox', { name: 'Lead media type', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  await page.getByRole('button', { name: 'Close details', exact: true }).click();
  await expect(headline).toHaveValue(draft);
});

for (const width of [390, 1280]) {
for (const role of ['heroImage', 'heroBackgroundImage']) {
  test(`${width}px Post ${role} picker uses its modal layer and preserves the other image role`, async ({ page }) => {
    await openSpecimen(page, { id: 'study-reference-post', title: 'Post', width, presentation: 'icons' }, { normalizeGeneratedIds: false });
    const headline = page.getByRole('textbox', { name: 'Headline', exact: true });
    const edited = `${await headline.inputValue()} unsaved picker draft`;
    await headline.fill(edited);
    if (width === 390) await page.getByRole('button', { name: 'Details', exact: true }).click();
    const pane = page.locator('#editor-details-pane');
    const root = width === 390 ? pane : page;
    const selected = page.getByRole('textbox', { name: role === 'heroImage' ? 'Lead image' : 'Hero background image', exact: true, includeHidden: true });
    const other = role === 'heroImage' ? page.locator('#record-post-heroBackgroundImage') : page.getByRole('textbox', { name: 'Lead image', exact: true, includeHidden: true });
    const otherValue = await other.inputValue();
    // The lead image is chosen in the Lead media dialog; the header background stays in its sidebar row.
    const lead = role === 'heroImage';
    const leadDialog = page.getByRole('dialog', { name: 'Lead media', exact: true });
    const details = lead ? leadDialog : pane.locator(`[data-image-role="${role}"]`);
    const pickerRoot = lead ? page : root;
    let opener = lead ? pane.getByRole('button', { name: 'Choose lead media', exact: true }) : details.locator('summary');
    await opener.click();
    if (role === 'heroBackgroundImage') {
      opener = details.getByRole('button', { name: /Change.*background image/i });
      await opener.click();
    }
    const { picker } = await expectUsablePicker(pickerRoot, page, width, lead);
    await picker.getByRole('searchbox').fill('image');
    if (lead) await escapeFromSearch(page, picker);
    else await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(pane).toHaveAttribute('open');
    if (lead) await expect(leadDialog).toBeVisible();
    else await expect(opener).toBeFocused();
    await details.getByRole('button', { name: /(?:Choose|Change).*image/i }).click();
    await expectUsablePicker(pickerRoot, page, width, lead);
    await chooseStoryImage(picker, lead);
    await expect(picker).toHaveCount(0);
    await expect(selected).toHaveValue('Story image');
    await expect(other).toHaveValue(otherValue);
    await details.getByRole('button', { name: /Change.*image/i }).click();
    // The current image starts selected when the dialog reopens.
    const reopened = (await expectUsablePicker(pickerRoot, page, width, lead)).card;
    if (lead) await expect(reopened).toHaveAttribute('data-selected', 'true');
    else await expect(reopened).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    if (lead) {
      await expect(picker).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(leadDialog).toBeHidden();
    }
    await page.getByRole('button', { name: 'Close details', exact: true }).click();
    await expect(headline).toHaveValue(edited);
  });
}

test(`${width}px Home hero artwork picker uses its modal layer with the same canonical field`, async ({ page }) => {
  await openSpecimen(page, { id: 'study-reference-page', title: 'Page', width, presentation: 'icons' }, { normalizeGeneratedIds: false });
  await page.getByRole('button', { name: 'Edit Home hero', exact: true }).click();
  const pane = page.locator('#editor-details-pane');
  await pane.getByRole('combobox', { name: 'Selection', exact: true }).selectOption('manual');
  await pane.getByRole('button', { name: 'Add a story with a URL', exact: true }).click();
  const image = pane.getByRole('textbox', { name: 'Story image', exact: true });
  await image.evaluate(element => { (window as any).__heroImageField = element; });
  await pane.getByRole('button', { name: /Choose story image/i }).click();
  const { picker } = await expectUsablePicker(width === 390 ? pane : page, page, width);
  await chooseStoryImage(picker);
  await expect(picker).toHaveCount(0);
  await expect(image).toHaveValue('Story image');
  expect(await image.evaluate(element => (window as any).__heroImageField === element)).toBe(true);
  await page.getByRole('button', { name: 'Close details', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Home hero', exact: true }).click();
  await expect(image).toHaveValue('Story image');
  expect(await image.evaluate(element => (window as any).__heroImageField === element)).toBe(true);
});
}

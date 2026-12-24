import { test, expect, expectSamePlace } from "./fixtures";

const watchShifts = () => {
  const store = window as unknown as { shifts: number };
  store.shifts = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[])
      if (!entry.hadRecentInput) store.shifts += entry.value;
  }).observe({ type: "layout-shift", buffered: true });
};
const shifts = () => (window as unknown as { shifts: number }).shifts;
const address = (result: string, delay = 600) => `/gallery.html?embed=shell-home&yourWork=${result}&delay=${delay}`;
const noOverflow = () => document.documentElement.scrollWidth <= innerWidth;

for (const width of [1440, 1280, 768, 390, 320]) {
  test(`Your work loads into its own space at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(watchShifts);
    await page.goto(address("full"));
    const work = page.getByRole("region", { name: "Your work" });
    const below = page.getByRole("heading", { name: "The whole newsroom" });
    await expect(work.getByRole("status")).toHaveText("Loading your work");
    const waiting = (await below.boundingBox())!.y;
    await expect(work.getByRole("listitem")).toHaveCount(12);
    expect(await page.evaluate(noOverflow)).toBe(true);
    if (width > 1000) {
      expectSamePlace((await below.boundingBox())!.y, waiting);
      expect(await page.evaluate(shifts)).toBeLessThan(0.01);
    }

    // On a phone long titles wrap, so the second visit is the one that knows the height.
    await page.reload();
    await expect(work.getByRole("status")).toHaveText("Loading your work");
    const again = (await below.boundingBox())!.y;
    await expect(work.getByRole("listitem")).toHaveCount(12);
    expectSamePlace((await below.boundingBox())!.y, again);
    expect(await page.evaluate(shifts)).toBeLessThan(0.01);
  });
}

for (const width of [1280, 390]) {
  test(`a person with nothing sees one line and nothing moves at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(watchShifts);
    await page.goto(address("none"));
    const work = page.getByRole("region", { name: "Your work" });
    const line = work.getByText("Your uploads, drafts and published stories will show here.");
    await expect(line).toBeVisible();
    await expect(work.getByRole("group")).toHaveCount(0);
    expect(await page.evaluate(shifts)).toBeLessThan(0.01);
    // The next visit knows that there is nothing, so it keeps no empty space.
    await page.reload();
    await expect(line).toBeVisible();
    expect((await work.boundingBox())!.height).toBeLessThan(100);
    expect(await page.evaluate(shifts)).toBeLessThan(0.01);
  });
}

for (const width of [1440, 390, 320]) {
  test(`the other stories that are not live open in the card at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(watchShifts);
    await page.goto(address("stuck"));
    const work = page.getByRole("region", { name: "Your work" });
    const card = work.getByRole("group", { name: "Published lately" });
    const below = page.getByRole("heading", { name: "The whole newsroom" });
    await expect(card.getByRole("listitem")).toHaveCount(4);
    // On a phone long titles wrap, so the second visit is the one that knows the height.
    await page.reload();
    await expect(work.getByRole("status")).toHaveText("Loading your work");
    const waiting = (await below.boundingBox())!.y;
    const more = card.getByRole("button", { name: "4 more not live" });
    await expect(more).toBeVisible();
    expectSamePlace((await below.boundingBox())!.y, waiting);
    expect(await page.evaluate(shifts)).toBeLessThan(0.01);

    // Measured from the card, because focus can scroll the page.
    const inCard = async (button: typeof more) => (await button.boundingBox())!.y - (await card.boundingBox())!.y;
    const place = await inCard(more);
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(card.getByRole("listitem")).toHaveCount(8);
    const fewer = card.getByRole("button", { name: "Show fewer" });
    await expect(fewer).toBeFocused();
    expectSamePlace(await inCard(fewer), place);
    expect(await page.evaluate(noOverflow)).toBe(true);
    await page.keyboard.press("Enter");
    await expect(card.getByRole("listitem")).toHaveCount(4);
  });
}

test("one group can fail alone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(address("files", 0));
  const work = page.getByRole("region", { name: "Your work" });
  await expect(work.getByRole("group", { name: "Uploads and transcripts" })).toContainText("This list could not be loaded.");
  await expect(work.getByRole("listitem")).toHaveCount(8);
});

test("every link is reached in order by keyboard, with a visible focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(address("full", 0));
  const work = page.getByRole("region", { name: "Your work" });
  await expect(work.getByRole("listitem")).toHaveCount(12);
  const links = work.getByRole("link");
  const count = await links.count();
  await links.first().focus();
  for (let index = 0; index < count; index += 1) {
    const link = links.nth(index);
    await expect(link).toBeFocused();
    const outline = await link.evaluate((element) => getComputedStyle(element).outlineStyle);
    if (index > 0) expect(outline, `link ${index}`).not.toBe("none");
    await page.keyboard.press("Tab");
  }
  await expect(work.locator(":focus")).toHaveCount(0);
  // Names tell rows with the same action apart.
  const names = await links.evaluateAll((all) => all.map((link) => link.getAttribute("aria-label") ?? link.textContent));
  expect(new Set(names).size).toBe(names.length);
});

import { expect, test } from "./fixtures";

// Publish activity names what was published (#1731). A phone shows the whole row: once, the title and
// the time stood out of sight to the right and only "Completed" was left.
const URL = "/gallery.html?embed=browsing-family-shell&family=queue";

for (const width of [390, 1440]) {
  test(`shows the whole row at ${width}px, with nothing to scroll sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(URL);
    const row = page.getByTestId("queue-item").first();
    for (const text of ["Volunteers clear the harbor path after the storm", "Story", "Completed", "Jordan Avery"]) {
      const box = (await row.getByText(text, { exact: true }).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    await expect(row.locator("time")).toBeInViewport({ ratio: 1 });
    const frame = page.locator(".publication-table-frame");
    expect(await frame.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    // Without the column heads, each value brings its own name for a screen reader.
    if (width === 390) await expect(row.getByRole("cell", { name: "Person: Jordan Avery" })).toBeVisible();
    if (width === 390) expect((await row.boundingBox())!.height).toBeLessThanOrEqual(140);
  });

  test(`moves no row when the titles and names arrive at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/gallery.html?embed=first-load-queue&delay=2500");
    const rows = page.getByTestId("queue-item");
    const heights = () => rows.evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height));
    await expect(rows.first().locator(".skeleton-text").first()).toBeVisible();
    const before = await heights();
    await expect(page.getByText("Deleted story").first()).toBeVisible();
    await expect(page.locator(".queue-table .skeleton-text")).toHaveCount(0);
    expect(before.length).toBeGreaterThan(4);
    expect(await heights()).toEqual(before);
  });

  test(`opens a row and its story with the keyboard at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(URL);
    const row = page.getByTestId("queue-item").first();
    const title = row.getByRole("link", { name: "Volunteers clear the harbor path after the storm" });
    await title.focus();
    await expect(title).toBeFocused();
    await expect(title).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Tab");
    const details = row.getByRole("button", { name: /^Details/ });
    await expect(details).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(details).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("cmsPosts/harbor-path")).toBeVisible();
  });
}

test("a long address stays on one line on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(URL);
  const person = page.getByTestId("queue-item").first().locator(".publication-person");
  const height = (await person.boundingBox())!.height;
  await person.evaluate((element) => {
    element.textContent = "a-very-long-address-of-a-person-without-a-name@department.example.org";
  });
  expect((await person.boundingBox())!.height).toBe(height);
});

test("a long title takes two lines on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(URL);
  const long = page.getByRole("link", { name: /^What the new water tests show/ });
  const short = page.getByRole("link", { name: "Homepage banner" });
  expect(Math.round((await long.boundingBox())!.height)).toBe(40);
  expect(Math.round((await short.boundingBox())!.height)).toBe(24);
});

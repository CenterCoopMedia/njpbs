import { expect, test } from "./fixtures";
import { openSpecimen } from "./capture";
import { assertControlDesign } from "./control-contract";

for (const width of [320, 1280]) {
  test(`page identity and actions stay together at ${width}px`, async ({ page }) => {
    await openSpecimen(page, { id: "page-directory", title: "Site pages", width, presentation: "text" });
    const table = page.getByRole("table", { name: "Live site pages" });
    const home = page
      .getByRole("row")
      .filter({ has: page.getByRole("link", { name: "Edit page draft: Home", exact: true }) });
    const tableBox = (await table.boundingBox())!;
    const rowBox = (await home.boundingBox())!;
    expect(rowBox.width).toBeGreaterThanOrEqual(tableBox.width - 2);
    // The shared study row keeps one primary link and always-rendered overflow;
    // quiet inline commands need not be visible at narrow widths or at rest.
    const more = home.getByRole("button", { name: "Home actions", exact: true });
    const box = (await more.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    if (width <= 1100) {
      // The row hides Details at this width; the row menu offers it instead.
      await more.click();
      await page
        .getByRole("menu", { name: "Home actions", exact: true })
        .getByRole("menuitem", { name: "Show details", exact: true })
        .click();
    } else {
      // Inline row actions are revealed by hover or focus, as for a keyboard user.
      const toggle = home.getByRole("button", { name: "Show details for Home", exact: true });
      await toggle.focus();
      await toggle.press("Enter");
    }
    const details = page.getByRole("region", { name: "Home details" });
    await expect(details).toBeVisible();
    await page.getByRole("searchbox", { name: "Search pages" }).fill("donate");
    await expect(details).toBeHidden();
    await page.getByRole("searchbox", { name: "Search pages" }).fill("");
    await expect(details).toBeVisible();
    await assertControlDesign(page);
  });
}

// A phone shows two lines for a page: its name and actions, then its area and public state (#1731).
for (const width of [320, 390]) {
  test(`a page takes two short lines at ${width}px, with its area and state on the second`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/gallery.html?embed=shell-pages-list");
    const row = page
      .getByRole("row")
      .filter({ has: page.getByRole("link", { name: "Edit page draft: Home", exact: true }) });
    await expect(row).toBeVisible();
    const box = async (label: string) => (await row.locator(`td[data-label="${label}"]`).boundingBox())!;
    const [name, area, status] = [await box("Page"), await box("Area"), await box("Status")];
    expect(area.y).toBeGreaterThanOrEqual(name.y + name.height);
    // The two stand side by side, on one center line, inside the row.
    expect(status.x).toBeGreaterThanOrEqual(area.x + area.width);
    expect(Math.abs(status.y + status.height / 2 - (area.y + area.height / 2))).toBeLessThanOrEqual(1);
    expect(status.x + status.width).toBeLessThanOrEqual(width);
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(120);
    // The names of the two values are not on the screen, but a screen reader still has them.
    await expect(row.getByRole("cell", { name: "Area Station Home page" })).toBeVisible();
    await expect(row.getByRole("cell", { name: "Status Unknown" })).toBeVisible();
  });
}

test("a narrow list on a wide screen keeps the actions beside the title", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto("/gallery.html?embed=shell-pages-list");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: "Edit page draft: Home", exact: true }) });
  await expect(row).toBeVisible();
  // The rail can fold at this width, so the test sets the width of the list itself.
  await page.locator(".pages-directory").evaluate((element) => (element.style.maxWidth = "512px"));
  const box = async (label: string) => (await row.locator(`td[data-label="${label}"]`).boundingBox())!;
  const [name, actions, area, status] = [
    await box("Page"),
    await box("Actions"),
    await box("Area"),
    await box("Status"),
  ];
  expect(actions.x).toBeGreaterThanOrEqual(name.x + name.width);
  expect(actions.y).toBe(name.y);
  expect(area.y).toBeGreaterThanOrEqual(name.y + name.height);
  expect(status.x).toBeGreaterThanOrEqual(area.x + area.width);
});

for (const width of [320, 360, 390]) {
  test(`the label of a newer draft and its button stay inside the row at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/gallery.html?embed=shell-pages-list");
    const cell = page
      .getByRole("row")
      .filter({ has: page.getByRole("link", { name: "Edit page draft: Home", exact: true }) })
      .locator('td[data-label="Status"]');
    await expect(cell).toContainText("Unknown");
    // The sample pages have no newer draft, so the test puts the label's own markup in the cell.
    await cell.locator(".published-version-status").evaluate((element) => {
      element.innerHTML =
        '<span class="status-badge status-badge-success content-status-with-draft"><svg class="icon" width="16" height="16"></svg><span class="content-status-text">Site content live</span><button type="button" class="content-status-draft">+</button></span>';
    });
    const area = (await cell.boundingBox())!;
    const button = (await cell.locator(".content-status-draft").boundingBox())!;
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.x + button.width).toBeLessThanOrEqual(area.x + area.width);
  });
}

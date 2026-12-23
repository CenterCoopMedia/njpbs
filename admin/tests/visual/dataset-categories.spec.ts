import { expect, test } from "./fixtures";
import { answerPlugins, measureShift, RECORD_SHIFTS, release, wait } from "./plugin-fixtures";

// A click may open the section or add a row. Nothing may move after that, and the rows must fit the dialog.
for (const [width, height] of [[1440, 1000], [390, 844]]) {
  test(`dataset categories open, grow and shrink without a late jump at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(RECORD_SHIFTS);
    await answerPlugins(page);
    await page.route("**/cmsDatasets", async (route) => {
      await wait(900);
      const rows = ["Trade, transportation and utilities", "Private education and health services", "Government"];
      const dataset = { id: "nj-electricity", title: "Jobs by industry", ownerUid: "x", ownerName: "Sample owner", version: 6, archived: false, state: "draft",
        workingRelease: { ...release("Public domain"), breakdowns: [{ title: "Jobs gained or lost by industry", rows: rows.map((label, index) => ({ label, value: 800 - index * 700 })) }] },
        workingReleaseId: "r1", approvedReleaseId: null, updatedAt: "2026-12-01T00:00:00Z", updatedBy: "x", canEdit: true, canApprove: true };
      const { action } = route.request().postDataJSON() as { action: string };
      return route.fulfill({ json: { success: true, ...(action === "get" ? { dataset, useCount: 0, uses: [] } : { nextCursor: null, datasets: [dataset] }) } });
    });
    await page.goto("/gallery.html?embed=shell-plugins-datasets");
    await page.getByRole("button", { name: "Edit dataset" }).click();
    const shifts: Record<string, number> = {};
    // The first reading takes the movement of the click itself. The second must find none.
    const settle = async (step: string) => { await measureShift(page); await wait(400); shifts[step] = await measureShift(page); };
    await page.getByText("Categories (1 of 4 lists)").click();
    await expect(page.getByLabel("Category 2 name")).toHaveValue("Private education and health services");
    await settle("open");
    await page.getByRole("button", { name: "Add category", exact: true }).click();
    await expect(page.getByLabel("Category 4 name")).toBeVisible();
    await settle("add");
    await page.getByRole("button", { name: "Remove category 4" }).click();
    await expect(page.getByRole("button", { name: "Remove category 3" })).toBeFocused();
    await settle("remove");
    await page.getByRole("button", { name: "Add category list" }).click();
    await expect(page.getByRole("group", { name: "Category list 2 (1 of 24)" })).toBeVisible();
    await settle("add list");
    await page.getByRole("button", { name: "Remove category list 2" }).click();
    await expect(page.getByRole("button", { name: "Remove category list 1" })).toBeFocused();
    await settle("remove list");
    console.log(`LAYOUT_SHIFT dataset categories ${width} ${JSON.stringify(shifts)}`);
    for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
    const row = await page.locator(".dataset-category").first().evaluate((element) => [element.scrollWidth, element.clientWidth]);
    expect(row[0]).toBeLessThanOrEqual(row[1]);
  });
}

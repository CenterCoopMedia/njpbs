import { expect, test } from "./fixtures";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetTable, TOWN_CSV } from "../../../tests/fixtures/dataset-table.js";
import { answerPlugins, measureShift, RECORD_SHIFTS, wait } from "./plugin-fixtures";

const csv = (text: string) => ({ name: "towns.csv", mimeType: "text/csv", buffer: Buffer.from(text) });

// The yearly work: start the next release, choose the new file, then look at what changed. The result stands below the
// file field, so nothing that the person looks at may move.
for (const [width, height] of [[1440, 1000], [390, 844]]) {
  test(`a new file fills the next table release without a late jump at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(RECORD_SHIFTS);
    await answerPlugins(page);
    await page.route("**/cmsDatasets", async (route) => {
      await wait(900);
      const { action } = route.request().postDataJSON() as { action: string };
      const dataset = { id: "nj-electricity", title: "Tax by town", ownerUid: "x", ownerName: "Sample owner", version: 6, archived: false, state: "approved",
        kind: "table", workingRelease: datasetTable(), workingReleaseId: "r1", approvedReleaseId: "r1", updatedAt: "2026-12-01T00:00:00Z", updatedBy: "x", canEdit: true, canApprove: true };
      const answers: Record<string, object> = { get: { dataset, useCount: 0, uses: [] }, release: { release: datasetTable() } };
      return route.fulfill({ json: { success: true, ...(answers[action] ?? { nextCursor: null, datasets: [dataset] }) } });
    });
    await page.goto("/gallery.html?embed=shell-plugins-datasets");
    await page.getByRole("button", { name: "Edit dataset" }).click();
    await expect(page.getByLabel("Table title")).toHaveValue("Synthetic tax by town");
    await page.getByRole("button", { name: "Start next reporting release" }).click();
    await expect(page.getByText("The table has no rows.")).toBeAttached();
    const file = page.locator('input[type="file"][aria-label="Choose a CSV file"]');
    const choose = page.getByRole("button", { name: "Choose a CSV file", exact: true });
    await choose.evaluate((element) => element.scrollIntoView({ block: "center" }));
    const shifts: Record<string, number> = {};
    const top = async () => (await choose.boundingBox())!.y;
    const settle = async (step: string, before: number) => {
      expect(await top(), step).toBe(before);
      await measureShift(page);
      await wait(400);
      shifts[step] = await measureShift(page);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${step.replaceAll(" ", "-")}-${width}.png` });
    };
    let before = await top();
    await file.setInputFiles(csv(TOWN_CSV.replace("6047.98", "=1+1").replace("Absecon City", "<b>Absecon</b>")));
    await expect(page.getByText("Row 4, Municipality: A name cannot contain < or >.")).toBeVisible();
    await settle("refused file", before);
    before = await top();
    await file.setInputFiles(csv(TOWN_CSV.replace("6047.98", "6652.78").replace("Absecon City", "Absecon")));
    await expect(page.getByText("The table has 3 rows in 2 groups, and a total for New Jersey.")).toBeAttached();
    await settle("read file", before);
    const changes = page.getByRole("region", { name: "Compared with the last approved release" });
    await expect(changes.getByText("Renamed: Absecon City (Atlantic), code 0101, now Absecon (Atlantic), code 0101")).toBeAttached();
    await expect(changes.getByRole("cell", { name: "+10.0%" })).toBeAttached();
    await changes.scrollIntoViewIfNeeded();
    if (process.env.SHOT) await changes.screenshot({ path: `${process.env.SHOT}-changes-${width}.png` });
    console.log(`LAYOUT_SHIFT dataset table ${width} ${JSON.stringify(shifts)}`);
    for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
    expect(await page.evaluate(() => { const body = document.querySelector("dialog .component-editor-dialog-body")!; return body.scrollWidth - body.clientWidth; })).toBe(0);
  });
}

import { expect, test } from "./fixtures";
import { answerPlugins, measureShift, RECORD_SHIFTS, wait } from "./plugin-fixtures";

// The section reads the approved release after it opens, so the answer must not move the fields below it.
const release = (license: string) => ({ label: "Made-up electricity price", unit: "cents_kwh", value: 18.4, period: { start: "2026-09-01", end: "2026-09-30", label: "September 2026" }, geography: { level: "state", code: "NJ", label: "New Jersey" }, adjustment: "not_applicable", points: [{ period: "2026-09-01", value: 18.4 }], chartText: "Made-up numbers.", methodNote: "Made-up data.", comparators: [], source: { publisher: "Example agency", title: "Example", url: "https://example.test/rates" }, releasedOn: "2026-10-15", verifiedOn: "2026-10-16", changeKind: "new_release", changeNote: "", reuse: { display: "allowed", exports: license ? "allowed" : "unknown", evidence: "", note: "", license } });

for (const [width, height] of [[1440, 1000], [390, 844]]) {
  for (const license of ["Public domain", ""]) {
    test(`no layout shift in ${license ? "open" : "missing"} public downloads at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript(RECORD_SHIFTS);
      await answerPlugins(page);
      // Slow enough to measure the open section before the answer arrives.
      await page.route("**/cmsDatasets", async (route) => {
        const { action } = route.request().postDataJSON() as { action: string };
        await wait(900);
        const dataset = { id: "nj-electricity", title: "New Jersey electricity", ownerUid: "x", ownerName: "Sample owner", version: 3,
          archived: false, state: "approved", workingRelease: release(license), workingReleaseId: "r1", approvedReleaseId: "r1",
          updatedAt: "2026-12-01T00:00:00Z", updatedBy: "x", canEdit: true, canApprove: true };
        const answers: Record<string, object> = {
          get: { dataset, useCount: 0, uses: [] },
          release: { release: release(license) },
          releases: { releases: [], hasMore: false },
        };
        return route.fulfill({ json: { success: true, ...(answers[action] ?? { nextCursor: null, datasets: [dataset] }) } });
      });
      await page.goto("/gallery.html?embed=shell-plugins-publisher");
      await page.getByRole("link", { name: /NJ electricity/ }).click();
      await page.getByRole("link", { name: "New Jersey electricity" }).first().click();
      const section = page.getByText("Public downloads", { exact: true });
      await section.scrollIntoViewIfNeeded();
      await measureShift(page);

      await section.click();
      await expect(page.getByText("Checking the approved release…")).toBeVisible();
      // Opening the section moves the fields below it, as staff asked. Everything after that stays still.
      await measureShift(page);
      const copy = page.getByRole("button", { name: "Copy CSV address" });
      await expect(license ? copy : page.getByText(/^The latest approved release has no public download/)).toBeVisible();
      const shifts: Record<string, number> = { answer: await measureShift(page) };
      if (license) {
        await copy.click();
        await expect(page.getByText(/address copied|was not copied/)).toBeVisible();
        shifts.copy = await measureShift(page);
      }
      console.log(`LAYOUT_SHIFT dataset downloads ${width} ${JSON.stringify(shifts)}`);
      for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
    });
  }
}

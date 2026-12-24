import { expect, test } from "./fixtures";
import { answerPlugins, measureShift, RECORD_SHIFTS, release, wait } from "./plugin-fixtures";

// The list and the draft arrive after a click. Only the click itself may move the fields.
for (const [width, height] of [[1440, 1000], [390, 844]]) {
  test(`a discarded draft opens to read only, without a late jump at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(RECORD_SHIFTS);
    await answerPlugins(page);
    const calls: string[] = [];
    let state = "approved";
    await page.route("**/cmsDatasets", async (route) => {
      const { action } = route.request().postDataJSON() as { action: string };
      calls.push(action);
      await wait(900);
      const dataset = { id: "nj-electricity", title: "New Jersey electricity", ownerUid: "x", ownerName: "Sample owner", version: 6,
        archived: false, state, workingRelease: release("Public domain"), workingReleaseId: "r1", approvedReleaseId: "r1",
        discardedDraftCount: 2, updatedAt: "2026-12-01T00:00:00Z", updatedBy: "x", canEdit: true, canApprove: true };
      const answers: Record<string, object> = {
        get: { dataset, useCount: 0, uses: [] },
        discardedDrafts: { drafts: [
          { version: 5, label: "Average residential rate", period: "November 2026", discardedAt: "2026-12-22T15:00:00Z", discardedByName: "Sample Editor",
            reason: "The source table listed October. The agency moved the November figures to a new page, so this draft starts again." },
          { version: 3, label: "Average residential rate", period: "October 2026", discardedAt: "2026-12-02T15:00:00Z", discardedByName: "Sample Editor", reason: "" },
        ], nextBefore: null },
        releases: { hasMore: false, nextCursor: null, releases: [
          { id: "r1", label: "Average residential rate", period: { label: "September 2026" }, releasedOn: "2026-10-15", approvedRevision: 2,
            approvedAt: "2026-10-16T15:00:00Z", approvedByName: "Sample Publisher", changeNote: "The agency revised September." },
          { id: "r0", label: "Average residential rate", period: { label: "August 2026" }, releasedOn: "2026-09-15", approvedRevision: 1,
            approvedAt: "2026-09-16T15:00:00Z", approvedByName: "the example plugin", changeNote: "" },
        ] },
        discardedDraft: { title: "New Jersey electricity", release: { ...release("Public domain"), label: "November rates, started by mistake" } },
      };
      return route.fulfill({ json: { success: true, ...(answers[action] ?? { nextCursor: null, datasets: [dataset] }) } });
    });
    await page.goto("/gallery.html?embed=shell-plugins-datasets");
    await page.getByRole("button", { name: "Edit dataset" }).click();
    const open = page.getByRole("button", { name: "Discarded drafts" });
    await expect(open).toBeEnabled();
    await open.scrollIntoViewIfNeeded();
    await measureShift(page);

    await open.click();
    await expect(page.getByRole("list", { name: "Discarded drafts" })).toBeAttached();
    // The click may move the fields. Everything after that stays still.
    await measureShift(page);
    const list = page.getByRole("list", { name: "Discarded drafts" });
    await expect(list.getByText("Discarded Dec 22, 2026 by Sample Editor")).toBeVisible();
    const shifts: Record<string, number> = { list: await measureShift(page) };
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-list-${width}.png` });
    expect(await page.evaluate(() => document.querySelector("dialog")!.scrollWidth <= document.querySelector("dialog")!.clientWidth)).toBe(true);
    await list.getByRole("button", { name: "View this draft" }).first().click();
    await expect(page.getByText("The fields below show a discarded draft.", { exact: false }).last()).toBeVisible();
    await measureShift(page);
    await expect(page.getByLabel("Measure label")).toHaveValue("November rates, started by mistake");
    shifts.draft = await measureShift(page);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-draft-${width}.png` });
    await page.getByRole("button", { name: "Back to the current version" }).click();
    await page.getByRole("button", { name: "Correct a reporting release" }).click();
    await expect(page.getByText("Loading reporting releases…")).toBeVisible();
    await measureShift(page);
    const approval = page.getByText("Approved Oct 16, 2026 by Sample Publisher", { exact: false });
    await expect(approval).toBeVisible();
    await expect(approval).toContainText("The agency revised September.");
    shifts.releases = await measureShift(page);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-releases-${width}.png` });
    await expect(page.getByRole("button", { name: "Save draft" })).toHaveCount(0);
    state = "draft";
    await page.reload();
    await page.getByRole("button", { name: "Edit dataset" }).click();
    await page.getByRole("button", { name: "Discard draft" }).click();
    const reason = page.getByRole("textbox", { name: "Reason" });
    await expect(reason).toBeVisible();
    await measureShift(page);
    await reason.fill("The source table listed October.");
    await expect(page.getByRole("button", { name: "Confirm discard" })).toBeEnabled();
    shifts.discardReason = await measureShift(page);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-discard-${width}.png` });
    console.log(`LAYOUT_SHIFT discarded drafts ${width} ${JSON.stringify(shifts)}`);
    expect(calls).not.toContain("save");
    for (const [step, value] of Object.entries(shifts)) expect(value, step).toBe(0);
  });
}

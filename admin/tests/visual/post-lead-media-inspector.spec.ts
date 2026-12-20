import { expect, test } from "./fixtures";
import { join } from "node:path";

for (const width of [390, 1280]) {
  test(`lead video chooser shows no rights badge and a grey unusable video at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/cmsListSourceMedia", route => route.fulfill({ json: {
      success: true, records: [
        { id: "pending", sourceId: "video-library", name: "Rights pending", tags: [], rightsStatus: "pending", license: "owned", viewingCopy: { state: "ready", durationSeconds: 123 } },
        { id: "processing", sourceId: "video-library", name: "Still processing", tags: [], rightsStatus: "complete", license: "owned", viewingCopy: { state: "processing" } },
      ], posters: [], hasMore: false, nextCursor: null, total: 2,
    } }));
    await page.goto("/lead-media.html?kind=library-video&inspector=1");
    const change = page.getByRole("button", { name: "Change", exact: true });
    await expect(change).toHaveAccessibleDescription("Library video · The New Jersey boardwalk");
    await change.click();
    await page.getByRole("button", { name: "Choose a different video", exact: true }).click();
    const chooser = page.getByRole("dialog", { name: "Choose lead media", exact: true });
    const pending = chooser.locator(".media-tile", { hasText: "Rights pending" });
    await expect(pending).toBeVisible();
    await expect(pending.getByText("Needs review", { exact: true })).toHaveCount(0);
    const processing = chooser.locator(".media-tile", { hasText: "Still processing" });
    await expect(processing).toHaveAttribute("data-unavailable", "");
    await expect(processing.getByText(/Web copy still processing/).first()).toBeVisible();
    if (process.env.LEAD_RIGHTS_EVIDENCE) await chooser.screenshot({ path: join(process.env.LEAD_RIGHTS_EVIDENCE, `rights-${width}.png`) });
    expect(await chooser.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  });
}

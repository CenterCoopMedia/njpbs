import { expect, test } from "./fixtures";
import { freezeGallery } from "./capture";

// The column beside an image shows one part at a time, and a comment keeps two actions in view.
for (const width of [390, 1440]) {
  test(`image details show Details, Comments and Your review in turn and keep each draft at ${width}px`, async ({ page }) => {
    await freezeGallery(page, "image-viewer");
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/gallery.html?embed=image-viewer&presentation=icons&comments");
    const viewer = page.locator("dialog[open]").first();
    if (width === 390) await viewer.getByRole("button", { name: "Details", exact: true }).click();
    const parts = page.getByRole("tablist", { name: "Asset context" });
    await expect(parts.getByRole("tab", { name: "Comments (2)" })).toBeVisible();
    const title = page.getByRole("textbox", { name: "Title", exact: true });
    await title.fill("");
    await page.screenshot({ path: test.info().outputPath(`details-${width}.png`) });

    await parts.getByRole("tab", { name: "Comments (2)" }).click();
    await expect(title).toBeHidden();
    const thread = page.locator(".media-feedback-comment").first();
    await expect(thread.locator(".media-feedback-actions").first().getByRole("button")).toHaveCount(3);
    await expect(thread.getByRole("button", { name: "Reply to Alex Rivera" })).toBeVisible();
    await expect(thread.getByRole("button", { name: "Mark resolved" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`comments-${width}.png`) });
    const more = thread.getByRole("button", { name: "More actions for the comment by Alex Rivera" });
    await more.click();
    await expect(page.getByRole("menuitem")).toHaveText(["Assign", "Edit comment", "Delete comment"]);
    await page.screenshot({ path: test.info().outputPath(`comment-menu-${width}.png`) });
    await page.getByRole("menuitem", { name: "Delete comment" }).click();
    await page.getByRole("button", { name: "Keep comment" }).click();
    await expect(more).toBeFocused();
    await page.getByRole("button", { name: "Comment list actions" }).click();
    await expect(page.getByRole("menuitem", { name: /^Export CSV/ })).toBeVisible();
    await page.keyboard.press("Escape");

    await parts.getByRole("tab", { name: "Your review" }).click();
    await page.getByRole("textbox", { name: "Notes", exact: true }).fill("A private note.");
    await page.screenshot({ path: test.info().outputPath(`review-${width}.png`) });
    // A save that needs a detail opens Details at the field the browser points to.
    await page.getByRole("button", { name: "Save details", exact: true }).first().click();
    await expect(parts.getByRole("tab", { name: "Details" })).toHaveAttribute("aria-selected", "true");
    await expect(title).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}

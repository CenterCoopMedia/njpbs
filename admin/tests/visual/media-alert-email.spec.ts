import { expect, test } from "./fixtures";
import { freezeGallery } from "./capture";

for (const width of [390, 1440]) {
  test(`the kinds of alert email fit and answer the keyboard at ${width}px`, async ({ page }) => {
    const saved: unknown[] = [];
    await freezeGallery(page, "media-alert-email");
    await page.route(/cmsMutateMediaComment$/i, (route) => {
      saved.push((route.request().postDataJSON() as { alertEmailSkip?: unknown }).alertEmailSkip);
      return route.fulfill({ json: { success: true } });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/gallery.html?embed=media-alert-email&presentation=icons");
    const kinds = page.getByRole("group", { name: "Email me when a colleague", exact: true });
    await expect(kinds.getByRole("checkbox")).toHaveCount(5);
    await expect(kinds.getByRole("checkbox", { name: "Marks your thread resolved or open again" })).not.toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: test.info().outputPath(`kinds-${width}.png`) });
    const reply = kinds.getByRole("checkbox", { name: "Replies in your thread" });
    const place = await reply.boundingBox();
    await reply.focus();
    await page.keyboard.press("Space");
    await expect(reply).not.toBeChecked();
    await expect(reply).toBeFocused();
    await expect.poll(() => saved).toEqual([["reply", "resolved"]]);
    expect(await reply.boundingBox()).toEqual(place);
    // The kinds go with the email choice.
    await page.getByRole("checkbox", { name: "Email me about media alerts" }).uncheck();
    await expect(kinds).toBeHidden();
  });
}

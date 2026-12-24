import { test, expect } from "./fixtures";

const ADDRESS = "/gallery.html?embed=account-settings-email";

for (const width of [1440, 390, 320]) {
  test(`the email choice fits and moves nothing at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(ADDRESS);
    const group = page.getByRole("group", { name: "Email me about" });
    await expect(group.getByRole("radio")).toHaveCount(3);
    // The distance to the next panel does not depend on the scroll that a click can cause.
    const below = page.locator(".account-settings-panel:has(#staff-email-heading) + *");
    const distance = async () => (await below.boundingBox())!.y - (await group.boundingBox())!.y;
    const before = await distance();
    await group.getByRole("radio", { name: "Everything" }).check();
    expect(await distance()).toBeCloseTo(before, 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("the arrow keys change the choice, with a visible focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(ADDRESS);
  const group = page.getByRole("group", { name: "Email me about" });
  const first = group.getByRole("radio", { name: "Only what needs me" });
  await expect(first).toBeChecked();
  await first.focus();
  await page.keyboard.press("ArrowDown");
  const next = group.getByRole("radio", { name: "Everything" });
  await expect(next).toBeFocused();
  await expect(next).toBeChecked();
  const outline = await next.evaluate((input) => getComputedStyle(input.closest("label")!).outlineStyle);
  expect(outline).not.toBe("none");
});

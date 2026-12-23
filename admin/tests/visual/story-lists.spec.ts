import { expect, test } from "./fixtures";

test("story lists load without a shift and stay usable at phone and desktop widths", async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as unknown as { shift: number };
    state.shift = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[])
        if (!entry.hadRecentInput) state.shift += entry.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  for (const width of [390, 1280, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto("/story-lists.html?delay=300");
    await expect(page.getByRole("textbox", { name: "Name of the list", exact: true })).toHaveValue("The cost of clean water");
    expect(await page.evaluate(() => (window as unknown as { shift: number }).shift)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const rows = page.getByRole("list", { name: "Stories in this list", exact: true }).getByRole("listitem");
    await expect(rows).toHaveCount(6);
    // The three controls of a row stay on one line.
    const tops = await rows.first().getByRole("group").getByRole("button").evaluateAll((buttons) =>
      buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
    await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeInViewport();
  }
  const grip = page.getByRole("button", { name: "Reorder Why old pipes cost more every year", exact: true });
  await grip.focus();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("list", { name: "Stories in this list", exact: true }).getByRole("link").first()).toHaveText("Why old pipes cost more every year");
  await expect(grip).toBeFocused();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Published. Readers see this list on its live stories.", { exact: true }).last()).toBeVisible();
});

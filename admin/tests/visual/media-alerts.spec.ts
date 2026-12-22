import { test, expect } from "./fixtures";

// Shifts that follow a click within half a second do not count, the same as in the browser metric.
const watchShifts = () => {
  const store = window as unknown as { shifts: number };
  store.shifts = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[])
      if (!entry.hadRecentInput) store.shifts += entry.value;
  }).observe({ type: "layout-shift", buffered: true });
};
const shifts = () => (window as unknown as { shifts: number }).shifts;

for (const width of [1280, 390]) {
  test(`Home counts media alerts at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(watchShifts);
    await page.goto("/gallery.html?embed=shell-home&mediaAlerts=1");
    const link = page.getByRole("link", { name: "Media alerts (2)", exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/media/comments");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(shifts)).toBeLessThan(0.01);
  });

  test(`media alerts are read and cleared at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(watchShifts);
    await page.goto("/gallery.html?embed=browsing-family-shell&family=media&tab=comments&mediaAlerts=1");
    const alerts = page.getByRole("region", { name: "New for you" });
    await expect(alerts.getByRole("listitem")).toHaveCount(2);
    await expect(page.getByRole("region", { name: "Assigned comments" }).getByRole("listitem")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(shifts)).toBeLessThan(0.01);
    const clear = alerts.getByRole("button", { name: /^Clear: Riley Chen assigned you a comment/ });
    expect((await clear.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await clear.press("Enter");
    await expect(alerts.getByRole("listitem")).toHaveCount(1);
    await expect(alerts.getByRole("heading", { name: "New for you" })).toBeFocused();
    await alerts.getByRole("button", { name: "Clear all" }).press("Enter");
    await expect(alerts).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Assigned comments" })).toBeFocused();
  });
}

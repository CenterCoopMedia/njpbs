import { test, expect, expectSamePlace } from "./fixtures";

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

for (const width of [1920, 1280, 390]) {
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
    const assigned = page.getByRole("region", { name: "Assigned to you" });
    await expect(alerts.getByRole("listitem")).toHaveCount(6);
    await expect(assigned.getByRole("listitem")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(shifts)).toBeLessThan(0.01);
    const [alertsBox, assignedBox] = [(await alerts.boundingBox())!, (await assigned.boundingBox())!];
    if (width >= 1280) {
      expectSamePlace(assignedBox.y, alertsBox.y);
      const tops = await page.getByRole("heading", { level: 2 }).evaluateAll((headings) =>
        headings.map((heading) => heading.getBoundingClientRect().top));
      expectSamePlace(tops[0], tops[1]);
    }
    else expect(assignedBox.y).toBeGreaterThan(alertsBox.y + alertsBox.height);

    // The space between two comments is the standard one. Inside a comment it is 12 px, and 20 px in Loose.
    const spacing = () => assigned.getByRole("listitem").evaluateAll(([first, second]) => [
      second.getBoundingClientRect().top - first.getBoundingClientRect().bottom,
      parseFloat(getComputedStyle(first.closest(".layout-record") ?? first.querySelector(".layout-record")!).paddingTop),
    ]);
    const density = (value: string) => page.locator(".app-shell").evaluate((shell, next) => {
      (shell as HTMLElement).dataset.density = next;
    }, value);
    expect(await spacing()).toEqual([16, 12]);
    for (const [value, expected] of [["compact", [8, 12]], ["loose", [20, 20]], ["comfortable", [16, 12]]] as const) {
      await density(value);
      expect(await spacing(), value).toEqual(expected);
    }

    const clearMark = assigned.getByRole("button", { name: /^Clear the New mark: Riley Chen assigned you this/ });
    expect((await clearMark.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await clearMark.press("Enter");
    await expect(assigned.getByRole("button")).toHaveCount(0);
    await expect(assigned.getByRole("link").first()).toBeFocused();
    await expect(assigned.getByRole("listitem")).toHaveCount(2);

    await alerts.getByRole("button", { name: /^Clear: Riley Chen replied/ }).press("Enter");
    await expect(alerts.getByRole("listitem")).toHaveCount(5);
    await expect(alerts.getByRole("heading", { name: "New for you" })).toBeFocused();
    await alerts.getByRole("button", { name: "Clear all" }).press("Enter");
    await expect(alerts).toHaveCount(0);
    await expect(assigned).toBeFocused();
  });
}

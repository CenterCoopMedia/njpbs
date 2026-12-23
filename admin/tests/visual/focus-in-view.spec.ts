import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openSpecimen } from "./capture";
import { openMediaRefinement } from "./media-refinement.fixture";

// #1947, WCAG 2.4.11: a bar that stays in place must not cover the control that has focus.
// The check walks each screen with Tab, because each stop scrolls from where the last one ended.

/** Every Tab stop on the page that a sticky or fixed bar covers at the middle of the control. */
async function coveredStops(page: Page) {
  const covered: string[] = [];
  let stops = 0;
  for (; stops < 200; stops += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(async () => {
      // One frame for the scroll by the browser, one for ours, one to read the result.
      for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
      const control = document.activeElement;
      if (!control || control === document.body) return { end: true, name: "", bar: "" };
      // A video or a date field keeps the focus for several presses; only a return is the end.
      const last = document.querySelector('[data-focus-walk="last"]');
      const end = control !== last && control.hasAttribute("data-focus-walk");
      last?.setAttribute("data-focus-walk", "");
      control.setAttribute("data-focus-walk", "last");
      const box = control.getBoundingClientRect();
      const name = control.getAttribute("aria-label") ?? control.textContent?.trim().slice(0, 40) ?? "";
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!hit || control.contains(hit) || hit.closest('[role="tooltip"], [popover]')) return { end, name, bar: "" };
      for (let node: Element | null = hit; node && !node.contains(control); node = node.parentElement) {
        if (/^(sticky|fixed)$/.test(getComputedStyle(node).position)) return { end, name, bar: node.className };
      }
      return { end, name, bar: "" };
    });
    if (stop.end) break;
    if (stop.bar) covered.push(`${stop.name} under ${stop.bar}`);
  }
  return { covered, stops };
}

// Admin settings has the same fault with its save bar, but its gallery specimens do not show
// that bar. The unit test (tests/keep-focus-in-view.test.ts) states those positions.
for (const id of ["video-viewer-inspector", "media-collections-viewer-video", "media-favorites-viewer-video"]) {
  test(`${id} keeps the focused control clear of fixed bars`, async ({ page }) => {
    await openSpecimen(page, { id, title: id, width: 1440, presentation: "icons" }, { normalizeGeneratedIds: false });
    await page.setViewportSize({ width: 1440, height: 900 });
    const { covered, stops } = await coveredStops(page);
    expect(covered).toEqual([]);
    expect(stops).toBeGreaterThanOrEqual(10);
  });
}

test("the transcript on a phone keeps the focused control clear of the dock", async ({ page }) => {
  await openMediaRefinement(page, 390);
  await page.setViewportSize({ width: 390, height: 844 });
  const { covered, stops } = await coveredStops(page);
  expect(covered).toEqual([]);
  expect(stops).toBeGreaterThanOrEqual(10);
});

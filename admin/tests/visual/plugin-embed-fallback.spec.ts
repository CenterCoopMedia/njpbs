import { expect, test } from "./fixtures";
import { pluginEmbedFigure } from "../../../workers/src/plugin-embed-figure";
import { downloadableProjection } from "../../../tests/fixtures/dataset-download";

// The chart that Boardwalk draws when a plugin's own chart is away, in the sealed frame of a public page. The frame
// has a set height (packages/content-core/src/data-figure.css), so a reader must reach every value without a mouse.
const MONTHS = Array.from({ length: 18 }, (_, index) => ({
  period: new Date(Date.UTC(2025, 4 + index, 0)).toISOString().slice(0, 10), value: 3 + index / 10,
}));

for (const [width, height] of [[358, 416], [1232, 352]]) {
  test(`the values of the fallback chart are named and reached by keyboard at ${width}x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: Math.max(390, width + 48), height: 800 });
    const projection = downloadableProjection();
    projection.release.points = MONTHS;
    projection.release.value = MONTHS[MONTHS.length - 1].value;
    projection.release.period = { ...projection.release.period, end: MONTHS[MONTHS.length - 1].period };
    const address = "/plugin-embeds/data-hub/electricity-price/synthetic-rate/";
    await page.route(`**${address}`, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: pluginEmbedFigure(projection) }));
    await page.route("**/plugin-fallback-page", (route) => route.fulfill({ contentType: "text/html; charset=utf-8",
      body: `<!doctype html><button>Before</button><iframe title="Synthetic employment rate chart" sandbox src="${address}" width="${width}" height="${height}" style="border:0"></iframe>` }));
    await page.goto("/plugin-fallback-page");
    const frame = page.frameLocator('iframe[title="Synthetic employment rate chart"]');

    await expect(frame.getByRole("heading", { level: 1, name: "Synthetic employment rate" })).toBeVisible();
    const chart = frame.getByRole("img");
    await expect(chart).toHaveAccessibleName(`Synthetic employment rate chart ${projection.release.chartText}`);
    await expect(chart).toHaveAccessibleDescription(/Scale top: .*Scale bottom: /);

    // Tab reaches the disclosure first, Enter opens it, and the next Tab reaches the table's own region.
    await page.getByRole("button", { name: "Before" }).focus();
    const summary = frame.getByText("Values and dates", { exact: true });
    await page.keyboard.press("Tab");
    if (!(await summary.evaluate((item) => item === document.activeElement))) await page.keyboard.press("Tab");
    await expect(summary).toBeFocused();
    expect(await summary.evaluate((item) => getComputedStyle(item).outlineStyle)).toBe("solid");
    await page.keyboard.press("Enter");
    const table = frame.getByRole("table", { name: "Source values for Synthetic employment rate" });
    await expect(table).toBeVisible();
    await expect(table.getByRole("columnheader")).toHaveText(["Period", "Value"]);
    await expect(table.getByRole("rowheader")).toHaveCount(MONTHS.length);
    await page.keyboard.press("Tab");
    await expect(frame.getByRole("region", { name: "Synthetic employment rate source values" })).toBeFocused();

    // End scrolls the frame, so the last value is in its view.
    await page.keyboard.press("End");
    const last = table.getByRole("rowheader").last();
    await expect.poll(() => last.evaluate((cell) => {
      const { top, bottom } = cell.getBoundingClientRect();
      return top >= 0 && bottom <= window.innerHeight;
    })).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`plugin-fallback-${width}.png`) });
  });
}

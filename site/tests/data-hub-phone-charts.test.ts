// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window, type HTMLButtonElement } from "happy-dom";
import { afterEach, describe, expect, it } from "vitest";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";

const html = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/styles/data-hub.css", import.meta.url), "utf8");
const windows: Window[] = [];
afterEach(async () => {
  await Promise.all(windows.splice(0).map((win) => win.happyDOM.close()));
});
function read(source: string) {
  const win = new Window({ settings: { disableIframePageLoading: true } });
  windows.push(win);
  win.document.body.innerHTML = source;
  return win;
}

/** The Data Hub page after its own script has run. */
function hub(
  change?: (seed: {
    metrics: {
      id: string;
      value: number | null;
      metroCPI: { metroAnnualRate: number | null; monthlyMetro: { rate: number | null }[] };
    }[];
  }) => void,
) {
  const win = read(`<main class="data-hub">${html}</main>`);
  const data = win.document.querySelector("#source-data")!;
  if (change) {
    const seed = JSON.parse(data.textContent);
    change(seed);
    data.textContent = JSON.stringify(seed);
  }
  win.eval(win.document.querySelector("script:not([type])")!.textContent);
  return win;
}

/** Every view of the six figures: the wide chart, the view button, and the values a phone must show. */
const views: [string, string, string, string[]][] = [
  ["medianrent", "gross-rent-svg", "national", ["$1,885 ±$19", "$1,557 ±$4"]],
  ["medianrent", "gross-rent-svg", "regional", ["$1,885 ±$19", "$1,557 ±$4", "$1,704 ±$14", "$1,329 ±$13"]],
  ["inflationmetro", "metro-cpi-svg", "national", ["4.5%", "3.7%"]],
  ["inflationmetro", "metro-cpi-svg", "history", ["2.9%", "4.5%", "Jan", "Sep"]],
  ["familycare", "familycare-svg", "trend", ["−23,363", "Jan", "Oct"]],
  ["familycare", "familycare-svg", "categories", ["812,517", "669,673", "303,911"]],
  ["uninsured", "uninsured-svg", "national", ["7.7% ±0.3 pp", "8.4% ±0.1 pp"]],
  ["uninsured", "uninsured-svg", "ages", ["11.1% ±0.4 pp", "4.2% ±0.5 pp"]],
  ["snap", "snap-yoy-svg", "", ["-4.1%", "-5.0%", "-6.2%", "-6.0%", "-9.2%", "-8.8%", "-7.0%"]],
  ["graduation", "graduation-svg", "trend", ["0.0 pp", "+0.2 pp", "+0.4 pp", "+0.9 pp"]],
  ["graduation", "graduation-svg", "groups", ["91.8%", "88.9%", "82.4%"]],
];

describe("Data Hub charts on a phone", () => {
  it.each(views)("draws %s (%s, %s) a second time for a small screen", (id, wide, view, values) => {
    const win = hub();
    const card = win.document.querySelector(`#metric-${id}`)!;
    if (view)
      [...card.querySelectorAll("button[aria-pressed]")]
        .filter((button) => Object.values((button as HTMLButtonElement).dataset).includes(view))
        .forEach((button) => (button as HTMLButtonElement).click());
    const phone = card.querySelector(`.${wide} + .hub-phone-svg`)!;
    expect(card.querySelectorAll(".hub-phone-svg")).toHaveLength(1);
    expect(phone.querySelector("title")!.textContent).toBe(card.querySelector(`.${wide} title`)!.textContent);
    expect(phone.querySelector("desc")!.textContent).toBe(card.querySelector(`.${wide} desc`)!.textContent);
    for (const name of phone.getAttribute("aria-labelledby")!.split(" "))
      expect(win.document.querySelectorAll(`[id="${name}"]`)).toHaveLength(1);
    const labels = [...phone.querySelectorAll("text")];
    for (const value of values) expect(labels.map((label) => label.textContent)).toContain(value);
    const width = Number(phone.getAttribute("viewBox")!.split(" ")[2]);
    expect(width).toBe(400);
    for (const label of labels) {
      // At 360 px the chart is 328 px wide, so 16 units is about 13 px.
      expect(Number(label.getAttribute("font-size"))).toBeGreaterThanOrEqual(16);
      const length = label.textContent.length * Number(label.getAttribute("font-size")) * 0.6;
      const start =
        Number(label.getAttribute("x")) -
        { start: 0, middle: length / 2, end: length }[label.getAttribute("text-anchor") as "start"];
      expect(start, label.textContent).toBeGreaterThanOrEqual(-6);
      expect(start + length, label.textContent).toBeLessThanOrEqual(width + 6);
    }
  });

  const display = (source: string, width: number, ...selectors: string[]) => {
    const win = read(source);
    win.happyDOM.setViewport({ width, height: 800 });
    return selectors.map((selector) => win.getComputedStyle(win.document.querySelector(selector)!).display);
  };

  /** The phone labels of the inflation history after a change to its rates. */
  const historyLabels = (change: (months: { rate: number | null }[]) => void) => {
    const win = hub((seed) => {
      const metric = seed.metrics.find((row) => row.id === "inflationmetro")!;
      change(metric.metroCPI.monthlyMetro);
      metric.value = metric.metroCPI.metroAnnualRate = metric.metroCPI.monthlyMetro.at(-1)!.rate;
    });
    (win.document.querySelector('#metric-inflationmetro [data-metro-view="history"]') as HTMLButtonElement).click();
    return [...win.document.querySelectorAll('#metric-inflationmetro .hub-phone-svg text[font-size="19"]')].map(
      (text) => ({
        x: Number(text.getAttribute("x")),
        y: Number(text.getAttribute("y")),
        anchor: text.getAttribute("text-anchor"),
      }),
    );
  };

  it("keeps the last inflation rate inside the chart when it is the top of the scale", () => {
    const last = historyLabels((months) => (months.at(-1)!.rate = 6)).at(-1)!;
    expect(last.y).toBeGreaterThanOrEqual(0.8 * 19);
  });

  it.each([5.2, 24.9])("keeps the first and last inflation labels whole and apart at %s%%", (rate) => {
    // The first reported rate can stand anywhere from the start to one month before the end.
    for (let first = 0; first < 11; first++) {
      const labels = historyLabels((months) => {
        // A dataset release shows 12 months.
        months.unshift(...["2025-10", "2025-11", "2025-12"].map((month) => ({ ...months[0], month })));
        months.forEach((month, i) => (month.rate = i < first ? null : rate));
      });
      const width = `${rate}%`.length * 19 * 0.6;
      const [left, right] = labels.map(
        ({ x, anchor }) => x - { start: 0, middle: width / 2, end: width }[anchor as "end"],
      );
      expect(left, `first rate in month ${first}`).toBeGreaterThanOrEqual(0);
      expect(right, `first rate in month ${first}`).toBeGreaterThanOrEqual(left + width);
      expect(right + width).toBeLessThanOrEqual(400.01);
    }
  });

  it("shows one of the two drawings on the page and lets every table shrink", () => {
    // happy-dom does not apply container queries, so this reads the rules.
    const rules = css.slice(css.indexOf("/* These six figures"), css.indexOf(".data-hub .absence-grade {"));
    const [always, narrow] = rules.split("@container (max-width: 560px)");
    expect(always).toMatch(/\.hub-phone-svg \{\s*display: none/);
    expect(narrow).toMatch(/\.hub-phone-svg \{\s*display: block/);
    const hidden = narrow.match(/([^{}]*)\{\s*display: none/)![1];
    const win = hub();
    for (const [id, wide] of new Map(views.map(([id, wide]) => [id, wide]))) {
      expect(hidden).toContain(`.data-hub .${wide}`);
      expect(css).not.toMatch(new RegExp(`\\.${wide} \\{[^}]*min-width`));
      // Each chart and its table sit in a box that the query measures.
      const card = win.document.querySelector(`#metric-${id}`)!;
      for (const box of [card.querySelector(`.${wide}`)!, card.querySelector("table")!])
        expect(always).toContain(`.data-hub .${box.parentElement!.className}`);
    }
  });

  it("does the same in the embeds", async () => {
    const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
    for (const [id, wide] of new Map(views.map(([id, wide]) => [id, wide]))) {
      const source = pages.find((page) => page.id === id && !page.snapshot)!.html;
      expect(display(source, 390, `.${wide}`, ".hub-phone-svg"), id).toEqual(["none", "block"]);
      expect(display(source, 1200, `.${wide}`, ".hub-phone-svg"), id).toEqual(["block", "none"]);
    }
  });

  it("lets the other embed tables shrink on a phone", async () => {
    const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
    for (const id of [
      "housingpermits",
      "precipitation",
      "temperature",
      "voterregistration",
      ...views.map(([id]) => id),
    ]) {
      const win = read(pages.find((page) => page.id === id && !page.snapshot)!.html);
      win.happyDOM.setViewport({ width: 390, height: 800 });
      for (const table of win.document.querySelectorAll("table"))
        expect(win.getComputedStyle(table).minWidth, id).not.toMatch(/^[1-9]/);
      for (const cell of win.document.querySelectorAll("th, td"))
        expect(win.getComputedStyle(cell).display, `${id}: ${cell.textContent}`).not.toBe("none");
    }
  });
});

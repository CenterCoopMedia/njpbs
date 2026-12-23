// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease } from "../../packages/content-core/src/data-hub-releases";
import { hubWageProblem } from "../../packages/content-core/src/data-hub-wage";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import {
  defaultDataHubBlocks,
  isDefaultDataHubComposition,
} from "../../packages/content-core/src/data-hub-composition";
import { dataHubSectionHtml } from "../src/lib/data-hub-composition-render";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { hubReleaseBinding } from "../src/lib/data-hub-figure-binding";
import { electricityProjection } from "./fixtures/hub-electricity";
import { WAGE_RATES, wageProjection } from "./fixtures/hub-wage";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
// 04:59 UTC on Jan. 1 is still Dec. 31 in New Jersey.
const BEFORE = "2028-01-01T04:59:00Z";
const AFTER = "2028-01-01T05:00:00Z";

async function embed(path: string, hub: string, now: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/minimumwage/embed/${path}`),
    async (asset) => {
      const found = pages.find(
        (page) =>
          `/data/figures/${page.id}/embed/${page.snapshot ? `${page.snapshot}/` : ""}` === new URL(asset.url).pathname,
      );
      return new Response(found?.html, { status: found ? 200 : 404, headers: { "content-type": "text/html" } });
    },
    async () => new Response(hub),
    () => Date.parse(now),
  );
  return { status: response!.status, html: await response!.text() };
}
function mount(html: string, now: string) {
  const window = new Window({ url: "https://njpbs.org/data-hub/", settings: { disableIframePageLoading: true } });
  const downloads: Blob[] = [];
  Object.defineProperty(window.URL, "createObjectURL", {
    value: (blob: Blob) => {
      downloads.push(blob);
      return "blob:test";
    },
  });
  Object.defineProperty(window.URL, "revokeObjectURL", { value: () => {} });
  window.document.body.innerHTML = `<main class="data-hub">${html}</main>`;
  window.eval(`Date = class extends Date { constructor(...args) { super(...(args.length ? args : ["${now}"])); } };`);
  window.eval(html.match(/<script>([\s\S]*?)<\/script>/i)![1]);
  const click = (selector: string) => (window.document.querySelector(selector) as unknown as { click(): void }).click();
  const open = (view: string) => {
    click('#metric-minimumwage [data-open-figure="minimumwage"]');
    click(`input[name="figure-view"][value="${view}"]`);
  };
  return {
    card: () => window.document.querySelector("#metric-minimumwage")!.textContent!,
    preview(view: string) {
      open(view);
      return (window.document.querySelector("#figure-frame") as unknown as { srcdoc: string }).srcdoc;
    },
    async download(format: string) {
      open("chart");
      downloads.length = 0;
      click(`[data-export-format="${format}"]`);
      return downloads[0].text();
    },
    close: () => window.happyDOM.close(),
  };
}
const main = (html: string) => html.replace(/(fill|stroke)="[^"]*"/g, "").match(/<main>[\s\S]*<\/main>/)![0];

describe("Data Hub minimum wage from an approved dataset release", () => {
  // Staff can approve the announced rate with the current year or with the next one as the release's period.
  it.each([
    ["the year in force", 2027],
    ["the announced year", 2028],
  ])("keeps the announced rate from showing as current early when the period is %s", async (_name, year) => {
    const html = applyHubRelease(reader, wageProjection({}, { year }));
    for (const [now, value, period, count] of [
      [BEFORE, "$16.25", "Effective Jan. 1–Dec. 31, 2027", 8],
      [AFTER, "$17.50", "Effective Jan. 1–Dec. 31, 2028", 8],
    ] as const) {
      const page = mount(html, now);
      try {
        expect(page.card()).toContain(value);
        expect(page.card()).toContain(period);
        expect(page.card().includes("Announced for Jan. 1, 2028: $17.50/hr · not yet effective")).toBe(now === BEFORE);
        const json = JSON.parse(await page.download("json"));
        expect(`$${json.metric.value.toFixed(2)}`).toBe(value);
        const csv = (await page.download("csv")).trimEnd().split("\r\n");
        expect(csv).toHaveLength(count + 1);
        expect(csv[0]).toContain('"credit"');
        expect(csv.at(-1)).toContain('"Example <credit>"');
        expect(await page.download("svg")).toContain(value);
        for (const [path, view] of [
          ["", "chart"],
          ["?view=number", "number"],
          ["number/", "number"],
        ]) {
          const served = await embed(path, html, now);
          expect(served.status).toBe(200);
          expect(served.html).toContain(`<p class="value">${value}</p><p class="period">${period}</p>`);
          expect(served.html).not.toMatch(/<script|\$16\.48|\$15\.92/);
          // The Worker draws the same document as the page.
          expect(main(served.html)).toBe(main(page.preview(view)));
        }
      } finally {
        await page.close();
      }
    }
  });

  it("names both rates with their dates where no script updates the page", () => {
    const html = applyHubRelease(reader, wageProjection());
    expect(html).toContain("<td>$16.25 in 2027; $17.50 in 2028</td><td>Each rate starts on Jan. 1</td>");
    const finding = html.match(/<li data-latest-metric="minimumwage">[\s\S]*?<\/li>/)![0];
    expect(finding).toContain("Source released Oct 1, 2027");
    expect(finding).toContain("New Jersey’s minimum wage rises to $17.50 on Jan. 1, 2028</a>");
    expect(finding).toContain("The 2028 rate for most workers is up $1.25 from $16.25 in 2027.");
    expect(html).not.toMatch(/\$15\.92|\$16\.48/);
    // A page with a custom layout has its own table without JavaScript.
    const section = dataHubSectionHtml(html, { sectionId: "minimumwage", heading: "", introduction: "" }, 2);
    expect(section).toContain("<td>$16.25</td><td>Effective Jan. 1–Dec. 31, 2027</td>");
    expect(section).toContain("<td>$17.50</td><td>Effective Jan. 1–Dec. 31, 2028</td>");
  });

  it("keeps staff text in the CSV from running as a formula", async () => {
    const figure = wageProjection({
      chartText: "-1+1 note",
      source: { ...wageProjection().release.source, publisher: "=2+2 publisher" },
      reuse: { display: "allowed", exports: "allowed", note: "-3+3 credit", license: "+4 license" },
    });
    const page = mount(applyHubRelease(reader, figure), BEFORE);
    try {
      const csv = await page.download("csv");
      for (const text of ["-1+1 note", "=2+2 publisher", "-3+3 credit", "+4 license"]) {
        expect(csv).toContain(`"'${text}`);
        expect(csv).not.toContain(`"${text}`);
      }
    } finally {
      await page.close();
    }
  });

  it.each([
    ["no change", [...WAGE_RATES.slice(0, -1), [2028, 16.25]]],
    ["a lower rate", [...WAGE_RATES.slice(0, -1), [2028, 16]]],
    ["a rate above the $20 axis", [...WAGE_RATES.slice(0, -1), [2028, 21.5]]],
    ["three years only", WAGE_RATES.slice(-3)],
  ] as [string, [number, number][]][])("draws the same embed as the page for %s", async (_name, rates) => {
    const html = applyHubRelease(reader, wageProjection({}, { rates }));
    for (const now of [BEFORE, AFTER]) {
      const page = mount(html, now);
      try {
        expect(main((await embed("", html, now)).html)).toBe(main(page.preview("chart")));
      } finally {
        await page.close();
      }
    }
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const seed = (html: string) =>
      JSON.parse(
        html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1],
      ).metrics.filter((metric: { id: string }) => metric.id !== "minimumwage");
    const html = applyHubRelease(reader, wageProjection());
    expect(seed(html)).toEqual(seed(reader));
    for (const revision of ["2026-11-09", "2026-12-22", "2027-01-01"])
      expect((await embed(`?revision=${revision}`, html, AFTER)).html).toBe(
        pages.find((page) => page.id === "minimumwage" && page.snapshot === `${revision}/chart`)!.html,
      );
    expect((await embed("", reader, AFTER)).html).toContain('<p class="value">$16.48</p>');
  });

  it.each([
    ["another website", { source: { ...wageProjection().release.source, url: "https://example.org/" } }, "source.url"],
    ["a missing year", { points: wageProjection().release.points.filter((_, index) => index !== 3) }, "points"],
    [
      "a rate that starts in July",
      { points: [...wageProjection().release.points, { period: "2029-07-01", value: 18 }] },
      "points",
    ],
    [
      "a period that is not a calendar year",
      { period: { start: "2027-01-01", end: "2027-06-30", label: "2027" } },
      "period",
    ],
    ["an old period", { value: 15, period: { start: "2026-01-01", end: "2026-12-31", label: "2026" } }, "period"],
    ["two announced rates", { releasedOn: "2026-10-01" }, "points"],
    [
      "a rate typed in cents",
      { points: [...wageProjection().release.points.slice(0, -1), { period: "2028-01-01", value: 1750 }] },
      "points",
    ],
    ["a value from another year", { value: 17.5 }, "value"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    const figure = wageProjection(changes);
    expect(hubWageProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });

  it("shows an electricity release and a wage release together and removes both extra charts", () => {
    const figures = [electricityProjection(), wageProjection()];
    const page = {
      dataHubCompositionVersion: 1 as const,
      blocks: [
        ...defaultDataHubBlocks(),
        ...figures.map((figure, index) => ({
          id: `figure-${index}`,
          type: "data_figure" as const,
          order: 25 + index,
          visible: true,
          data: {
            datasetId: figure.datasetId,
            version: { mode: "latestApproved" as const },
            display: "expanded" as const,
          },
        })),
      ],
      datasetFigures: {
        figures: figures.map((figure, index) => ({
          blockId: `figure-${index}`,
          datasetId: figure.datasetId,
          releaseId: figure.releaseId,
          revision: 1,
          digest: figure.digest,
        })),
        releases: figures,
      },
    };
    const bound = hubReleaseBinding(page)!;
    expect(bound.projections).toEqual(figures);
    expect(isDefaultDataHubComposition(bound.blocks)).toBe(true);
    const html = bound.projections.reduce((current, figure) => applyHubRelease(current, figure), reader);
    expect(html).toContain("<td>31.25¢/kWh</td>");
    expect(html).toContain("<td>$16.25 in 2027; $17.50 in 2028</td>");
  });
});

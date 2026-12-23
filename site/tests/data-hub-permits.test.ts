// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { PERMITS_2027, permitsProjection } from "./fixtures/hub-permits";
import { jobsProjection } from "./fixtures/hub-jobs";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "housingpermits");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/housingpermits/embed/${path}`),
    async (asset) => {
      const found = pages.find(
        (page) =>
          `/data/figures/${page.id}/embed/${page.snapshot ? `${page.snapshot}/` : ""}` === new URL(asset.url).pathname,
      );
      return new Response(found?.html, { status: found ? 200 : 404, headers: { "content-type": "text/html" } });
    },
    async () => new Response(hub),
  );
  return { status: response!.status, html: await response!.text() };
}
function mount(html: string) {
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
  window.eval(html.match(/<script>([\s\S]*?)<\/script>/i)![1]);
  const click = (selector: string) => (window.document.querySelector(selector) as unknown as { click(): void }).click();
  const open = (view: string) => {
    click('#metric-housingpermits [data-open-figure="housingpermits"]');
    click(`input[name="figure-view"][value="${view}"]`);
  };
  return {
    click,
    text: (selector: string) => window.document.querySelector(selector)!.textContent!,
    count: (selector: string) => window.document.querySelectorAll(selector).length,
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
// Counts, dates and words that only the compiled record has.
const COMPILED = /22,?517|23,?695|1,?178|1,?990|2025|2026|September|Sep\b|SEP|nine|preliminary\./;
const title = (html: string) => html.match(/<title>([^<]*)/)![1];

describe("Data Hub housing permits from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...permitsProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(permitsProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, permitsProjection());
    expect(html).toContain(
      '<tr><th scope="row">New housing units permitted in 2028</th><td>11,150</td><td>January–May 2028 (year to date; monthly series)</td><td><a href="https://fred.stlouisfed.org/data/EXAMPLE">Example census office, Permit counts</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      // Related stories have their own dates.
      const card = page.text("#metric-housingpermits").split("Related reporting")[0];
      for (const text of [
        "New housing units permitted in 2028",
        "Jan.–May 2027 · 11,500 units",
        "−3.0%",
        "350 fewer units authorized in 2028, comparing the same five months.",
        "Latest month · May 2028",
        "Housing units authorized in May, 200 more than April 2028.",
        "January–May · unadjusted monthly units",
        "Monthly values can be revised.",
        "View all five months and compare with 2027",
        "Units with a permit <each month>.",
        "Example census office, Permit counts",
      ])
        expect(card).toContain(text);
      expect(page.text("#metric-housingpermits")).toContain("Example <credit>");
      expect(metric(html).insight).toBe(
        "Between January and May 2028, building permits authorized 350 fewer new housing units (−3.0%) than the same five months of 2027, based on matching monthly observations.",
      );
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(7);
      expect(csv[0]).toContain('"month","housing_units_2028","housing_units_2027",');
      expect(csv[0]).toMatch(/"method_note","credit"$/);
      expect(csv[1]).toContain('"2028-01","2050","2100"');
      expect(csv.at(-1)).toContain('"JAN_MAY_TOTAL","11150","11500"');
      const svg = await page.download("svg");
      for (const text of [
        "Same months in 2027: 11,500 authorized units; 2028 change: −3.04%.",
        "Example &lt;credit&gt;",
      ])
        expect(svg).toContain(text);
      const json = JSON.stringify(JSON.parse(await page.download("json")).metric);
      expect(json).toContain('"differenceFrom2027":-350');
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;");
      page.click("#metric-housingpermits [data-focus-metric]");
      const dialog = page.text("#v7-focus-dialog");
      expect(dialog).toContain("11,150");
      for (const text of [card, csv.join(), svg, json, file, dialog]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain("11,150");
        expect(served.html).not.toMatch(/<script/);
        expect(served.html).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
        expect(title(served.html)).toBe(title(page.preview(view)));
      }
    } finally {
      await page.close();
    }
  });

  const scaled = (rate: number, count = 5) => PERMITS_2027.slice(0, count).map((value) => Math.round(value * rate));
  it.each([
    ["more units", scaled(1.1), "1,150 more units authorized", "1,150 more new housing units (+10.0%) than the same"],
    ["the same number", scaled(1), "The same number of units authorized", "the same number of new housing units as"],
    ["a change that rounds to zero", [2100, 2200, 2300, 2400, 2499], "1 fewer units", "(0.0%)"],
    ["the same number as the month before", [2100, 2200, 2300, 2400, 2400], "the same number as April 2028", "fewer"],
    ["January only", scaled(0.9, 1), "210 fewer than January 2027", "In January 2028, building permits"],
    ["12 months", scaled(1.05, 12), "View all twelve months", "Between January and December 2028"],
    ["more than 4,000 units in a month", [2100, 2200, 9100, 2400, 2500], "6,800 more", "6,800 more"],
    ["the most units that Boardwalk accepts", [20000, 1, 2300, 2400, 2500], "more units", "(+136.5%)"],
  ] as [string, number[], string, string][])(
    "draws the same embed as the page for %s",
    async (_name, now, shown, insight) => {
      const html = applyHubRelease(reader, permitsProjection({}, { now }));
      const page = mount(html);
      try {
        const served = (await embed("", html)).html;
        expect(main(served)).toBe(main(page.preview("chart")));
        expect(main(served)).toContain(shown);
        expect(metric(html).insight).toContain(insight);
        expect(page.text("#metric-housingpermits") + main(served)).not.toMatch(/NaN|undefined|null|source review/);
        const bars = [...served.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="[\d.]+"/g)];
        expect(bars).toHaveLength(2 * (2 + 2 * now.length));
        // Two bars in each drawing are the color key above the chart.
        for (const [, y] of bars.filter(([, y]) => y !== "8.0")) expect(Number(y)).toBeGreaterThanOrEqual(35);
      } finally {
        await page.close();
      }
    },
  );

  it("names every second month in a narrow chart with more than nine months", async () => {
    const names = async (count: number) => {
      const html = (await embed("", applyHubRelease(reader, permitsProjection({}, { now: scaled(1, count) })))).html;
      const narrow = html.match(/<svg class="history-svg--mobile[\s\S]*?<\/svg>/)![0];
      return [...narrow.matchAll(/>([A-Z][a-z]{2})<\/text>/g)].map((match) => match[1]).join(" ");
    };
    expect(await names(9)).toBe("Jan Feb Mar Apr May Jun Jul Aug Sep");
    expect(await names(12)).toBe("Feb Apr Jun Aug Oct Dec");
  });

  it("keeps the embed colors of the built figure", async () => {
    const fills = (html: string) => [
      ...new Set([...html.matchAll(/<(?:rect|text|line) [^>]*(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1])),
    ];
    const served = (await embed("", applyHubRelease(reader, permitsProjection()))).html;
    expect(fills(served)).toEqual(fills((await embed("", reader)).html));
  });

  it("lists the next report from the release, or keeps a planned date until the source publishes", async () => {
    const rows = (html: string) =>
      seed(html).releaseCalendar.filter((row: { dataset: string }) => row.dataset === "housingpermits");
    expect(rows(applyHubRelease(reader, permitsProjection()))).toEqual([]);
    const planned = applyHubRelease(reader, permitsProjection({ nextReleaseOn: "2028-07-26" }));
    expect(rows(planned)).toMatchObject([
      { date: "2028-07-26", timeET: null, label: "Census June 2028 building permits", type: "confirmed" },
    ]);
    expect(metric(planned)).toMatchObject({ nextCheck: "2028-07-26", nextCheckLabel: "Next release" });
    const page = mount(planned);
    expect(page.text("#release-list")).toContain("June 2028 building permitsConfirmed next publication: Jul 26, 2028");
    await page.close();
    const early = applyHubRelease(reader, permitsProjection({ releasedOn: "2026-11-01" }));
    expect(rows(early)).toEqual(rows(reader));
    expect(metric(early).nextCheck).toBe(metric(reader).nextCheck);
    // The check for the annual totals stays until its own date.
    const later = applyHubRelease(reader, permitsProjection({ releasedOn: "2026-12-20", nextReleaseOn: "2027-01-26" }));
    expect(rows(later).map((row: { date: string }) => row.date)).toEqual(["2027-01-26", "2027-02-15"]);
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "housingpermits");
    const html = applyHubRelease(reader, permitsProjection());
    expect(others(html)).toEqual(others(reader));
    const dated = pages.filter((page) => page.id === "housingpermits" && page.snapshot?.endsWith("/chart"));
    expect(dated.length).toBeGreaterThan(0);
    for (const page of dated)
      expect((await embed(`?revision=${page.snapshot!.split("/")[0]}`, html)).html).toBe(page.html);
    expect((await embed("", reader)).html).toBe(
      pages.find((page) => page.id === "housingpermits" && !page.snapshot)!.html,
    );
  });

  it("can stand beside a jobs release", () => {
    const html = [jobsProjection(), permitsProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>+5,300 jobs</td>");
    expect(html).toContain("<td>11,150</td>");
  });
});

describe("Data Hub housing permits releases that Boardwalk refuses", () => {
  const release = permitsProjection().release;
  const changed = (index: number, change: object) => ({
    points: release.points.map((point, place) => (place === index ? { ...point, ...change } : point)),
  });
  const comparator = {
    label: "U.S.",
    unit: "number" as const,
    value: 600000,
    period: release.period,
    geography: { level: "nation" as const, code: "US", label: "United States" },
    adjustment: "not_seasonally_adjusted" as const,
    source: release.source,
    comparisonNote: "A different area.",
  };
  it.each([
    ["one month", { period: { ...release.period, start: "2028-05-01" } }, "period.start"],
    ["a period across two years", { period: { ...release.period, start: "2027-01-01" } }, "period.start"],
    ["part of a month", { period: { ...release.period, end: "2028-05-30" } }, "period.end"],
    ["a seasonally adjusted series", { adjustment: "seasonally_adjusted" }, "adjustment"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["no observations", { points: [] }, "points"],
    ["a history that starts in February", { points: release.points.slice(1) }, "points"],
    ["a month left out", { points: release.points.filter((_, index) => index !== 5) }, "points"],
    ["an older newest month", { points: release.points.slice(0, -1) }, "points"],
    ["a month without a number", changed(13, { value: null, missingReason: "Late" }), "points"],
    ["a month without a number a year before", changed(10, { value: null, missingReason: "Lost" }), "points"],
    ["a date inside a month", changed(0, { period: "2027-01-15" }), "points"],
    ["thousands of units", changed(13, { value: 2.3 }), "points"],
    ["zero units", changed(13, { value: 0 }), "points"],
    ["too many units", changed(13, { value: 20001 }), "points"],
    ["the newest month as the value", { value: 2350 }, "value"],
    ["a comparison", { comparators: [comparator] }, "comparators"],
    ["categories", { breakdowns: [{ title: "By type", rows: [{ label: "Homes", value: 3 }] }] }, "breakdowns"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    expect(hubReleaseProblem(permitsProjection(changes).release)).toMatch(new RegExp(`^${field}: `));
  });

  it("does not take the seasonally adjusted series for this figure", () => {
    const other = { ...release, source: { ...release.source, seriesId: "NJBPPRIVSA" } };
    expect(hubReleaseProblem(other)).toBeNull();
    expect(() => applyHubRelease(reader, { ...permitsProjection(), release: other })).toThrow("does not describe");
  });
});

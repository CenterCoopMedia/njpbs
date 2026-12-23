// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { MEAN_NORMALS, meanNormalRows, temperatureProjection } from "./fixtures/hub-temperature";
import { precipitationProjection } from "./fixtures/hub-precipitation";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "temperature");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/temperature/embed/${path}`),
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
    click('#metric-temperature [data-open-figure="temperature"]');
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
const COMPILED = /57\.3|55\.4|56\.1|2025|2026|October|Oct\b|OCT|\bten\b|Rutgers/;
const title = (html: string) => html.match(/<title>([^<]*)/)![1];

describe("Data Hub temperature from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...temperatureProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    const { release } = temperatureProjection();
    expect(hubReleaseProblem(release)).toBeNull();
    // Thirteen months are enough.
    expect(hubReleaseProblem({ ...release, points: release.points.slice(-13) })).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, temperatureProjection());
    expect(html).toContain(
      '<tr><th scope="row">Statewide average temperature</th><td>63.6°F</td><td>May 2028 statewide monthly mean</td><td><a href="https://climate.rutgers.edu/example">Example climate office, Monthly means</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      // Related stories have their own dates.
      const card = page.text("#metric-temperature").split("Related reporting")[0];
      for (const text of [
        "May 2028 statewide monthly mean",
        "May 2028 averaged 63.6°F statewide, 2.6°F above the 1991–2020 May normal of 61.0°F.",
        "Compared with May normal · 61.0°F",
        "+2.6°F",
        "Warmer than the matching 1991–2020 May normal.",
        "January–May 2028 · temperature departure from the matching 1991–2020 normal · °F",
        "Warmer than normal: February, May. Colder than normal: January, April. Equal to normal: March. May was 2.6°F above normal.",
        "No average for 2028 as a whole is shown.",
        "View all five months as a data table",
        "Mean of the whole state <each month>.",
        "Example climate office, Monthly means",
      ])
        expect(card).toContain(text);
      expect(page.text("#metric-temperature")).toContain("Example <credit>");
      expect(metric(html).comparisonsPublic.map((row: { value: string }) => row.value)).toEqual([
        "61.0°F",
        "+2.6°F",
        "60.8°F",
      ]);
      expect(metric(html).comparisonsPublic[2].detail).toBe("May 2028 was 2.8°F warmer than May 2027");
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(6);
      expect(csv[0]).toContain('"month","nj_mean_temperature_2028_f","normal_1991_2020_f","departure_from_normal_f",');
      expect(csv[0]).toMatch(/"method_note","credit"$/);
      expect(csv[1]).toContain('"2028-01","28.4","31.5","-3.1"');
      const svg = await page.download("svg");
      expect(svg).toContain("May 2028: 63.6°F; normal 61.0°F; departure +2.6°F");
      expect(svg).toContain("Example &lt;credit&gt;");
      const json = JSON.stringify(JSON.parse(await page.download("json")).metric);
      expect(json).toContain('"departure":2.6');
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;");
      page.click("#metric-temperature [data-focus-metric]");
      const dialog = page.text("#v7-focus-dialog");
      expect(dialog).toContain("63.6");
      for (const text of [card, csv.join(), svg, json, file, dialog]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain("63.6°F");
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

  const near = (change: number, count = 5) =>
    MEAN_NORMALS.slice(0, count).map((value) => Math.round((value + change) * 10) / 10);
  it.each([
    ["cold months", near(-1.5), "Colder than the matching 1991–2020 May normal.", "1.5°F below the 1991–2020 May"],
    ["the normal in every month", near(0), "Equal to the matching 1991–2020 May normal.", "equal to the 1991–2020 May"],
    ["January only", [33], "View the month as a data table", "January 2028 averaged 33.0°F statewide, 1.5°F above"],
    ["12 months", near(0.4, 12), "January–December 2028", "December 2028 averaged 36.9°F"],
    ["a month 9 degrees above normal", [40.5, 33.5, 41.5, 51, 61], "+12°F", "equal to"],
    ["the warmest month that Boardwalk accepts", [100, 33.5, 41.5, 51, 0.1], "+120°F", "60.9°F below"],
  ] as [string, number[], string, string][])(
    "draws the same embed as the page for %s",
    async (_name, now, shown, insight) => {
      const html = applyHubRelease(reader, temperatureProjection({}, { now }));
      const page = mount(html);
      try {
        const served = (await embed("", html)).html;
        expect(main(served)).toBe(main(page.preview("chart")));
        expect(main(served)).toContain(shown);
        expect(metric(html).insight).toContain(insight);
        expect(page.text("#metric-temperature") + main(served)).not.toMatch(/NaN|undefined|null|source review/);
        const bars = [...served.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)"/g)];
        expect(bars).toHaveLength(2 * now.length);
        // Every bar stays between the outer grid lines.
        for (const [, y, height] of bars) {
          expect(Number(y)).toBeGreaterThanOrEqual(30);
          expect(Number(y) + Number(height)).toBeLessThanOrEqual(294.1);
        }
      } finally {
        await page.close();
      }
    },
  );

  it("names every second month in a narrow chart with more than ten months", async () => {
    const names = async (count: number) => {
      const html = (await embed("", applyHubRelease(reader, temperatureProjection({}, { now: near(0.5, count) }))))
        .html;
      const narrow = html.match(/<svg class="history-svg--mobile[\s\S]*?<\/svg>/)![0];
      return [...narrow.matchAll(/>([A-Z][a-z]{2})<\/text>/g)].map((match) => match[1]).join(" ");
    };
    expect(await names(10)).toBe("Jan Feb Mar Apr May Jun Jul Aug Sep Oct");
    expect(await names(12)).toBe("Feb Apr Jun Aug Oct Dec");
  });

  it("keeps the embed colors of the built figure", async () => {
    const served = (await embed("", applyHubRelease(reader, temperatureProjection()))).html;
    const built = (await embed("", reader)).html;
    const colors = (html: string) =>
      [
        ...new Set([...html.matchAll(/<(?:rect|text|line) [^>]*(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1])),
      ].sort();
    expect(colors(served)).toEqual(colors(built));
    const fill = (html: string, month: string) =>
      new RegExp(`<title>${month}[^<]*</title><rect [^>]*fill="([^"]+)"`).exec(html)![1];
    expect(fill(served, "May 2028")).toBe(fill(built, "Aug 2026"));
    expect(fill(served, "Jan 2028")).toBe(fill(built, "Jan 2026"));
  });

  it("lists the next report from the release, or keeps a planned check until the source publishes", async () => {
    const rows = (html: string) =>
      seed(html).releaseCalendar.filter((row: { dataset: string }) => row.dataset === "temperature");
    expect(rows(applyHubRelease(reader, temperatureProjection()))).toEqual([]);
    const planned = applyHubRelease(reader, temperatureProjection({ nextReleaseOn: "2028-07-10" }));
    expect(rows(planned)).toMatchObject([
      { date: "2028-07-10", timeET: null, label: "June 2028 statewide average temperature", type: "confirmed" },
    ]);
    expect(metric(planned)).toMatchObject({ nextCheck: "2028-07-10", nextCheckLabel: "Next release" });
    const page = mount(planned);
    expect(page.text("#release-list")).toContain(
      "June 2028 statewide average temperatureConfirmed next publication: Jul 10, 2028",
    );
    await page.close();
    const early = applyHubRelease(reader, temperatureProjection({ releasedOn: "2026-11-20" }));
    expect(rows(early)).toEqual(rows(reader));
    expect(metric(early).nextCheck).toBe(metric(reader).nextCheck);
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "temperature");
    const html = applyHubRelease(reader, temperatureProjection());
    expect(others(html)).toEqual(others(reader));
    const dated = pages.filter((page) => page.id === "temperature" && page.snapshot?.endsWith("/chart"));
    expect(dated.length).toBeGreaterThan(0);
    for (const page of dated)
      expect((await embed(`?revision=${page.snapshot!.split("/")[0]}`, html)).html).toBe(page.html);
    expect((await embed("", reader)).html).toBe(
      pages.find((page) => page.id === "temperature" && !page.snapshot)!.html,
    );
  });

  it("can stand beside a precipitation release", () => {
    const html = [precipitationProjection(), temperatureProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>19.4 in.</td>");
    expect(html).toContain("<td>63.6°F</td>");
  });
});

describe("Data Hub temperature releases that Boardwalk refuses", () => {
  const release = temperatureProjection().release;
  const changed = (index: number, change: object) => ({
    points: release.points.map((point, place) => (place === index ? { ...point, ...change } : point)),
  });
  const normals = (rows: object[], title = release.breakdowns![0].title) => ({ breakdowns: [{ title, rows }] });
  const comparator = {
    label: "Normal",
    unit: "fahrenheit" as const,
    value: 61,
    period: release.period,
    geography: release.geography,
    adjustment: "not_applicable" as const,
    source: release.source,
    comparisonNote: "Thirty years.",
  };
  it.each([
    ["the year to date", { period: { ...release.period, start: "2028-01-01" } }, "period"],
    ["part of a month", { period: { ...release.period, end: "2028-05-30" } }, "period"],
    ["an adjusted series", { adjustment: "seasonally_adjusted" }, "adjustment"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["no observations", { points: [] }, "points"],
    ["12 months", { points: release.points.slice(-12) }, "points"],
    ["a month left out", { points: release.points.filter((_, index) => index !== 7) }, "points"],
    ["an older newest month", { points: release.points.slice(0, -1) }, "points"],
    ["a month without a number", changed(13, { value: null, missingReason: "Late" }), "points"],
    ["a date inside a month", changed(0, { period: "2027-01-15" }), "points"],
    ["two decimal places", changed(13, { value: 36.95 }), "points"],
    ["more than 100 degrees", changed(13, { value: 100.1 }), "points"],
    ["another value than the newest month", { value: 50.3 }, "value"],
    ["a comparison", { comparators: [comparator] }, "comparators"],
    ["a second list", { breakdowns: [...release.breakdowns!, { title: "By county", rows: [] }] }, "breakdowns"],
    ["no normals", { breakdowns: undefined }, "breakdowns"],
    ["normals of other years", normals(meanNormalRows, "1981–2010 normal"), "breakdowns"],
    ["11 normals", normals(meanNormalRows.slice(0, 11)), "breakdowns"],
    ["normals in another order", normals([...meanNormalRows].reverse()), "breakdowns"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    expect(hubReleaseProblem(temperatureProjection(changes).release)).toMatch(new RegExp(`^${field}: `));
  });

  it("does not take another series for this figure", () => {
    const other = { ...release, breakdowns: undefined, source: { ...release.source, seriesId: "OTHER" } };
    expect(hubReleaseProblem(other)).toBeNull();
    expect(() => applyHubRelease(reader, { ...temperatureProjection(), release: other })).toThrow("does not describe");
  });
});

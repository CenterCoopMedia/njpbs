// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { normalRows, precipitationProjection, RAIN_2027, RAIN_NORMALS } from "./fixtures/hub-precipitation";
import { permitsProjection } from "./fixtures/hub-permits";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "precipitation");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/precipitation/embed/${path}`),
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
    click('#metric-precipitation [data-open-figure="precipitation"]');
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
const COMPILED = /36\.98|33\.81|39\.93|2025|2026|October|Oct\b|OCT|\bten\b|Rutgers/;
const title = (html: string) => html.match(/<title>([^<]*)/)![1];

describe("Data Hub precipitation from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...precipitationProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(precipitationProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, precipitationProjection());
    expect(html).toContain(
      '<tr><th scope="row">Precipitation in 2028</th><td>19.4 in.</td><td>January–May 2028 (year to date)</td><td><a href="https://climate.rutgers.edu/example">Example climate office, Monthly totals</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      // Related stories have their own dates.
      const card = page.text("#metric-precipitation").split("Related reporting")[0];
      for (const text of [
        "Precipitation in 2028",
        "Same months in 2027 · 17.5 in.",
        "+1.90 in.",
        "2028 is 10.9% wetter than January–May 2027.",
        "1991–2020 normal for Jan.–May · 18.1 in.",
        "+1.30 in.",
        "2028 is 7.2% above the long-term January–May normal.",
        "January–May 2028 · monthly departure from 1991–2020 normal · inches",
        "Wetter than normal: February, May. Drier than normal: January, April. Equal to normal: March.",
        "The January–May total was 1.30 inches above normal.",
        "May 2028 received 6.15 inches, versus 4.10 inches in May 2027 and a 3.80-inch May normal.",
        "View all monthly totals and the matching 2027 figures",
        "Rain and melted snow <each month>.",
        "Example climate office, Monthly totals",
      ])
        expect(card).toContain(text);
      expect(page.text("#metric-precipitation")).toContain("Example <credit>");
      expect(metric(html).insight).toBe(
        "Through May, 2028 was 10.9% wetter than the same five months of 2027 and 7.2% above the 1991–2020 normal for those months.",
      );
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(7);
      expect(csv[0]).toContain(
        '"month","precip_2028_in","precip_2027_in","normal_1991_2020_in","2028_departure_from_normal_in",',
      );
      expect(csv[0]).toMatch(/"method_note","credit"$/);
      expect(csv[1]).toContain('"2028-01","2.25","3.1","3.5","-1.25"');
      expect(csv.at(-1)).toContain('"JAN_MAY_TOTAL","19.4","17.5","18.1","1.3"');
      const svg = await page.download("svg");
      for (const text of [
        "Same months in 2027: 17.5 in.; 2028 received 1.90 in. more.",
        "Jan.–May 1991–2020 normal: 18.1 in.; 2028 was 1.30 in. above normal.",
        "2028 monthly departures from normal",
        "Example &lt;credit&gt;",
      ])
        expect(svg).toContain(text);
      const json = JSON.stringify(JSON.parse(await page.download("json")).metric);
      expect(json).toContain('"differenceFrom2027":1.9');
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;");
      page.click("#metric-precipitation [data-focus-metric]");
      const dialog = page.text("#v7-focus-dialog");
      expect(dialog).toContain("19.4 in.");
      const stat = page.text('.quick-stat[href="#metric-precipitation"]');
      expect(stat).toContain("Jan–May 2028; same-month comparisons");
      for (const text of [card, csv.join(), svg, json, file, dialog, stat]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain("19.4 in.");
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
    RAIN_NORMALS.slice(0, count).map((value) => Math.round((value + change) * 100) / 100);
  it.each([
    ["a dry year", near(-1), "2028 is 25.1% drier than January–May 2027.", "27.6% below the 1991–2020 normal"],
    [
      "the normal in every month",
      near(0),
      "Equal to normal: January, February, March, April, May. The",
      "about equal to",
    ],
    ["the same months as the year before", RAIN_2027.slice(0, 5), "about as wet as January–May 2027.", "3.3% below"],
    ["January only", [4.2], "Same month in 2027 · 3.1 in.", "January 2028 was 35.5% wetter than January 2027"],
    ["12 months", near(0.4, 12), "January–December 2028", "the same twelve months of 2027"],
    ["a month with no precipitation", [0, 3.75, 4.2, 3.05, 6.15], "-3.50", "5.2% below the 1991–2020 normal"],
    ["a month 6 inches above normal", [9.5, 3.75, 4.2, 3.05, 6.15], "+4 in.", "wetter than"],
    ["the most precipitation that Boardwalk accepts", [30, 0, 4.2, 3.05, 6.15], "+20 in.", "wetter than"],
  ] as [string, number[], string, string][])(
    "draws the same embed as the page for %s",
    async (_name, now, shown, insight) => {
      const html = applyHubRelease(reader, precipitationProjection({}, { now }));
      const page = mount(html);
      try {
        const served = (await embed("", html)).html;
        expect(main(served)).toBe(main(page.preview("chart")));
        expect(main(served)).toContain(shown);
        expect(metric(html).insight).toContain(insight);
        expect(page.text("#metric-precipitation") + main(served)).not.toMatch(
          /NaN|undefined|null|checks are incomplete/,
        );
        const bars = [...served.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)"/g)];
        expect(bars).toHaveLength(2 * now.length);
        // Every bar stays between the title and the month names.
        for (const [, y, height] of bars) {
          expect(Number(y)).toBeGreaterThanOrEqual(59.9);
          expect(Number(y) + Number(height)).toBeLessThanOrEqual(260.1);
        }
      } finally {
        await page.close();
      }
    },
  );

  it("names every second month in a narrow chart with more than ten months", async () => {
    const names = async (count: number) => {
      const html = (await embed("", applyHubRelease(reader, precipitationProjection({}, { now: near(0.5, count) }))))
        .html;
      const narrow = html.match(/<svg class="history-svg--mobile[\s\S]*?<\/svg>/)![0];
      return [...narrow.matchAll(/>([A-Z][a-z]{2})<\/text>/g)].map((match) => match[1]).join(" ");
    };
    expect(await names(10)).toBe("Jan Feb Mar Apr May Jun Jul Aug Sep Oct");
    expect(await names(12)).toBe("Feb Apr Jun Aug Oct Dec");
  });

  it("keeps the embed colors of the built figure", async () => {
    const colors = (html: string) =>
      [
        ...new Set([...html.matchAll(/<(?:rect|text|line) [^>]*(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1])),
      ].sort();
    const served = (await embed("", applyHubRelease(reader, precipitationProjection()))).html;
    expect(colors(served)).toEqual(colors((await embed("", reader)).html));
    const built = (await embed("", reader)).html;
    const fill = (html: string, month: string) =>
      new RegExp(`<title>${month}[^<]*</title><rect [^>]*fill="([^"]+)"`).exec(html)![1];
    expect(fill(served, "May 2028")).toBe(fill(built, "Aug 2026"));
    expect(fill(served, "Jan 2028")).toBe(fill(built, "Jan 2026"));
  });

  it("lists the next report from the release, or keeps a planned check until the source publishes", async () => {
    const rows = (html: string) =>
      seed(html).releaseCalendar.filter((row: { dataset: string }) => row.dataset === "precipitation");
    expect(rows(applyHubRelease(reader, precipitationProjection()))).toEqual([]);
    const planned = applyHubRelease(reader, precipitationProjection({ nextReleaseOn: "2028-07-10" }));
    expect(rows(planned)).toMatchObject([
      { date: "2028-07-10", timeET: null, label: "June 2028 statewide precipitation", type: "confirmed" },
    ]);
    expect(metric(planned)).toMatchObject({ nextCheck: "2028-07-10", nextCheckLabel: "Next release" });
    const page = mount(planned);
    expect(page.text("#release-list")).toContain(
      "June 2028 statewide precipitationConfirmed next publication: Jul 10, 2028",
    );
    await page.close();
    const early = applyHubRelease(reader, precipitationProjection({ releasedOn: "2026-11-20" }));
    expect(rows(early)).toEqual(rows(reader));
    expect(metric(early).nextCheck).toBe(metric(reader).nextCheck);
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "precipitation");
    const html = applyHubRelease(reader, precipitationProjection());
    expect(others(html)).toEqual(others(reader));
    const dated = pages.filter((page) => page.id === "precipitation" && page.snapshot?.endsWith("/chart"));
    expect(dated.length).toBeGreaterThan(0);
    for (const page of dated)
      expect((await embed(`?revision=${page.snapshot!.split("/")[0]}`, html)).html).toBe(page.html);
    expect((await embed("", reader)).html).toBe(
      pages.find((page) => page.id === "precipitation" && !page.snapshot)!.html,
    );
  });

  it("can stand beside a housing permits release", () => {
    const html = [permitsProjection(), precipitationProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>11,150</td>");
    expect(html).toContain("<td>19.4 in.</td>");
  });
});

describe("Data Hub precipitation releases that Boardwalk refuses", () => {
  const release = precipitationProjection().release;
  const changed = (index: number, change: object) => ({
    points: release.points.map((point, place) => (place === index ? { ...point, ...change } : point)),
  });
  const normals = (rows: object[], title = release.breakdowns![0].title) => ({ breakdowns: [{ title, rows }] });
  const comparator = {
    label: "Normal",
    unit: "inches" as const,
    value: 18.1,
    period: release.period,
    geography: release.geography,
    adjustment: "not_applicable" as const,
    source: release.source,
    comparisonNote: "Thirty years.",
  };
  it.each([
    ["one month", { period: { ...release.period, start: "2028-05-01" } }, "period.start"],
    ["a period across two years", { period: { ...release.period, start: "2027-01-01" } }, "period.start"],
    ["part of a month", { period: { ...release.period, end: "2028-05-30" } }, "period.end"],
    ["an adjusted series", { adjustment: "seasonally_adjusted" }, "adjustment"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["no observations", { points: [] }, "points"],
    ["a history that starts in February", { points: release.points.slice(1) }, "points"],
    ["a month left out", { points: release.points.filter((_, index) => index !== 5) }, "points"],
    ["an older newest month", { points: release.points.slice(0, -1) }, "points"],
    ["a month without a number", changed(13, { value: null, missingReason: "Late" }), "points"],
    ["a date inside a month", changed(0, { period: "2027-01-15" }), "points"],
    ["three decimal places", changed(13, { value: 3.755 }), "points"],
    ["a negative month", changed(13, { value: -0.1 }), "points"],
    ["millimeters", changed(13, { value: 95 }), "points"],
    ["the newest month as the value", { value: 6.15 }, "value"],
    ["a comparison", { comparators: [comparator] }, "comparators"],
    ["a second list", { breakdowns: [...release.breakdowns!, { title: "By county", rows: [] }] }, "breakdowns"],
    ["no normals", { breakdowns: undefined }, "breakdowns"],
    ["normals of other years", normals(normalRows, "1981–2010 normal"), "breakdowns"],
    ["11 normals", normals(normalRows.slice(0, 11)), "breakdowns"],
    ["normals in another order", normals([...normalRows].reverse()), "breakdowns"],
    ["short month names", normals(normalRows.map((row) => ({ ...row, label: row.label.slice(0, 3) }))), "breakdowns"],
    ["a normal of zero", normals(normalRows.map((row) => ({ ...row, value: 0 }))), "breakdowns"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    expect(hubReleaseProblem(precipitationProjection(changes).release)).toMatch(new RegExp(`^${field}: `));
  });

  it("refuses a year before without precipitation in the same months", () => {
    const dry = precipitationProjection({}, { before: [0, 0, 0, 0, 0, ...RAIN_2027.slice(5)] });
    expect(hubReleaseProblem(dry.release)).toMatch(/^points: /);
  });

  it("does not take another series for this figure", () => {
    const other = { ...release, breakdowns: undefined, source: { ...release.source, seriesId: "OTHER" } };
    expect(hubReleaseProblem(other)).toBeNull();
    expect(() => applyHubRelease(reader, { ...precipitationProjection(), release: other })).toThrow(
      "does not describe",
    );
  });
});

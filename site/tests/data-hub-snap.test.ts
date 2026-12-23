// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { SNAP_2027, snapProjection } from "./fixtures/hub-snap";
import { jobsProjection } from "./fixtures/hub-jobs";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "snap");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/snap/embed/${path}`),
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
    click('#metric-snap [data-open-figure="snap"]');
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
// Counts, dates and words that only the compiled record has. The policy dates stay.
const COMPILED =
  /737,?447|793,?116|401,?859|55,?669|7\.0%|Table 5|DFD July|July 2026|2025 (?:participants|months)|2026-11-09|November 9/;

describe("Data Hub SNAP from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...snapProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(snapProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, snapProjection());
    expect(html).toContain(
      '<tr><th scope="row">People receiving NJ SNAP</th><td>676,848</td><td>May 2028</td><td><a href="https://www.nj.gov/humanservices/example.pdf">Example state agency, Program counts</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      const card = page.text("#metric-snap");
      for (const text of [
        "676,848",
        "−31,152 people",
        "May 2028 compared with May 2027 · −4.4%",
        "January–May 2028 compared with the same 2027 months",
        "No comparison is available for March 2028; a missing bar is not a zero.",
        "Source for every month: Example state agency, Program counts.",
        "People with an issuance <each month>.",
        "Example <credit>",
        "Federal SNAP policy changes",
      ])
        expect(card).toContain(text);
      expect(page.count("#metric-snap .snap-yoy-table tbody tr")).toBe(5);
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(6);
      expect(csv[0]).toMatch(/"month_2028","month","participants_2027","participants_2028",.*"method_note","credit"$/);
      expect(csv[1]).toContain('"2028-01","Jan","700000","710500","10500","1.5000"');
      expect(csv[3]).toContain('"2028-03","Mar","704000","","",""');
      const svg = await page.download("svg");
      for (const text of [
        "a reduction of 31,152 people (4.4%)",
        "Five monthly year-over-year percent differences",
        "Checked July 12, 2028",
        "Example &lt;credit&gt;",
        ">No data<",
      ])
        expect(svg).toContain(text);
      const json = JSON.stringify(JSON.parse(await page.download("json")).metric);
      expect(json).toContain('"persons2028":676848');
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;. Latest published figure.");
      for (const text of [card, svg, json, file]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain("676,848");
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
    } finally {
      await page.close();
    }
  });

  const grow = (rate: number, count = 5) => SNAP_2027.slice(0, count).map((value) => Math.round(value * rate));
  it.each([
    ["more people in each month", grow(1.03), "+21,240 people", "21,240 more (+3.0%) than in May 2027"],
    ["fewer people in each month", grow(0.93), "−49,560 people", "49,560 fewer (−7.0%) than in May 2027"],
    ["the same number", SNAP_2027.slice(0, 5), "0 people", "the same number as in May 2027"],
    ["a change that rounds to zero", [...SNAP_2027.slice(0, 4), 707999], "−1 people", "1 fewer (0.0%) than"],
    ["January only", grow(0.95, 1), "January 2028 compared with the same 2027 month", "35,000 fewer"],
    ["12 months", grow(0.95, 12), "January–December 2028", "36,100 fewer"],
    ["a large rise and a large fall", [1050000, 1000000, 400000, 360000, 360000], "−348,000 people", "(−49.2%)"],
    ["gains and one month without a change", [721000, 702000, 725120, 727180, 729240], "+21,240 people", "21,240 more"],
    ["a loss close to the end of the scale", [1050000, 635000, 704000, 706000, 708000], "0 people", "the same number"],
    ["a large rise", grow(1.5), "+354,000 people", "(+50.0%)"],
  ] as [string, number[], string, string][])(
    "draws the same embed as the page for %s",
    async (_name, now, shown, insight) => {
      const html = applyHubRelease(reader, snapProjection({}, { now }));
      const page = mount(html);
      try {
        const served = (await embed("", html)).html;
        expect(main(served)).toBe(main(page.preview("chart")));
        expect(main(served)).toContain(shown);
        expect(metric(html).insight).toContain(insight);
        expect(page.text("#metric-snap") + main(served)).not.toMatch(/NaN|undefined|null|require source/);
        const wide = served.match(/<svg class="snap-yoy-svg"[\s\S]*?<\/svg>/)![0];
        const bars = [...wide.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)"/g)];
        expect(bars).toHaveLength(now.length);
        // Each value stays above the names of the months.
        const labels = [...wide.matchAll(/<text x="[\d.]+" y="([\d.]+)"[^>]*font-weight="750"/g)];
        expect(labels).toHaveLength(now.length);
        for (const [, y] of labels) expect(Number(y)).toBeLessThanOrEqual(340);
        for (const [, y, height] of bars) {
          expect(Number(y)).toBeGreaterThanOrEqual(50);
          expect(Number(y) + Number(height)).toBeLessThanOrEqual(326);
        }
      } finally {
        await page.close();
      }
    },
  );

  it("keeps the embed colors of the built figure", async () => {
    const fills = (html: string) => [
      ...new Set([...html.matchAll(/<(?:rect|text|line) [^>]*(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1])),
    ];
    const lower = applyHubRelease(reader, snapProjection({}, { now: grow(0.93, 7) }));
    expect(fills((await embed("", lower)).html)).toEqual(fills((await embed("", reader)).html));
  });

  it("lists the next report from the release, or keeps a planned date until the source publishes", async () => {
    const rows = (html: string) =>
      seed(html).releaseCalendar.filter((row: { dataset: string }) => row.dataset === "snap");
    expect(rows(applyHubRelease(reader, snapProjection()))).toEqual([]);
    const planned = applyHubRelease(reader, snapProjection({ nextReleaseOn: "2028-08-10" }));
    expect(rows(planned)).toMatchObject([{ date: "2028-08-10", label: "June 2028 SNAP program statistics" }]);
    expect(metric(planned)).toMatchObject({ nextCheck: "2028-08-10", nextCheckLabel: "Next release" });
    // Readers see the date in the release list.
    const page = mount(planned);
    expect(page.text("#release-list")).toContain(
      "New Jersey SNAP participationConfirmed next publication: Aug 10, 2028",
    );
    await page.close();
    const early = applyHubRelease(reader, snapProjection({ releasedOn: "2026-11-01" }));
    expect(rows(early)).toEqual(rows(reader));
    expect(metric(early).nextCheck).toBe(metric(reader).nextCheck);
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "snap");
    const html = applyHubRelease(reader, snapProjection());
    expect(others(html)).toEqual(others(reader));
    const dated = pages.filter((page) => page.id === "snap" && page.snapshot?.endsWith("/chart"));
    expect(dated.length).toBeGreaterThan(0);
    for (const page of dated)
      expect((await embed(`?revision=${page.snapshot!.split("/")[0]}`, html)).html).toBe(page.html);
    expect((await embed("", reader)).html).toBe(pages.find((page) => page.id === "snap" && !page.snapshot)!.html);
  });

  it("does not write a source name that a spreadsheet runs as a formula", async () => {
    const source = { ...snapProjection().release.source, publisher: "-1+N(1" };
    const page = mount(applyHubRelease(reader, snapProjection({ source })));
    try {
      expect(await page.download("csv")).toContain(`"'-1+N(1, Program counts"`);
    } finally {
      await page.close();
    }
  });

  it("can stand beside a jobs release", () => {
    const html = [jobsProjection(), snapProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>+5,300 jobs</td>");
    expect(html).toContain("<td>676,848</td><td>May 2028</td>");
  });
});

describe("Data Hub SNAP releases that Boardwalk refuses", () => {
  const release = snapProjection().release;
  const changed = (index: number, change: object) => ({
    points: release.points.map((point, place) => (place === index ? { ...point, ...change } : point)),
  });
  const comparator = {
    label: "U.S.",
    unit: "people" as const,
    value: 40000000,
    period: release.period,
    geography: { level: "nation" as const, code: "US", label: "United States" },
    adjustment: "not_seasonally_adjusted" as const,
    source: release.source,
    comparisonNote: "A different area.",
  };
  it.each([
    ["a period of five months", { period: { ...release.period, start: "2028-01-01" } }, "period.start"],
    ["a seasonally adjusted series", { adjustment: "seasonally_adjusted" }, "adjustment"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["no observations", { points: [] }, "points"],
    ["a history that starts in February", { points: release.points.slice(1) }, "points"],
    ["a month left out", { points: release.points.filter((_, index) => index !== 5) }, "points"],
    ["a date inside a month", changed(0, { period: "2027-01-15" }), "points"],
    ["thousands of people", changed(13, { value: 698.5 }), "points"],
    ["zero people", changed(13, { value: 0 }), "points"],
    ["a change of more than half", changed(13, { value: 69849 }), "points"],
    ["no count for the month a year before", changed(4, { value: null, missingReason: "Lost" }), "points"],
    ["a value from another month", { value: 706000 }, "value"],
    ["an older newest month", { points: release.points.slice(0, -1) }, "value"],
    ["a comparison", { comparators: [comparator] }, "comparators"],
    ["categories", { breakdowns: [{ title: "By county", rows: [{ label: "Essex", value: 3 }] }] }, "breakdowns"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    expect(hubReleaseProblem(snapProjection(changes).release)).toMatch(new RegExp(`^${field}: `));
  });

  it("does not take a county count for this figure", () => {
    const county = { ...release, geography: { level: "county" as const, code: "34013", label: "Essex" } };
    expect(hubReleaseProblem(county)).toBeNull();
    expect(() => applyHubRelease(reader, { ...snapProjection(), release: county })).toThrow("does not describe");
  });
});

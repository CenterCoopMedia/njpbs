// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { jobsProjection } from "./fixtures/hub-jobs";
import { BILLS, propertyTaxProjection } from "./fixtures/hub-property-tax";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "propertytax");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/propertytax/embed/${path}`),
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
    click('#metric-propertytax [data-open-figure="propertytax"]');
    click(`input[name="figure-view"][value="${view}"]`);
  };
  return {
    click,
    text: (selector: string) => window.document.querySelector(selector)!.textContent!,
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
const main = (html: string) => html.match(/<main>[\s\S]*<\/main>/)![0];
// Text and dates that only the compiled record has.
const COMPILED = /10,570|10,095|\$475|2025|2024|Oct\.? 14|benchmark years|Legislative/;

describe("Data Hub property tax bill from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...propertyTaxProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(propertyTaxProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, propertyTaxProjection());
    expect(html).toContain(
      '<tr><th scope="row">Average property tax bill</th><td>$11,440</td><td>Calendar year 2027</td><td><a href="https://www.nj.gov/dca/example.shtml">Example state department, Property tax tables</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      const card = page.text("#metric-propertytax");
      for (const text of [
        "$11,440",
        "Calendar year 2027",
        "The 2027 average bill was $440 (4.0%) higher than in 2026.",
        "Statewide average in 2026",
        "$11,000",
        "2027 increased by $440 (+4.0%) · 2026",
        "+$440 (+4.0%)",
        "2026 to 2027",
        "Statewide average <sample>.",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      page.click('#metric-propertytax [data-focus-metric="propertytax"]');
      const larger = page.text("#v7-focus-dialog");
      expect(larger).toContain("+$440 (+4.0%)");
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv[0]).toMatch(/,"method_note","credit"$/);
      expect(csv).toHaveLength(4);
      expect(csv.slice(1).every((line) => line.endsWith(',"Statewide average <sample>.","Example <credit>"'))).toBe(
        true,
      );
      const svg = await page.download("svg");
      expect(svg).toContain("Example &lt;credit&gt;");
      const json = JSON.parse(await page.download("json")).metric;
      // The gaps between the selected years stay visible in the data.
      expect(json.history.map((row: { date: string; value: number }) => [Number(row.date), row.value])).toEqual(BILLS);
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;. Latest published figure.");
      for (const text of [JSON.stringify(json), card, larger, svg, file, csv.join()])
        expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain('<p class="value">$11,440</p>');
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
    } finally {
      await page.close();
    }
  });

  it.each([
    ["a lower bill", 10_890, "$110 (1.0%) lower than in 2026", "2027 decreased by $110 (−1.0%)", "−$110 (−1.0%)"],
    ["the same bill", 11_000, "the same as in 2026", "2027 was the same", "No change"],
    [
      "a very small change",
      11_003,
      "$3 (less than 0.1%) higher than in 2026",
      "2027 increased by $3 (less than 0.1%)",
      "+$3 (less than 0.1%)",
    ],
    ["the largest change", 13_750, "$2,750 (25.0%) higher", "2027 increased by $2,750 (+25.0%)", "+$2,750 (+25.0%)"],
  ])("draws the same embed as the page for %s", async (_name, bill, insight, detail, change) => {
    const html = applyHubRelease(
      reader,
      propertyTaxProjection({}, [
        [2026, 11_000],
        [2027, bill],
      ]),
    );
    expect(metric(html).insight).toContain(`The 2027 average bill was ${insight}`);
    expect(metric(html).comparisonsPublic[0].detail).toBe(detail);
    expect(metric(html).comparisonsPublic[1].value).toBe(change);
    const page = mount(html);
    try {
      const served = main((await embed("", html)).html);
      expect(served).toBe(main(page.preview("chart")));
      expect(served).not.toMatch(/NaN|undefined|null/);
    } finally {
      await page.close();
    }
  });

  it("shows the next tables from the release, or keeps the planned date until the source publishes", () => {
    const row = (html: string) =>
      seed(html).releaseCalendar.find((item: { dataset: string }) => item.dataset === "propertytax");
    const plain = applyHubRelease(reader, propertyTaxProjection());
    expect(metric(plain).nextCheck).toBeUndefined();
    expect(row(plain)).toBeUndefined();
    const dated = applyHubRelease(reader, propertyTaxProjection({ nextReleaseOn: "2029-02-08" }));
    expect(metric(dated)).toMatchObject({ nextCheck: "2029-02-08", nextCheckLabel: "Next release" });
    expect(row(dated)).toMatchObject({
      date: "2029-02-08",
      type: "confirmed",
      publicLabel: "2028 average property tax bill",
    });
    const early = applyHubRelease(reader, propertyTaxProjection({ releasedOn: "2026-12-23" }));
    expect(metric(early).nextCheck).toBe("2027-01-15");
    expect(row(early)).toEqual(row(reader));
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "propertytax");
    const html = applyHubRelease(reader, propertyTaxProjection());
    expect(others(html)).toEqual(others(reader));
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "propertytax" && page.snapshot === snapshot)!.html;
    for (const revision of ["2026-11-09", "2026-12-22"])
      expect((await embed(`?revision=${revision}`, html)).html).toBe(built(`${revision}/chart`));
    expect((await embed("", reader)).html).toBe(built());
    expect((await embed("number/", reader)).html).toBe(built("number"));
  });

  it("can stand beside a jobs release", () => {
    const html = [propertyTaxProjection(), jobsProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>$11,440</td>");
    expect(html).toContain("<td>+5,300 jobs</td>");
  });
});

describe("Data Hub property tax releases that Boardwalk refuses", () => {
  const release = propertyTaxProjection().release;
  const { points } = release;
  const newest = (value: number) => ({
    value,
    points: points.map((point, index) => (index === 3 ? { ...point, value } : point)),
  });
  it.each([
    ["a part of a year", { period: { ...release.period, end: "2027-06-30" } }, "period"],
    ["a fiscal year", { period: { start: "2027-07-01", end: "2028-06-30", label: "" } }, "period"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["no year before", { points: points.filter((_, index) => index !== 2) }, "points"],
    ["one year", { points: points.slice(-1) }, "points"],
    ["no bill for the period", { points: points.slice(0, -1) }, "points"],
    [
      "a date inside a year",
      { points: points.map((point, index) => (index ? point : { ...point, period: "2016-07-01" })) },
      "points",
    ],
    [
      "a year with an empty value",
      { points: points.map((point, index) => (index ? point : { ...point, value: null, missingReason: "None" })) },
      "points",
    ],
    ["the same year twice", { points: [points[0], ...points] }, "points"],
    ["cents", newest(11_440.5), "points"],
    ["a bill in thousands", newest(11), "points"],
    ["a total for the state", newest(35_000_000), "points"],
    ["a change of more than 25%", newest(13_751), "points"],
    ["a value from another year", { value: 11_000 }, "value"],
    [
      "a comparison",
      {
        comparators: [
          {
            label: "Other",
            unit: "usd",
            value: 3000,
            period: release.period,
            geography: { level: "nation", code: "US", label: "United States" },
            adjustment: "not_applicable",
            source: release.source,
            comparisonNote: "",
          },
        ],
      },
      "comparators",
    ],
    ["categories", { breakdowns: [{ title: "Parts", rows: [{ label: "Schools", value: 6000 }] }] }, "breakdowns"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    const figure = propertyTaxProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    if (field !== "breakdowns") expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });

  it("does not take a dataset of tax rates for this figure", () => {
    expect(hubReleaseProblem({ ...release, unit: "percent" })).toBeNull();
  });
});

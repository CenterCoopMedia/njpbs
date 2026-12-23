// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { rentProjection, type Estimate } from "./fixtures/hub-rent";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "medianrent");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/medianrent/embed/${path}`),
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
    click('#metric-medianrent [data-open-figure="medianrent"]');
    click(`input[name="figure-view"][value="${view}"]`);
  };
  return {
    click,
    // Related stories have their own dates.
    card: () => window.document.querySelector("#metric-medianrent")!.textContent!.split("Related reporting")[0],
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
// Estimates, years and words that only the compiled record has.
const COMPILED = /1,?885|1,?557|1,?704|1,?329|\$328|21\.1%|±\$(?:19|4|13)\b|202[4-7]|November|Nov\.|Oct\./;
const WITHIN_MARGINS = "The margins of error are large enough to explain this difference.";

describe("Data Hub median rent from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...rentProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(rentProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, rentProjection());
    expect(html).toContain(
      '<tr><th scope="row">Median gross monthly rent</th><td>$2,101/mo</td><td>2031 ACS 1-year estimate</td><td><a href="https://data.census.gov/table/EXAMPLE2031.B25064">Example statistics agency, Table B25064</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      const card = page.card();
      for (const text of [
        "Renter-occupied units paying cash rent · 2031 ACS 1-year",
        "The difference between the NJ and U.S. medians is $299 (+16.6%) in 2031. This is not",
        "2031 gross rent estimate and 90% sampling margin",
        "New Jersey$2,101±$21",
        "United States$1,802±$5",
        "2031 Census ACS Table B25064",
        "One-year survey <sample>.",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      expect(metric(html).insight).toBe(
        "New Jersey's 2031 ACS median gross monthly rent was $2,101, $299 (16.6%) above the national $1,802 estimate for the same survey year and table.",
      );
      expect(
        metric(html).comparisonsPublic.map((row: { label: string; value: string }) => [row.label, row.value]),
      ).toEqual([
        ["U.S. median gross rent", "$1,802 ±$5 per month"],
        ["NJ above U.S. median", "$299 (+16.6%)"],
        ["New York median gross rent", "$1,950 ±$16 per month"],
        ["Pennsylvania median gross rent", "$1,503 ±$14 per month"],
      ]);
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(5);
      expect(csv[0]).toMatch(/"moe_90_usd",.*"method_note","credit"$/);
      expect(csv[1]).toContain('"New Jersey","2101","21","2031"');
      expect(csv[4]).toContain('"Pennsylvania","1503","14","2031"');
      const svg = await page.download("svg");
      for (const text of [
        ">$2,101<",
        "New Jersey vs. U.S.",
        "paying cash rent, 2031.",
        "Source: Example statistics agency, Table B25064.",
        "Example &lt;credit&gt;",
        "Source checked Sep 16, 2032. Published on NJ PBS.",
      ])
        expect(svg).toContain(text);
      const json = JSON.stringify(JSON.parse(await page.download("json")).metric);
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;. Latest published figure.");
      for (const text of [json, card, svg, file, csv.join()]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain("<strong>$2,101/mo</strong>");
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
      page.click('#metric-medianrent [data-gross-rent-view="regional"]');
      const regional = page.card();
      for (const text of ["same 2031 ACS one-year table", "New York$1,950±$16", "Pennsylvania$1,503±$14"])
        expect(regional).toContain(text);
      const image = await page.download("svg");
      expect(image).toContain("New Jersey and neighboring states");
      for (const text of [regional, image]) expect(text).not.toMatch(COMPILED);
    } finally {
      await page.close();
    }
  });

  it("keeps every line of a long source and credit inside the image", async () => {
    const release = rentProjection().release;
    const html = applyHubRelease(
      reader,
      rentProjection({
        source: { ...release.source, title: "Long table title ".repeat(12).trim() },
        reuse: { ...release.reuse, note: "Long credit line ".repeat(16).trim() },
      }),
    );
    const page = mount(html);
    try {
      for (const view of ["national", "regional"]) {
        page.click(`#metric-medianrent [data-gross-rent-view="${view}"]`);
        const svg = await page.download("svg");
        const height = Number(/viewBox="0 0 1200 (\d+)"/.exec(svg)![1]);
        const plot = /x="50" y="(\d+)" width="1100" height="(\d+)"/.exec(svg)!;
        const lines = [...svg.matchAll(/<text x="78.0" y="([\d.]+)"/g)].map((match) => Number(match[1]));
        expect(lines.length).toBeGreaterThan(6);
        expect(lines[0]).toBeGreaterThan(Number(plot[1]) + Number(plot[2]));
        expect(lines.at(-1)).toBeLessThan(height - 20);
      }
    } finally {
      await page.close();
    }
  });

  it.each([
    ["the lowest values", { nj: [1000, 1], us: [1000, 1], ny: [1000, 1], pa: [1000, 1] }],
    ["the highest values", { nj: [4000, 400], us: [4000, 400], ny: [4000, 400], pa: [4000, 400] }],
    ["a neighbor above both", { nj: [2101, 21], us: [1802, 5], ny: [3100, 40], pa: [1503, 14] }],
    ["New Jersey below the nation", { nj: [1702, 21], us: [1802, 5] }],
    ["an axis that ends on a label", { nj: [1700, 20], us: [1500, 5], ny: [1700, 90], pa: [1503, 14] }],
    ["a difference inside the margins", { nj: [1810, 21], us: [1802, 5] }],
  ] as [string, Record<string, Estimate>][])("draws the same embed as the page for %s", async (_name, estimates) => {
    const html = applyHubRelease(reader, rentProjection({}, estimates));
    const page = mount(html);
    try {
      const served = (await embed("", html)).html;
      expect(main(served)).toBe(main(page.preview("chart")));
      expect(main(served)).not.toMatch(/NaN|undefined|null|Infinity/);
      // Colors come from the built embed.
      expect(served).not.toMatch(/(?:fill|stroke)="(?:|undefined)"/);
      for (const [, width, , marks] of served.matchAll(/viewBox="0 0 (\d+) (\d+)"[^>]*>([\s\S]*?)<\/svg>/g)) {
        const texts = [...marks.matchAll(/<text x="([\d.]+)" y="([\d.]+)"([^>]*)>([^<]*)</g)].map((match) => {
          const length = match[4].length * Number(/font-size="(\d+)"/.exec(match[3])![1]) * 0.55;
          const anchor = /text-anchor="(\w+)"/.exec(match[3])![1] as "start";
          const start = Number(match[1]) - { start: 0, middle: length / 2, end: length }[anchor];
          return { line: match[2], start, end: start + length };
        });
        for (const [index, text] of texts.entries()) {
          expect(text.start).toBeGreaterThanOrEqual(0);
          expect(text.end).toBeLessThanOrEqual(Number(width));
          const next = texts[index + 1];
          if (next?.line === text.line) expect(next.start).toBeGreaterThan(text.end);
        }
      }
    } finally {
      await page.close();
    }
  });

  it("uses the colors of the built chart", async () => {
    const colors = (html: string) =>
      [...html.matchAll(/<(text|rect|line|g) [^>]*?(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1] + match[2]);
    // The compiled estimates give the same number of marks.
    const html = applyHubRelease(reader, rentProjection({}, { nj: [1900, 20], us: [1500, 5], ny: [1700, 9] }));
    expect(colors((await embed("", html)).html)).toEqual(colors((await embed("", reader)).html));
  });

  it.each([
    [{ nj: [1702, 21], us: [1802, 5] }, "$100 (5.5%) below the national $1,802", "$100 (−5.5%) in 2031. This is"],
    [
      { nj: [1802, 21], us: [1802, 5] },
      "the same as the national $1,802 estimate for the same survey year and table. Each estimate has a margin of error",
      "survey estimates are the same in 2031. Each estimate has a margin of error, so the true medians can differ. This is",
    ],
    [
      { nj: [1815, 12], us: [1802, 5] },
      `same survey year and table. ${WITHIN_MARGINS}`,
      `in 2031. ${WITHIN_MARGINS} This`,
    ],
    // The margin of the difference is exactly 13.
    [{ nj: [1816, 12], us: [1802, 5] }, "$14 (0.8%) above", "$14 (+0.8%) in 2031. This is"],
  ] as [Record<string, Estimate>, string, string][])(
    "writes the difference in words (%#)",
    (estimates, insight, comparison) => {
      const record = metric(applyHubRelease(reader, rentProjection({}, estimates)));
      expect(record.insight).toContain(insight);
      expect(record.grossRent.comparison).toContain(comparison);
    },
  );
});

describe("Data Hub page with an approved median rent", () => {
  it("shows the next survey from the release, or keeps the planned check for the compiled survey year", () => {
    const calendar = (html: string) =>
      seed(html).releaseCalendar.find((row: { dataset: string }) => row.dataset === "medianincome");
    const plain = applyHubRelease(reader, rentProjection());
    expect(metric(plain).nextCheck).toBeUndefined();
    expect(calendar(plain)).toEqual(calendar(reader));
    const next = applyHubRelease(reader, rentProjection({ nextReleaseOn: "2033-09-15" }));
    expect(metric(next)).toMatchObject({ nextCheck: "2033-09-15", nextCheckLabel: "Next release" });
    expect(calendar(next)).toMatchObject({
      date: "2033-09-15",
      label: "2032 ACS 1-year estimates (income, rent, uninsured)",
    });
    expect(metric(applyHubRelease(reader, rentProjection({}, { year: 2025 }))).nextCheck).toBe("2027-10-29");
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "medianrent");
    const html = applyHubRelease(reader, rentProjection());
    expect(others(html)).toEqual(others(reader));
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "medianrent" && page.snapshot === snapshot)!.html;
    const dated = pages.flatMap((page) =>
      page.id === "medianrent" && page.snapshot?.endsWith("/chart") ? [page.snapshot] : [],
    );
    expect(dated.length).toBeGreaterThan(0);
    for (const snapshot of dated)
      expect((await embed(`?revision=${snapshot.slice(0, 10)}`, html)).html).toBe(built(snapshot));
    expect((await embed("", reader)).html).toBe(built());
    expect((await embed("number/", reader)).html).toBe(built("number"));
  });
});

describe("Data Hub median rent releases that Boardwalk refuses", () => {
  const { release } = rentProjection();
  const [point] = release.points;
  const { comparators } = release;
  const other = (changes: Partial<(typeof comparators)[number]>) => ({
    comparators: comparators.map((row, index) => (index === 1 ? { ...row, ...changes } : row)),
  });
  it.each([
    ["five years", { period: { ...release.period, start: "2027-01-01" } }, "period"],
    ["another website", { source: { ...release.source, url: "https://example.org/B25064" } }, "source.url"],
    ["another table", { source: { ...release.source, url: "https://data.census.gov/table/B25058" } }, "source.url"],
    ["no margin", { marginOfError: undefined }, "marginOfError"],
    ["a margin of zero", { marginOfError: 0 }, "value"],
    ["a margin above 10 percent", { marginOfError: 211 }, "value"],
    ["cents", { value: 2101.5 }, "value"],
    ["a yearly rent", { value: 25_212 }, "value"],
    ["no observation", { points: [] }, "points"],
    ["an earlier year", { points: [{ period: "2030-01-01", value: 2000, marginOfError: 20 }, point] }, "points"],
    ["another value in the observation", { points: [{ ...point, value: 2100 }] }, "points"],
    ["an observation without its margin", { points: [{ period: point.period, value: point.value }] }, "points"],
    ["two comparisons", { comparators: comparators.slice(1) }, "comparators"],
    ["another state", other({ geography: { level: "state", code: "CT", label: "Connecticut" } }), "comparators"],
    ["a comparison without a margin", other({ marginOfError: undefined }), "comparators.1"],
    [
      "a comparison from another year",
      other({ period: { ...release.period, start: "2030-01-01", end: "2030-12-31" } }),
      "comparators.1",
    ],
    [
      "a comparison from another page",
      other({ source: { ...release.source, url: "https://data.census.gov/table/OTHER.B25064" } }),
      "comparators.1",
    ],
    ["categories", { breakdowns: [{ title: "Rooms", rows: [{ label: "One", value: 1500 }] }] }, "breakdowns"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    const figure = rentProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    if (field !== "breakdowns") expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });
});

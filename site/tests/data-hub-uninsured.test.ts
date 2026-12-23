// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { uninsuredProjection } from "./fixtures/hub-uninsured";
import type { Estimate } from "./fixtures/hub-rent";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "uninsured");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/uninsured/embed/${path}`),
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
    click('#metric-uninsured [data-open-figure="uninsured"]');
    click(`input[name="figure-view"][value="${view}"]`);
  };
  return {
    click,
    // Related stories have their own dates.
    card: () => window.document.querySelector("#metric-uninsured")!.textContent!.split("Related reporting")[0],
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
// Rates, years and words that only the compiled record has. Every survey year names the change of questions in 2025.
const COMPILED =
  /\b7\.7|\b8\.4%|11\.1|\b4\.2|±0\.[45]|ACSBR|202[467]|2025 (?:ACS|American|uninsured|New)|November|Nov /;
const WITHIN_MARGINS = "The margins of error are large enough to explain this difference.";
const CAN_DIFFER = "Each estimate has a margin of error, so the true rates can differ.";

describe("Data Hub uninsured rate from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...uninsuredProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(uninsuredProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, uninsuredProjection());
    expect(html).toContain(
      '<tr><th scope="row">Residents without health insurance</th><td>6.3%</td><td>2031 ACS 1-year estimate</td><td><a href="https://www2.census.gov/example/2031.pdf">Example statistics agency, Coverage report</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      const card = page.card();
      for (const text of [
        "2031 ACS one-year survey · civilian noninstitutionalized population",
        "The 2031 New Jersey estimate is 2.8 percentage points below the national rate. Both are survey estimates; the difference is not a relative percent change.",
        "2031 uninsured rates and survey uncertainty",
        "New Jersey · all ages6.3%±0.2 percentage points",
        "United States · all ages9.1%±0.1 percentage points",
        "This figure shows one survey year and no trend.",
        "One-year survey <sample>.",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      expect(metric(html).insight).toBe(
        "In 2031, 6.3% of New Jersey residents in the ACS civilian noninstitutionalized population were uninsured versus 9.1% nationally. Among New Jersey residents, the uninsured rate was 9.4% for adults ages 19–64 and 3.2% for children under 19.",
      );
      expect(
        metric(html).comparisonsPublic.map((row: { label: string; value: string }) => [row.label, row.value]),
      ).toEqual([
        ["United States uninsured rate", "9.1% ±0.1 pp"],
        ["New Jersey vs. United States", "2.8 percentage points lower"],
        ["NJ adults ages 19–64", "9.4% ±0.6 pp"],
        ["NJ children under 19", "3.2% ±0.3 pp"],
      ]);
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(5);
      expect(csv[0]).toMatch(/"population_definition","method_note","credit"$/);
      expect(csv[1]).toContain('"national","New Jersey · all ages","2031","6.3","0.2"');
      expect(csv[3]).toContain('"ages","New Jersey · adults ages 19–64","2031","9.4","0.6"');
      expect(csv[4]).toContain('"ages","New Jersey · children under 19","2031","3.2","0.3"');
      const svg = await page.download("svg");
      for (const text of [
        ">6.3%<",
        "2031 ACS one-year estimate · New Jersey vs. U.S.",
        "Source: Example statistics agency, Coverage report. 90% margins of error shown.",
        "Example &lt;credit&gt;",
        "Checked Sep 16, 2032 · NJ PBS Data Hub",
      ])
        expect(svg).toContain(text);
      const json = JSON.stringify(JSON.parse(await page.download("json")).metric);
      const file = await page.download("html");
      expect(file).toContain("Latest published figure.</p><p>Published on NJ PBS · Example &lt;credit&gt;.");
      for (const text of [json, card, svg, file, csv.join()]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain('<p class="measure">6.3%</p>');
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
      page.click('#metric-uninsured [data-uninsured-view="ages"]');
      const ages = page.card();
      for (const text of [
        "2031 New Jersey uninsured rates by age",
        "New Jersey · adults ages 19–649.4%±0.6",
        "New Jersey · children under 193.2%±0.3",
      ])
        expect(ages).toContain(text);
      const image = await page.download("svg");
      expect(image).toContain("2031 ACS one-year estimate · New Jersey by age");
      for (const text of [ages, image]) expect(text).not.toMatch(COMPILED);
    } finally {
      await page.close();
    }
  });

  it("keeps every line of a long source and credit inside the image", async () => {
    const { release } = uninsuredProjection();
    const page = mount(
      applyHubRelease(
        reader,
        uninsuredProjection({
          source: { ...release.source, title: "Long report title ".repeat(12).trim() },
          reuse: { ...release.reuse, note: "Long credit line ".repeat(16).trim() },
        }),
      ),
    );
    try {
      const svg = await page.download("svg");
      const height = Number(/viewBox="0 0 1200 (\d+)"/.exec(svg)![1]);
      const lines = [...svg.matchAll(/<text x="76" y="(\d+)"/g)].map((match) => Number(match[1]));
      expect(lines.length).toBeGreaterThan(8);
      expect(lines).toEqual([...lines].sort((first, second) => first - second));
      expect(lines.at(-1)).toBeLessThan(height - 20);
    } finally {
      await page.close();
    }
  });

  it.each([
    ["the lowest rates", { nj: [0.5, 0.5], us: [0.5, 0.1], adults: [0.5, 0.1], children: [0.5, 0.1] }],
    ["the highest rates", { nj: [40, 3], us: [40, 3], adults: [40, 3], children: [40, 3] }],
    ["an age group above both", { adults: [22.4, 0.6] }],
    ["New Jersey above the nation", { nj: [9.6, 0.3] }],
    ["a margin that ends on the axis", { adults: [14.7, 0.3] }],
  ] as [string, Record<string, Estimate>][])("draws the same embed as the page for %s", async (_name, estimates) => {
    const html = applyHubRelease(reader, uninsuredProjection({}, estimates));
    const page = mount(html);
    try {
      const served = (await embed("", html)).html;
      expect(main(served)).toBe(main(page.preview("chart")));
      expect(main(served)).not.toMatch(/NaN|undefined|null|Infinity/);
      // Colors come from the built embed.
      expect(served).not.toMatch(/(?:fill|stroke)="(?:|undefined)"/);
      for (const [, x, high] of served.matchAll(/ d="M([\d.]+) \d+H([\d.]+)M/g)) {
        expect(Number(x)).toBeGreaterThanOrEqual(240);
        expect(Number(high)).toBeLessThanOrEqual(766);
      }
    } finally {
      await page.close();
    }
  });

  it("uses the colors of the built chart", async () => {
    const colors = (html: string) =>
      [...html.matchAll(/<(text|rect|line|path) [^>]*?(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1] + match[2]);
    // The compiled estimates give the same number of axis labels.
    const html = applyHubRelease(reader, uninsuredProjection({}, { adults: [10.5, 0.6] }));
    expect(colors((await embed("", html)).html)).toEqual(colors((await embed("", reader)).html));
  });

  it.each([
    [{ nj: [9.6, 0.3] }, "0.5 percentage point above the national rate. Both"],
    [{ nj: [9.1, 0.3] }, `is the same as the national rate. ${CAN_DIFFER} Both are survey estimates.`],
    [{ nj: [9.2, 0.3] }, `0.1 percentage point above the national rate. ${WITHIN_MARGINS} Both`],
    // The margin of the difference is exactly 0.5.
    [{ nj: [9.6, 0.3], us: [9.1, 0.4] }, `0.5 percentage point above the national rate. ${WITHIN_MARGINS} Both`],
  ] as [Record<string, Estimate>, string][])("writes the difference in words (%#)", (estimates, comparison) => {
    const record = metric(applyHubRelease(reader, uninsuredProjection({}, estimates)));
    expect(record.uninsuredRates.comparison).toContain(comparison);
  });
});

describe("Data Hub page with an approved uninsured rate", () => {
  it("shows the next survey from the release, or keeps the planned check for the compiled survey year", () => {
    const compiled = metric(reader).nextCheck;
    expect(metric(applyHubRelease(reader, uninsuredProjection())).nextCheck).toBeUndefined();
    const next = applyHubRelease(reader, uninsuredProjection({ nextReleaseOn: "2033-09-15" }));
    expect(metric(next)).toMatchObject({ nextCheck: "2033-09-15", nextCheckLabel: "Next release" });
    expect(seed(next).releaseCalendar).toContainEqual(
      expect.objectContaining({ date: "2033-09-15", label: "2032 ACS 1-year estimates (income, rent, uninsured)" }),
    );
    expect(compiled).toBeTruthy();
    expect(metric(applyHubRelease(reader, uninsuredProjection({}, { year: 2025 }))).nextCheck).toBe(compiled);
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "uninsured");
    const html = applyHubRelease(reader, uninsuredProjection());
    expect(others(html)).toEqual(others(reader));
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "uninsured" && page.snapshot === snapshot)!.html;
    const dated = pages.flatMap((page) =>
      page.id === "uninsured" && page.snapshot?.endsWith("/chart") ? [page.snapshot] : [],
    );
    expect(dated.length).toBeGreaterThan(0);
    for (const snapshot of dated)
      expect((await embed(`?revision=${snapshot.slice(0, 10)}`, html)).html).toBe(built(snapshot));
    expect((await embed("", reader)).html).toBe(built());
    expect((await embed("number/", reader)).html).toBe(built("number"));
  });
});

describe("Data Hub uninsured rate releases that Boardwalk refuses", () => {
  const { release } = uninsuredProjection();
  const [point] = release.points;
  const [comparator] = release.comparators;
  const [children, adults] = release.breakdowns![0].rows;
  const groups = (...rows: { label: string; value: number; marginOfError?: number }[]) => ({
    breakdowns: [{ title: "Age", rows }],
  });
  it.each([
    ["five years", { period: { ...release.period, start: "2027-01-01" } }, "period"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["no margin", { marginOfError: undefined }, "marginOfError"],
    ["a margin of zero", { marginOfError: 0 }, "value"],
    ["a margin above 3 points", { marginOfError: 3.1 }, "value"],
    ["two decimals", { value: 6.31 }, "value"],
    ["a share of one", { value: 0.063 }, "value"],
    ["two observations", { points: [{ ...point, period: "2030-01-01" }, point] }, "points"],
    ["no comparison", { comparators: [] }, "comparators"],
    ["a comparison without a margin", { comparators: [{ ...comparator, marginOfError: undefined }] }, "comparators.0"],
    ["no age groups", { breakdowns: undefined }, "breakdowns"],
    ["one age group", groups(adults), "breakdowns"],
    ["another age group", groups(children, { ...adults, label: "Adults 65 and older" }), "breakdowns"],
    ["an age group without its margin", groups(children, { label: adults.label, value: adults.value }), "breakdowns"],
    ["a number of people", groups(children, { ...adults, value: 500_000 }), "breakdowns"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    const figure = uninsuredProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });

  it("refuses a survey year before the Census Bureau changed its questions", () => {
    expect(hubReleaseProblem(uninsuredProjection({}, { year: 2024 }).release)).toMatch(/^period: .* 2025 or later/);
  });
});

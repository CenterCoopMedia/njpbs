// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { incomeProjection } from "./fixtures/hub-income";
import { rentProjection, type Estimate } from "./fixtures/hub-rent";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "medianincome");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/medianincome/embed/${path}`),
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
    click('#metric-medianincome [data-open-figure="medianincome"]');
    click(`input[name="figure-view"][value="${view}"]`);
  };
  return {
    click,
    // Related stories have their own dates.
    card: () => window.document.querySelector("#metric-medianincome")!.textContent!.split("Related reporting")[0],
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
const COMPILED = /107,?797|107,?112|84,?780|89,?210|81,?473|23,017|27\.1%|1,?374\b|±\$(?:215|934|603)\b|202[4-7]|Nov /;
const WITHIN_MARGINS = "The margins of error are large enough to explain this difference.";
const CAN_DIFFER = "Each estimate has a margin of error, so the true medians can differ.";

describe("Data Hub household income from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...incomeProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(incomeProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, incomeProjection());
    expect(html).toContain(
      '<tr><th scope="row">Median household income</th><td>$130,250</td><td>2031 ACS 1-year estimate (2031 dollars)</td><td><a href="https://www2.census.gov/example/2031.pdf">Example statistics agency, Income report</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      const card = page.card();
      for (const text of [
        "2031 ACS one-year estimates · 2031 inflation-adjusted dollars",
        "New Jersey’s median was $31,490 (31.9%) above the U.S. median in 2031. New Jersey’s 2030 estimate, restated in 2031 dollars, was $128,400 ±$1,105; the estimated increase to 2031 (1.4%) was not statistically significant.",
        "2031 median household income by geography, in 2031 dollars",
        "New Jersey$130,250±$1,510",
        "United States$98,760±$240",
        "One-year survey <sample>.",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      expect(metric(html).insight).toBe(
        "New Jersey’s 2031 median was $31,490 (31.9%) above the U.S. median from the same survey. Its estimated real increase from 2030 (1.4%) was not statistically significant.",
      );
      expect(
        metric(html).comparisonsPublic.map((row: { label: string; value: string }) => [row.label, row.value]),
      ).toEqual([
        ["U.S. median household income", "$98,760"],
        ["NJ above U.S.", "+$31,490 (+31.9%)"],
        ["New York median", "$104,030"],
        ["Pennsylvania median", "$95,610"],
        ["NJ in 2030 (2031 dollars)", "$128,400"],
      ]);
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(5);
      expect(csv[0]).toMatch(/"margin_of_error_90pct_usd",.*"method_note","credit"$/);
      expect(csv[1]).toContain('"New Jersey","130250","1510","2031 ACS 1-year","2031 inflation-adjusted dollars"');
      expect(csv[3]).toContain('"2030","128400","1105","2030 ACS 1-year","2031 inflation-adjusted dollars"');
      expect(csv[4]).toContain('"2031","130250","1510","2031 ACS 1-year"');
      const svg = await page.download("svg");
      for (const text of [
        ">$130,250<",
        "2031 ACS 1-year estimate (2031 dollars)",
        "Source: Example statistics agency, Income report",
        "Example &lt;credit&gt;",
        "Checked: Sep 16, 2032 · Published on NJ PBS",
      ])
        expect(svg).toContain(text);
      const json = JSON.stringify(JSON.parse(await page.download("json")).metric);
      const file = await page.download("html");
      expect(file).toContain("Latest published figure.");
      expect(file).toContain("Example &lt;credit&gt;");
      for (const text of [json, card, svg, file, csv.join()]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain('<p class="value">$130,250</p>');
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
      page.click('#metric-medianincome [data-income-view="regional"]');
      const regional = page.card();
      for (const text of ["Regional median household income", "New York$104,030±$1,020", "Pennsylvania$95,610±$715"])
        expect(regional).toContain(text);
      const image = await page.download("svg");
      expect(image).toContain("Regional median household income comparison");
      for (const text of [regional, image]) expect(text).not.toMatch(COMPILED);
    } finally {
      await page.close();
    }
  });

  it.each([
    ["the lowest values", { nj: [40_000, 1], before: [40_000, 1], us: [40_000, 1], ny: [40_000, 1], pa: [40_000, 1] }],
    ["the highest values", { nj: [300_000, 30_000], before: [300_000, 30_000], us: [300_000, 30_000] }],
    ["a neighbor above both", { ny: [160_010, 2100] }],
    ["New Jersey below the nation", { nj: [97_000, 1500], before: [96_000, 1500] }],
    ["an axis with an odd middle", { nj: [139_000, 1500] }],
  ] as [string, Record<string, Estimate>][])("draws the same embed as the page for %s", async (_name, estimates) => {
    const html = applyHubRelease(reader, incomeProjection({}, estimates));
    const page = mount(html);
    try {
      const served = (await embed("", html)).html;
      expect(main(served)).toBe(main(page.preview("chart")));
      expect(main(served)).not.toMatch(/NaN|undefined|null|Infinity|\d\.\d+k/);
      // Colors come from the built embed.
      expect(served).not.toMatch(/(?:fill|stroke)="(?:|undefined)"/);
      for (const [, width, , marks] of served.matchAll(/viewBox="0 0 (\d+) (\d+)"[^>]*>([\s\S]*?)<\/svg>/g))
        for (const [, x, length] of marks.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g))
          expect(Number(x) + Number(length)).toBeLessThan(Number(width));
    } finally {
      await page.close();
    }
  });

  it("uses the colors of the built chart", async () => {
    const colors = (html: string) =>
      [...html.matchAll(/<(text|rect|line) [^>]*?(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1] + match[2]);
    const html = applyHubRelease(reader, incomeProjection());
    expect(colors((await embed("", html)).html)).toEqual(colors((await embed("", reader)).html));
  });
});

describe("Data Hub household income in words", () => {
  it.each([
    [
      { nj: [97_000, 500], before: [99_000, 500] },
      "$1,760 (1.8%) below the U.S. median in 2031. New Jersey’s",
      "the estimated decrease to 2031 (2.0%) was statistically significant.",
      "real decrease from 2030 (2.0%) was statistically significant.",
    ],
    [
      { nj: [98_800, 500], before: [98_790, 500] },
      `$40 (less than 0.1%) above the U.S. median in 2031. ${WITHIN_MARGINS} New Jersey’s`,
      "the estimated increase to 2031 (less than 0.1%) was not statistically significant.",
      `from the same survey. ${WITHIN_MARGINS} Its estimated real increase`,
    ],
    [
      { nj: [98_760, 500], before: [98_760, 500] },
      `was the same as the U.S. median in 2031. ${CAN_DIFFER} New Jersey’s`,
      "New Jersey’s 2030 estimate, restated in 2031 dollars, was also $98,760 ±$500.",
      "Its estimate was the same as in 2030, after inflation.",
    ],
  ] as [Record<string, Estimate>, string, string, string][])(
    "writes both comparisons (%#)",
    (estimates, nation, change, insight) => {
      const record = metric(applyHubRelease(reader, incomeProjection({}, estimates)));
      expect(record.incomeNote).toContain(nation);
      expect(record.incomeNote).toContain(change);
      expect(record.insight).toContain(insight);
    },
  );
});

describe("Data Hub page with an approved household income", () => {
  it("shows the next survey from the release, or keeps the planned check for the compiled survey year", () => {
    expect(metric(applyHubRelease(reader, incomeProjection())).nextCheck).toBeUndefined();
    const next = applyHubRelease(reader, incomeProjection({ nextReleaseOn: "2033-09-15" }));
    expect(metric(next)).toMatchObject({ nextCheck: "2033-09-15", nextCheckLabel: "Next release" });
    expect(seed(next).releaseCalendar).toContainEqual(
      expect.objectContaining({ date: "2033-09-15", label: "2032 ACS 1-year estimates (income, rent, uninsured)" }),
    );
    expect(metric(applyHubRelease(reader, incomeProjection({}, { year: 2025 }))).nextCheck).toBe("2027-09-01");
  });

  it("can stand beside an approved median rent, and the later release date stays in the shared calendar", () => {
    const income = incomeProjection({ nextReleaseOn: "2032-09-15" }, { year: 2030 }),
      rent = rentProjection({ nextReleaseOn: "2033-09-15" });
    for (const [first, second] of [
      [income, rent],
      [rent, income],
    ]) {
      const html = applyHubRelease(applyHubRelease(reader, first), second);
      expect(html).toContain("<td>$130,250</td>");
      expect(html).toContain("<td>$2,101/mo</td>");
      expect(
        seed(html).releaseCalendar.find((row: { dataset: string }) => row.dataset === "medianincome"),
      ).toMatchObject({ date: "2033-09-15", label: "2032 ACS 1-year estimates (income, rent, uninsured)" });
    }
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "medianincome");
    const html = applyHubRelease(reader, incomeProjection());
    expect(others(html)).toEqual(others(reader));
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "medianincome" && page.snapshot === snapshot)!.html;
    const dated = pages.flatMap((page) =>
      page.id === "medianincome" && page.snapshot?.endsWith("/chart") ? [page.snapshot] : [],
    );
    expect(dated.length).toBeGreaterThan(0);
    for (const snapshot of dated)
      expect((await embed(`?revision=${snapshot.slice(0, 10)}`, html)).html).toBe(built(snapshot));
    expect((await embed("", reader)).html).toBe(built());
    expect((await embed("number/", reader)).html).toBe(built("number"));
  });
});

describe("Data Hub household income releases that Boardwalk refuses", () => {
  const { release } = incomeProjection();
  const [before, now] = release.points;
  const { comparators } = release;
  const other = (changes: Partial<(typeof comparators)[number]>) => ({
    comparators: comparators.map((row, index) => (index === 1 ? { ...row, ...changes } : row)),
  });
  it.each([
    ["five years", { period: { ...release.period, start: "2027-01-01" } }, "period"],
    ["another website", { source: { ...release.source, url: "https://example.org/income" } }, "source.url"],
    ["no margin", { marginOfError: undefined }, "marginOfError"],
    ["a margin above 10 percent", { marginOfError: 13_026 }, "value"],
    ["a monthly income", { value: 10_854 }, "value"],
    ["no year before", { points: [now] }, "points"],
    ["three years", { points: [{ ...before, period: "2029-01-01" }, before, now] }, "points"],
    ["another value in the newest year", { points: [before, { ...now, value: 130_000 }] }, "points"],
    ["a gap before the survey year", { points: [{ ...before, period: "2029-01-01" }, now] }, "points.0"],
    ["a year before without its margin", { points: [{ period: before.period, value: before.value }, now] }, "points.0"],
    ["a large change", { points: [{ ...before, value: 104_000 }, now] }, "points"],
    ["two comparisons", { comparators: comparators.slice(1) }, "comparators"],
    ["a comparison without a margin", other({ marginOfError: undefined }), "comparators.1"],
    [
      "a comparison from another page",
      other({ source: { ...release.source, url: "https://data.census.gov/other" } }),
      "comparators.1",
    ],
    ["categories", { breakdowns: [{ title: "Size", rows: [{ label: "One", value: 60_000 }] }] }, "breakdowns"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    const figure = incomeProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    if (field !== "breakdowns") expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });
});

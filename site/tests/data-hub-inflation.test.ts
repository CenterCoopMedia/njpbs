// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { INFLATION_RATES, inflationProjection } from "./fixtures/hub-inflation";
import { jobsProjection } from "./fixtures/hub-jobs";
import { unemploymentProjection } from "./fixtures/hub-unemployment";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "inflationmetro");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/inflationmetro/embed/${path}`),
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
    click('#metric-inflationmetro [data-open-figure="inflationmetro"]');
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
const ending = (...last: (number | null)[]) => [...INFLATION_RATES.slice(0, -last.length), ...last];
const HISTORY = '#metric-inflationmetro [data-metro-view="history"]';
// Text and dates that only the compiled record has.
const COMPILED = /4\.5|3\.7 percent|0\.8|September|Sep\.|2026-09-|20261014|10142026|2026-11-09|November 9/;

describe("Data Hub metro inflation from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...inflationProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(inflationProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, inflationProjection());
    expect(html).toContain(
      '<tr><th scope="row">Inflation in the New York–Newark metro area</th><td>5.2%</td><td>12 months ending April 2027</td><td><a href="https://www.bls.gov/example-metro.htm">Example statistics bureau, Metro prices</a> · Example &lt;credit&gt;</td></tr>',
    );
    const finding = html.match(/<li data-latest-metric="inflationmetro">[\s\S]*?<\/li>/)![0];
    for (const text of [
      "Source released May 12, 2027",
      "Metro prices rose 5.2% over 12 months",
      "U.S. prices rose 3.6%",
    ])
      expect(finding).toContain(text);
    const page = mount(html);
    try {
      const card = page.text("#metric-inflationmetro");
      for (const text of [
        "5.2%",
        "12 months ending April 2027",
        "The metro rate is 1.6 percentage points above the national rate.",
        "April 2027 annual CPI-U rates by geography",
        "Price survey <basket>.",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      expect(page.text('#stats-overview [href="#metric-inflationmetro"]')).toContain("U.S. annual inflation: 3.6%");
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(14);
      expect(csv[0]).toMatch(/,"method_note","credit"$/);
      expect(csv[1]).toContain('"2026-05"');
      expect(csv.find((line) => line.includes('"2026-10"'))).toContain(
        '"2026-10","New York–Newark–Jersey City, NY–NJ–PA multi-state metropolitan area","",',
      );
      expect(csv.at(-1)).toContain('"national","2027-04","United States","3.6"');
      const svg = await page.download("svg");
      for (const text of [
        ">5.2%<",
        "April 2027: NY–Newark metro vs. U.S.",
        "Checked May 12, 2027.",
        "Example &lt;credit&gt;",
      ])
        expect(svg).toContain(text);
      const json = JSON.stringify(JSON.parse(await page.download("json")).metric);
      expect(json).toContain('"usAnnualRate":3.6');
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;. Latest published figure.");
      for (const text of [card, svg, json, file, finding]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain("<strong>5.2%</strong> · 12 months ending April 2027");
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
    } finally {
      await page.close();
    }
  });

  it("draws the history across two years with a gap for a missing month", async () => {
    const page = mount(applyHubRelease(reader, inflationProjection()));
    try {
      page.click(HISTORY);
      const card = page.text("#metric-inflationmetro");
      for (const text of [
        "How metro inflation changed from May 2026 to April 2027",
        "not seasonally adjusted · May 2026–April 2027",
        "No rate is available for October 2026; a gap in the line is not a zero.",
        "Not reported",
      ])
        expect(card).toContain(text);
      expect(page.count("#metric-inflationmetro .metro-cpi-svg circle")).toBe(11);
      expect(page.count("#metric-inflationmetro .metro-cpi-data tbody tr")).toBe(12);
      const svg = await page.download("svg");
      expect(svg).toContain("May 2026–Apr. 2027: metro area annual inflation");
      expect(svg.match(/<path d="([^"]+)"/)![1].match(/M/g)).toHaveLength(2);
      expect(svg).toContain("2026-10 not reported");
    } finally {
      await page.close();
    }
  });

  it("moves the first rate away from an axis label at the same height", async () => {
    const anchor = async (html: string, rate: string) => {
      const page = mount(html);
      try {
        page.click(HISTORY);
        return (await page.download("svg")).match(
          new RegExp(`font-size="19"[^>]*text-anchor="(\\w+)"[^>]*>${rate}%<`),
        )![1];
      } finally {
        await page.close();
      }
    };
    // The history starts at 3.6%, next to the 4% label. The built-in history starts at 2.9%.
    expect(await anchor(applyHubRelease(reader, inflationProjection()), "3\\.6")).toBe("start");
    expect(await anchor(reader, "2\\.9")).toBe("middle");
  });

  it.each([
    ["the same rate as the U.S.", ending(3.6), 3.6, "The metro rate is the same as the national rate."],
    ["a rate below the U.S.", ending(3.5), 3.6, "The metro rate is 0.1 percentage point below the national rate."],
    ["a difference of one point", ending(4.6), 3.6, "The metro rate is 1.0 percentage point above the national rate."],
    ["no inflation", ending(0), 0.4, "The metro rate is 0.4 percentage point below the national rate."],
    ["a rate above the 6% axis", ending(6.1), 3.6, "2.5 percentage points above"],
    ["a rate far above the 6% axis", ending(12.4), 13.1, "0.7 percentage point below"],
    ["exactly 12 months", INFLATION_RATES.slice(-12), 3.6, "above"],
    ["two rates", [...Array(12).fill(null), 3.1, 5.2], 3.6, "above"],
  ] as [string, (number | null)[], number, string][])(
    "draws the same embed as the page for %s",
    async (_name, rates, us, text) => {
      const html = applyHubRelease(reader, inflationProjection({}, { rates, us }));
      const page = mount(html);
      try {
        const served = (await embed("", html)).html;
        expect(main(served)).toBe(main(page.preview("chart")));
        expect(main(served)).toContain(text);
        expect(metric(html).insight).toContain(text);
        page.click(HISTORY);
        const card = page.text("#metric-inflationmetro");
        expect(card + main(served)).not.toMatch(/NaN|undefined|null|require source review/);
        for (const [, y] of served.matchAll(/<rect x="230\.0" y="[\d.]+" width="([\d.]+)"/g))
          expect(Number(y)).toBeLessThanOrEqual(570);
      } finally {
        await page.close();
      }
    },
  );

  it("keeps the embed colors of the built figure", async () => {
    const fills = (html: string) => [...html.matchAll(/<(?:rect|text) [^>]*fill="([^"]+)"/g)].map((match) => match[1]);
    const served = (await embed("", applyHubRelease(reader, inflationProjection()))).html;
    expect(fills(served)).toEqual(fills((await embed("", reader)).html));
  });

  it("lists the next report from the release, or keeps a planned date until the source publishes", () => {
    const rows = (html: string) =>
      seed(html).releaseCalendar.filter((row: { dataset: string }) => row.dataset === "inflationmetro");
    expect(rows(applyHubRelease(reader, inflationProjection()))).toEqual([]);
    const planned = applyHubRelease(reader, inflationProjection({ nextReleaseOn: "2027-06-10" }));
    expect(rows(planned)).toMatchObject([{ date: "2027-06-10", label: "May 2027 CPI national and metro index" }]);
    expect(metric(planned)).toMatchObject({ nextCheck: "2027-06-10", nextCheckLabel: "Next release" });
    const early = applyHubRelease(reader, inflationProjection({ releasedOn: "2026-11-01" }));
    expect(rows(early)).toEqual(rows(reader));
    expect(metric(early).nextCheck).toBe("2026-11-10");
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "inflationmetro");
    const html = applyHubRelease(reader, inflationProjection());
    expect(others(html)).toEqual(others(reader));
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "inflationmetro" && page.snapshot === snapshot)!.html;
    for (const revision of ["2026-11-09", "2026-12-22"])
      expect((await embed(`?revision=${revision}`, html)).html).toBe(built(`${revision}/chart`));
    expect((await embed("", reader)).html).toBe(built());
  });

  it("can stand beside a jobs release", () => {
    const html = [jobsProjection(), inflationProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>+5,300 jobs</td>");
    expect(html).toContain("<td>5.2%</td><td>12 months ending April 2027</td>");
  });
});

describe("Data Hub inflation releases that Boardwalk refuses", () => {
  const release = inflationProjection().release;
  const [us] = release.comparators;
  const changed = (index: number, change: object) => ({
    points: release.points.map((point, place) => (place === index ? { ...point, ...change } : point)),
  });
  it.each([
    ["a period of 12 months", { period: { ...release.period, start: "2026-05-01" } }, "period.start"],
    ["a seasonally adjusted series", { adjustment: "seasonally_adjusted" }, "adjustment"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["fewer than 12 months", { points: release.points.slice(-11) }, "points"],
    ["a month left out", { points: release.points.filter((_, index) => index !== 5) }, "points"],
    ["a date inside a month", changed(0, { period: "2026-03-15" }), "points"],
    ["an index level", changed(3, { value: 345.6 }), "points"],
    ["a rate with two decimal places", changed(3, { value: 3.25 }), "points"],
    ["falling prices", changed(3, { value: -0.4 }), "points"],
    ["a value from another month", { value: 3.3 }, "value"],
    ["an older newest month", { points: release.points.slice(0, -1) }, "value"],
    ["no U.S. rate", { comparators: [] }, "comparators"],
    ["two U.S. rates", { comparators: [us, us] }, "comparators"],
    [
      "a U.S. rate for another month",
      { comparators: [{ ...us, period: { start: "2027-03-01", end: "2027-03-31", label: "" } }] },
      "comparators",
    ],
    ["a seasonally adjusted U.S. rate", { comparators: [{ ...us, adjustment: "seasonally_adjusted" }] }, "comparators"],
    ["categories", { breakdown: { title: "By item", rows: [{ label: "Food", value: 3 }] } }, "breakdown"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    expect(hubReleaseProblem(inflationProjection(changes).release)).toMatch(new RegExp(`^${field}: `));
  });

  it("does not take another metro area for this figure", () => {
    const other = { ...release, geography: { level: "metro" as const, code: "37980", label: "Philadelphia" } };
    expect(hubReleaseProblem(other)).toBeNull();
    expect(() => applyHubRelease(reader, { ...inflationProjection(), release: other })).toThrow("does not describe");
  });
});

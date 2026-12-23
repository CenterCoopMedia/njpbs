// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubSectionHtml } from "../src/lib/data-hub-composition-render";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { JOBS_CHANGES, JOBS_INDUSTRIES, jobsProjection } from "./fixtures/hub-jobs";
import { unemploymentProjection } from "./fixtures/hub-unemployment";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "industryjobs");
const featured = (html: string) => html.match(/<article class="featured-finding"[\s\S]*?<\/article>/)![0];

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/industryjobs/embed/${path}`),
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
    click('#metric-industryjobs [data-open-figure="industryjobs"]');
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
const main = (html: string) => html.match(/<main>[\s\S]*<\/main>/)![0];
const ending = (...last: (number | null)[]) => [...JOBS_CHANGES.slice(0, -last.length), ...last];
const industries = (...values: number[]): [string, number][] =>
  values.map((value, index) => [`Industry ${index + 1}`, value]);
// Text and dates that only the compiled record has.
const COMPILED = /2,700|2,300|4,374,500|November|October|2026-12-17|Dec\.? 17|ten sector/;

describe("Data Hub jobs by industry from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...jobsProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(jobsProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, jobsProjection());
    expect(html).toContain(
      '<tr><th scope="row">Jobs gained and lost by industry</th><td>+5,300 jobs</td><td>April 2027 · seasonally adjusted monthly change</td><td><a href="https://www.nj.gov/labor/example.shtml">Example labor department, Monthly jobs report</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      const card = page.text("#metric-industryjobs");
      for (const text of [
        "+5,300 jobs",
        "payroll employment rose by 5,300 jobs in April",
        "Private education and health services had the largest gain: 3,200 jobs. Financial activities had the largest loss: 1,500 jobs.",
        "March change",
        "−1,200 jobs",
        "March level: 4,394,700 jobs",
        "4,400,000 jobs",
        "Compared with April 2026",
        // The last twelve changes add up to this.
        "+9,600 jobs",
        "4,390,400 in April 2026",
        "Across 10 reported sectors",
        "The sectors above sum to the official statewide net change.",
        "Employer survey <sample>.",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      expect(page.text("#metric-industryjobs tbody tr:first-child th")).toBe("Private education and health services");
      expect(page.text("#metric-industryjobs tbody tr:last-child th")).toBe("Financial activities");
      expect(page.text('#stats-overview [href="#metric-industryjobs"]')).toContain("March change: −1,200 jobs");
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv[0]).toMatch(/,"method_note","credit"$/);
      expect(csv.filter((line) => line.startsWith('"industry_monthly_change"'))).toHaveLength(10);
      expect(csv.slice(1).every((line) => line.endsWith(',"Employer survey <sample>.","Example <credit>"'))).toBe(true);
      // A gain in words opens with a plus sign, so a spreadsheet must read it as text.
      expect(csv.find((line) => line.includes("Compared with"))).toContain(`"'+9,600 jobs"`);
      const svg = await page.download("svg");
      expect(svg).toContain("Example &lt;credit&gt;");
      expect(svg).toContain("10 industry sector changes sum to +5,300 jobs; NOT");
      const json = await page.download("json");
      expect(JSON.parse(json).metric.value).toBe(5300);
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;. Latest published figure.");
      for (const text of [JSON.stringify(JSON.parse(json).metric), card, svg, file, csv.join(), featured(html)])
        expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain('<p class="value">+5,300 jobs</p>');
        expect(served.html).not.toMatch(/<script/);
        expect(served.html).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
    } finally {
      await page.close();
    }
  });

  it("updates the featured finding with and without JavaScript", async () => {
    const html = applyHubRelease(reader, jobsProjection());
    const article = featured(html);
    for (const text of [
      '<h2 id="featured-title">April payrolls rose by 5,300 jobs</h2>',
      "rose by <strong>5,300 jobs in April</strong>",
      "<dt>Private education and health services</dt><dd>+3,200 jobs<span>April 2027 · seasonally adjusted</span></dd>",
      "Source released May 20, 2027 · Figures checked May 20, 2027.",
      "Example &lt;credit&gt;",
    ])
      expect(article).toContain(text);
    // A Page with its own section order prints this copy for readers without JavaScript.
    const copy = dataHubSectionHtml(html, { sectionId: "featured", heading: "", introduction: "" }, 2);
    expect(copy).toContain("5,300 jobs in April");
    expect(copy).not.toMatch(COMPILED);
    const page = mount(html);
    try {
      expect(page.count("#featured-plot .nj-industry-table tbody tr")).toBe(10);
      page.click('#featured-finding [data-focus-metric="industryjobs"]');
      expect(page.text("#v7-focus-dialog")).toContain("Example <credit>");
      expect(page.text("#v7-focus-dialog")).not.toMatch(COMPILED);
    } finally {
      await page.close();
    }
  });

  it.each([
    ["a loss", ending(-5300), industries(-7000, 1700)],
    ["no change", ending(0, 0), industries(0, 0)],
    ["a missing prior month", ending(null, 5300), JOBS_INDUSTRIES],
    ["a missing month in the year", ending(null, 200, -1200, 5300), JOBS_INDUSTRIES],
    ["exactly 12 months", JOBS_CHANGES.slice(-12), JOBS_INDUSTRIES],
    ["industry changes that differ by rounding", ending(5300), industries(3000, 2400)],
    ["a change larger than the built-in scale", ending(-98100), industries(-98000, -200, 100)],
    ["24 industries", ending(2400), industries(...Array(24).fill(100))],
    [
      "an industry name with markup",
      ending(5300),
      [
        ["<b>A</b>", 5000],
        ["B & C", 300],
      ],
    ],
  ] as [string, (number | null)[], [string, number][]][])(
    "draws the same embed as the page for %s",
    async (_name, jobs, rows) => {
      const html = applyHubRelease(reader, jobsProjection({}, { jobs, industries: rows }));
      const page = mount(html);
      try {
        const served = (await embed("", html)).html;
        expect(main(served)).toBe(main(page.preview("chart")));
        expect(main(served)).not.toMatch(/NaN|undefined|null|<b>/);
        for (const [, width] of served.matchAll(/style="width:([\d.]+)%"/g))
          expect(Number(width)).toBeLessThanOrEqual(100);
      } finally {
        await page.close();
      }
    },
  );

  it("leaves out a comparison that a missing month makes unknown", () => {
    const labels = (jobs: (number | null)[]) =>
      metric(applyHubRelease(reader, jobsProjection({}, { jobs }))).comparisonsPublic.map(
        (row: { label: string }) => row.label,
      );
    expect(labels(JOBS_CHANGES)).toEqual(["March change", "April payroll employment", "Compared with April 2026"]);
    expect(labels(ending(null, 5300))).toEqual(["April payroll employment"]);
    expect(labels(ending(null, -1200, 5300))).toEqual(["March change", "April payroll employment"]);
  });

  it("says when rounding leaves a difference", async () => {
    const html = applyHubRelease(reader, jobsProjection({}, { industries: industries(3000, 2400) }));
    const page = mount(html);
    try {
      expect(page.text("#metric-industryjobs tfoot")).toContain("+5,300");
      expect(page.text("#metric-industryjobs")).toContain(
        "they do not add up exactly to the official statewide net change",
      );
      expect((await page.download("svg")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain(
        "sum to +5,400 jobs because each is rounded separately",
      );
    } finally {
      await page.close();
    }
  });

  it.each([
    [
      industries(300, 300, -100),
      "Industry 1 and Industry 2 had the largest gains: 300 jobs each. Industry 3 had the largest loss: 100 jobs.",
    ],
    [industries(100, 100, 100), "3 industries had the largest gains: 100 jobs each."],
    [industries(-100, 0), "Industry 1 had the largest loss: 100 jobs."],
    [industries(0, 0), "No industry gained or lost jobs."],
  ] as [[string, number][], string][])("names the largest changes (%#)", (rows, text) => {
    const total = rows.reduce((sum, [, value]) => sum + value, 0);
    const html = applyHubRelease(reader, jobsProjection({}, { jobs: ending(total), industries: rows }));
    expect(metric(html).insight).toBe(`${text} Industry sectors are not occupations.`);
    if (total === 0) expect(featured(html)).toContain("April payrolls did not change</h2>");
  });

  it("shows the next report from the release, or keeps the planned date until the source publishes", () => {
    expect(metric(applyHubRelease(reader, jobsProjection())).nextCheck).toBeUndefined();
    expect(metric(applyHubRelease(reader, jobsProjection({ nextReleaseOn: "2027-06-17" })))).toMatchObject({
      nextCheck: "2027-06-17",
      nextCheckLabel: "Next release",
    });
    expect(metric(applyHubRelease(reader, jobsProjection({ releasedOn: "2026-12-18" }))).nextCheck).toBe("2027-01-21");
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "industryjobs");
    const html = applyHubRelease(reader, jobsProjection());
    expect(others(html)).toEqual(others(reader));
    expect(seed(html).releaseCalendar).toEqual(seed(reader).releaseCalendar);
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "industryjobs" && page.snapshot === snapshot)!.html;
    for (const revision of ["2026-11-09", "2026-12-22"])
      expect((await embed(`?revision=${revision}`, html)).html).toBe(built(`${revision}/chart`));
    expect((await embed("", reader)).html).toBe(built());
    expect((await embed("number/", reader)).html).toBe(built("number"));
  });

  it("can stand beside an unemployment release", () => {
    const html = [jobsProjection(), unemploymentProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>+5,300 jobs</td>");
    expect(html).toContain("<td>5.3%</td><td>April 2027</td>");
  });
});

describe("Data Hub jobs releases that Boardwalk refuses", () => {
  const release = jobsProjection().release;
  const [level] = release.comparators;
  const rows = release.breakdowns![0].rows;
  it.each([
    ["a quarter", { period: { ...release.period, end: "2027-06-30" } }, "period.start"],
    ["an unadjusted series", { adjustment: "not_seasonally_adjusted" }, "adjustment"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["fewer than 12 months", { points: release.points.slice(-11) }, "points"],
    ["a month left out", { points: release.points.filter((_, index) => index !== 5) }, "points"],
    [
      "a date inside a month",
      { points: release.points.map((point, index) => (index ? point : { ...point, period: "2026-03-15" })) },
      "points",
    ],
    [
      "a change that is not in whole hundreds",
      { points: release.points.map((point, index) => (index === 3 ? { ...point, value: 5.3 } : point)) },
      "points",
    ],
    ["a value from another month", { value: -1200 }, "value"],
    ["an older newest month", { points: release.points.slice(0, -1) }, "value"],
    ["no payroll level", { comparators: [] }, "comparators"],
    ["two payroll levels", { comparators: [level, level] }, "comparators"],
    ["a payroll level in thousands", { comparators: [{ ...level, value: 4400 }] }, "comparators"],
    [
      "a payroll level for another month",
      { comparators: [{ ...level, period: { start: "2027-03-01", end: "2027-03-31", label: "" } }] },
      "comparators",
    ],
    [
      "a payroll level from another website",
      { comparators: [{ ...level, source: { ...level.source, url: "https://example.org/" } }] },
      "comparators",
    ],
    ["two lists of industries", { breakdowns: [...release.breakdowns!, { title: "Again", rows }] }, "breakdowns"],
    ["no industries", { breakdowns: undefined }, "breakdowns"],
    ["one industry", { breakdowns: [{ title: "One", rows: [{ label: "All", value: 5300 }] }] }, "breakdowns"],
    [
      "a missing industry",
      { breakdowns: [{ title: "Nine", rows: rows.filter((_, index) => index !== 6) }] },
      "breakdowns",
    ],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    const figure = jobsProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });

  it("does not take a dataset of payroll levels for this figure", () => {
    const levels = { ...release, source: { ...release.source, seriesId: "SMS34000000000000001" } };
    expect(hubReleaseProblem(levels)).toBeNull();
    expect(() => applyHubRelease(reader, { ...jobsProjection(), release: levels })).toThrow("does not describe");
  });
});

// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { absenceProjection, GRADES, RATES } from "./fixtures/hub-absence";
import { jobsProjection } from "./fixtures/hub-jobs";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "schoolabsence");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/schoolabsence/embed/${path}`),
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
    click('#metric-schoolabsence [data-open-figure="schoolabsence"]');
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
// The page stylesheet supplies the colors, so compare the documents without them.
const main = (html: string) => html.replace(/(fill|stroke)="[^"]*"/g, "").match(/<main>[\s\S]*<\/main>/)![0];
// Rates and years that only the compiled record has. The change of rules in 2024–25 stays in the text.
const COMPILED =
  /14\.4|17\.8|21\.0|11\.2%|14\.9|10\.6% |2023|2018|2025–26|Database_|ChronicAbs|May 7|Oct\.? 20|student counts/;

describe("Data Hub chronic absence rate from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...absenceProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(absenceProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, absenceProjection());
    expect(html).toContain(
      '<tr><th scope="row">Students chronically absent</th><td>12.2%</td><td>2030–31 school year</td><td><a href="https://www.nj.gov/education/example.xlsx">Example education department, State detail file</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      const card = page.text("#metric-schoolabsence");
      for (const text of [
        "Chronic absenteeism by grade, 2030–31",
        "The dashed line is the 12.2% rate for all students in grades K–12, not a grade.",
        "Rates were highest in grade 12 (22.5%) and lowest in grade 4 (10.3%).",
        "The statewide rate was 12.2% in 2030–31, 0.8 percentage point lower than the 13.0% in 2029–30.",
        "2029–30 statewide rate",
        "Same inclusion rules as 2030–31",
        "−0.8 percentage point",
        "12.2% minus 13.0%; not a relative percentage change",
        "Rates before 2024–25",
        "Source: Example education department, State detail file",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      page.click('#metric-schoolabsence [data-focus-metric="schoolabsence"]');
      const larger = page.text("#v7-focus-dialog");
      expect(larger).toContain("Chronic absenteeism by grade, 2030–31");
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv[0]).toMatch(/,"method_note","credit"$/);
      expect(csv.filter((line) => line.startsWith('"grade_rate"'))).toHaveLength(13);
      expect(csv).toContain(
        '"grade_rate","Grade 12","22.5","%","2030–31 school year","Example education department, State detail file","https://www.nj.gov/education/example.xlsx","state_rate_by_grade","Ten percent of days <sample>.","Example <credit>"',
      );
      const svg = await page.download("svg");
      for (const text of ["by grade, 2030–31", "2030–31 school year", "Example &lt;credit&gt;", "Apr 10, 2032"])
        expect(svg).toContain(text);
      const json = JSON.parse(await page.download("json")).metric;
      expect(json.gradeRates.map((row: { rate: number }) => row.rate)).toEqual(GRADES);
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;. Latest published figure.");
      expect(file).toContain("Ten percent of days &lt;sample&gt;.");
      for (const text of [JSON.stringify(json), card, larger, svg, file, csv.join()])
        expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain('<p class="value">12.2%</p>');
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
    } finally {
      await page.close();
    }
  });
});

describe("Data Hub chronic absence words and scales", () => {
  const flat = (rate: number) => GRADES.map(() => rate);
  it.each([
    ["a higher rate", 13, 14.5, GRADES, "1.5 percentage points higher than the 13.0%", "+1.5 percentage points", "25%"],
    ["the same rate", 13, 13, GRADES, "the same as in 2029–30", "No change", "25%"],
    ["one point", 13, 14, GRADES, "1.0 percentage point higher", "+1.0 percentage point", "25%"],
    [
      "high rates",
      38,
      41.5,
      [...flat(35).slice(1), 60],
      "3.5 percentage points higher",
      "+3.5 percentage points",
      "60%",
    ],
    ["low rates", 2, 1.9, [...flat(1.5).slice(1), 4.9], "0.1 percentage point lower", "−0.1 percentage point", "5%"],
    [
      "a rate near the end of the scale",
      15,
      14.9,
      [...flat(14.8).slice(1), 15],
      "0.1 percentage point lower",
      "−0.1 percentage point",
      "15%",
    ],
  ] as [string, number, number, number[], string, string, string][])(
    "draws the same embed as the page for %s",
    async (_name, before, now, grades, insight, change, end) => {
      const html = applyHubRelease(
        reader,
        absenceProjection(
          {},
          [
            [2030, before],
            [2031, now],
          ],
          grades,
        ),
      );
      expect(metric(html).insight).toContain(insight);
      expect(metric(html).comparisonsPublic[1].value).toBe(change);
      const page = mount(html);
      try {
        const served = main((await embed("", html)).html);
        expect(served).toBe(main(page.preview("chart")));
        expect(served).not.toMatch(/NaN|undefined|null/);
        // The last axis label is the end of the scale.
        expect([...served.matchAll(/>(\d+%)<\/text>/g)].at(-1)![1]).toBe(end);
      } finally {
        await page.close();
      }
    },
  );

  it("uses the colors of the built chart", async () => {
    const colors = (html: string) =>
      [...html.matchAll(/<(text|rect|line) [^>]*?(?:fill|stroke)="([^"]*)"/g)].map((match) => match[1] + match[2]);
    // The rates of this release have the same scale as the built ones.
    const html = applyHubRelease(reader, absenceProjection());
    expect(colors((await embed("", html)).html)).toEqual(colors((await embed("", reader)).html));
    expect(new Set(colors((await embed("", html)).html)).size).toBeGreaterThan(4);
  });

  it("names every grade that has the highest or the lowest rate", async () => {
    const grades = [20, 13, 12, 11, 10, 10, 10, 12, 13, 14, 15, 16, 20];
    const served = await embed("", applyHubRelease(reader, absenceProjection({}, RATES, grades)));
    expect(served.html).toContain(
      "Rates were highest in kindergarten and grade 12 (20.0%) and lowest in grade 4, grade 5 and grade 6 (10.0%).",
    );
  });

  it("keeps the earlier published rates beside a release for the first school year", async () => {
    const html = applyHubRelease(reader, absenceProjection({ releasedOn: "2026-12-23" }, [[2025, 14.3]]));
    expect(metric(html).comparisonsPublic).toEqual(metric(reader).comparisonsPublic);
    expect(metric(html).insight).toBe(metric(reader).insight);
    expect(metric(html).nextCheck).toBe("2027-05-01");
    expect(metric(html).gradeYear).toBe("2024–25");
    const page = mount(html);
    try {
      expect(main((await embed("", html)).html)).toBe(main(page.preview("chart")));
    } finally {
      await page.close();
    }
  });
});

describe("Data Hub chronic absence beside the rest of the page", () => {
  it("shows the next rates from the release, or keeps the planned date until the source publishes", () => {
    const row = (html: string) =>
      seed(html).releaseCalendar.find((item: { dataset: string }) => item.dataset === "schoolabsence");
    const plain = applyHubRelease(reader, absenceProjection());
    expect(metric(plain).nextCheck).toBeUndefined();
    expect(metric(plain).nextReleaseLabel).toBeUndefined();
    expect(row(plain)).toBeUndefined();
    const dated = applyHubRelease(reader, absenceProjection({ nextReleaseOn: "2033-04-08" }));
    expect(metric(dated)).toMatchObject({ nextCheck: "2033-04-08", nextCheckLabel: "Next release" });
    expect(row(dated)).toMatchObject({
      date: "2033-04-08",
      type: "confirmed",
      publicLabel: "2031–32 chronic absence rate",
    });
    const early = applyHubRelease(reader, absenceProjection({ releasedOn: "2026-12-23" }, [[2025, 14.3]]));
    expect(row(early)).toEqual(row(reader));
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "schoolabsence");
    const html = applyHubRelease(reader, absenceProjection());
    expect(others(html)).toEqual(others(reader));
    const saved = pages.filter((page) => page.id === "schoolabsence" && /^\d.*chart$/.test(page.snapshot ?? ""));
    expect(saved.length).toBeGreaterThan(0);
    for (const page of saved)
      expect((await embed(`?revision=${page.snapshot!.slice(0, 10)}`, html)).html).toBe(page.html);
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "schoolabsence" && page.snapshot === snapshot)!.html;
    expect((await embed("", reader)).html).toBe(built());
    expect((await embed("number/", reader)).html).toBe(built("number"));
  });

  it("can stand beside a jobs release", () => {
    const html = [absenceProjection(), jobsProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>12.2%</td>");
    expect(html).toContain("<td>+5,300 jobs</td>");
  });
});

describe("Data Hub chronic absence releases that Boardwalk refuses", () => {
  const release = absenceProjection().release;
  const { points } = release;
  const { rows } = release.breakdowns![0];
  const list = (next: typeof rows) => ({ breakdowns: [{ title: "Rate by grade", rows: next }] });
  const refused = (rates: [number, number][]) => absenceProjection({}, rates).release;
  it.each([
    ["a calendar year", { period: { start: "2031-01-01", end: "2031-12-31", label: "" } }, "period"],
    ["a school year under the old rules", refused([[2024, 14.9]]), "period"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["no year before", { points: points.slice(1) }, "points"],
    ["a missing year", { points: [{ period: "2029-06-30", value: 13 }, points[1]] }, "points"],
    [
      "a year under the old rules",
      refused([
        [2024, 14.9],
        [2025, 14.4],
      ]),
      "points",
    ],
    ["another date", { points: [{ ...points[0], period: "2030-07-01" }, points[1]] }, "points"],
    ["an empty value", { points: [{ ...points[0], value: null, missingReason: "None" }, points[1]] }, "points"],
    [
      "a share",
      refused([
        [2030, 0.13],
        [2031, 0.12],
      ]),
      "points",
    ],
    [
      "two decimals",
      refused([
        [2030, 13],
        [2031, 12.25],
      ]),
      "points",
    ],
    ["a value from another year", { value: 13 }, "value"],
    ["no categories", { breakdowns: undefined }, "breakdowns"],
    ["two lists", { breakdowns: [release.breakdowns![0], { title: "Other", rows }] }, "breakdowns"],
    ["a missing grade", list(rows.slice(1)), "breakdowns"],
    ["pre-kindergarten", list([...rows, { label: "Pre-K", value: 30 }]), "breakdowns"],
    ["another name for a grade", list([{ label: "K", value: 19.4 }, ...rows.slice(1)]), "breakdowns"],
    ["a grade rate of zero", list([{ ...rows[0], value: 0 }, ...rows.slice(1)]), "breakdowns"],
    [
      "a statewide rate below every grade",
      refused([
        [2030, 13],
        [2031, 10.2],
      ]),
      "breakdowns",
    ],
    [
      "a statewide rate above every grade",
      refused([
        [2030, 13],
        [2031, 22.6],
      ]),
      "breakdowns",
    ],
    [
      "a comparison",
      {
        comparators: [
          {
            label: "Other",
            unit: "percent",
            value: 20,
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
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    const figure = absenceProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });

  it("refuses a margin of error, which the figure does not show", () => {
    expect(hubReleaseProblem({ ...release, marginOfError: 0.1 })).toMatch(/^marginOfError: /);
  });
  it("does not take a dataset of student counts for this figure", () => {
    expect(hubReleaseProblem({ ...release, unit: "people" })).toBeNull();
  });
});

// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { graduationProjection } from "./fixtures/hub-graduation";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "graduation");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/graduation/embed/${path}`),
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
    click('#metric-graduation [data-open-figure="graduation"]');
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
const main = (html: string) => html.replace(/(fill|stroke)="[^"]*"/g, "").match(/<main>[\s\S]*<\/main>/)![0];
// Rates, classes and words that only the compiled record has.
const COMPILED = /91\.8|90\.9|91\.1|91\.3|88\.9|82\.4|202[1-6]|November|Nov\.|press|announcement/;

describe("Data Hub graduation rate from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...graduationProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(graduationProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, graduationProjection());
    expect(html).toContain(
      '<tr><th scope="row">Four-year high school graduation rate</th><td>81.9%</td><td>Class of 2031 · state four-year adjusted cohort</td><td><a href="https://www.nj.gov/education/example.shtml">Example education agency, Cohort rates</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      // Related stories have their own dates.
      const read = () => page.text("#metric-graduation").split("Related reporting")[0];
      const card = read();
      for (const text of [
        "Class of 2031: 81.9% · +0.5 percentage point since the class of 2030 and +1.8 percentage points since the class of 2027.",
        "Class of 2027 through 2031 · change in percentage points",
        "The zero reference is the class of 2027 rate (80.1%).",
        "Change since 2027",
        "202980.2%+0.1 pp",
        "Definition and limitations",
        "State calculation <sample>.",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      expect(metric(html).insight).toBe(
        "The state four-year graduation rate was 81.9% for the class of 2031, 1.8 percentage points higher than the 80.1% for the class of 2027. Rates reflect the same state calculation, not federal or five-year cohort rates.",
      );
      expect(
        metric(html).comparisonsPublic.map((row: { label: string; value: string }) => [row.label, row.value]),
      ).toEqual([
        ["Class of 2027 · state four-year rate", "80.1%"],
        ["Change from class of 2027 to 2031", "+1.8 percentage points"],
        ["2031 economically disadvantaged students", "75.5%"],
        ["2031 students with disabilities", "70.0%"],
      ]);
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(9);
      expect(csv[0]).toMatch(/"change_since_2027_percentage_points",.*"method_note","credit"$/);
      expect(csv[5]).toContain('"trend","2031","Statewide","81.9","1.8"');
      expect(csv[7]).toContain('"student_groups","2031","Economically disadvantaged","75.5",""');
      const svg = await page.download("svg");
      for (const text of [
        "81.9%",
        "Class of 2027–2031 · change since 2027",
        "2027: 80.1% · 2028: 80.5% · 2029: 80.2% · 2030: 81.4% · 2031: 81.9%.",
        "Source: Example education agency, Cohort rates.",
        "Example &lt;credit&gt;",
        "Source checked May 20, 2032.",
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
        expect(served.html).toContain("<strong>81.9%</strong>");
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
      page.click('#metric-graduation [data-graduation-view="groups"]');
      const groups = read();
      for (const text of [
        "Class of 2031 · exact state four-year rate for each group",
        "2031 state-version four-year graduation rate by student group",
        "Statewide81.9%",
        "Economically disadvantaged75.5%",
        "Students with disabilities70.0%",
      ])
        expect(groups).toContain(text);
      const image = await page.download("svg");
      expect(image).toContain("Class of 2031 · comparable state-calculated student groups");
      expect(image).toContain("economically disadvantaged students 75.5 percent");
      for (const text of [groups, image]) expect(text).not.toMatch(COMPILED);
    } finally {
      await page.close();
    }
  });

  it.each([
    ["three classes", [80, 80.4, 81]],
    ["six classes", [80, 80.4, 81, 81.2, 81.3, 82]],
    ["more classes than the chart shows", [70, 72, 80, 80.4, 81, 81.2, 81.3, 82]],
    ["a fall in every class", [84, 83.1, 82, 81.6]],
    ["a fall in the newest class", [80, 80.4, 81.9, 80.3]],
    ["a low class between two others", [82, 80.4, 81.9, 82.3]],
    ["the same rate", [80, 80, 80, 80]],
    ["the largest changes", [80, 89.9, 70.1, 89.9]],
    ["whole numbers", [80, 81, 82]],
    ["the highest rate", [98.8, 99.9, 100]],
  ])("draws the same embed as the page for %s", async (_name, rates) => {
    const html = applyHubRelease(reader, graduationProjection({}, { rates }));
    expect(metric(html).cohortRates).toHaveLength(Math.min(6, rates.length));
    const page = mount(html);
    try {
      const served = (await embed("", html)).html;
      expect(main(served)).toBe(main(page.preview("chart")));
      expect(main(served)).not.toMatch(/NaN|undefined|null|Infinity/);
      // Colors come from the built embed.
      expect(served).not.toMatch(/(?:fill|stroke)="(?:|undefined)"/);
      for (const [, width, height, marks] of served.matchAll(/viewBox="0 0 (\d+) (\d+)"[^>]*>([\s\S]*?)<\/svg>/g))
        for (const [, x, y, size, anchor, label] of marks.matchAll(
          /<text x="([\d.]+)" y="([\d.]+)"[^>]*font-size="(\d+)"[^>]*text-anchor="(\w+)"[^>]*>([^<]*)</g,
        )) {
          const length = label.length * Number(size) * 0.5;
          const start = Number(x) - { start: 0, middle: length / 2, end: length }[anchor as "start"];
          expect(start).toBeGreaterThanOrEqual(0);
          expect(start + length).toBeLessThanOrEqual(Number(width));
          expect(Number(y)).toBeGreaterThan(Number(size) * 0.7);
          expect(Number(y)).toBeLessThanOrEqual(Number(height));
        }
    } finally {
      await page.close();
    }
  });

  it.each([
    [[80, 80.4, 80.4], "no change since the class of 2030 and +0.4 percentage point since the class of 2029"],
    [[80, 81, 80], "−1.0 percentage point since the class of 2030 and no change since the class of 2029"],
    [[82, 81.5, 80.1], "−1.4 percentage points since the class of 2030 and −1.9 percentage points since"],
  ])("writes the change in words (%#)", async (rates, text) => {
    const page = mount(applyHubRelease(reader, graduationProjection({}, { rates })));
    try {
      expect(page.text("#metric-graduation")).toContain(text);
    } finally {
      await page.close();
    }
  });

  it("shows the next rates from the release, or keeps the planned date until the source publishes", () => {
    expect(metric(applyHubRelease(reader, graduationProjection())).nextCheck).toBeUndefined();
    expect(metric(applyHubRelease(reader, graduationProjection({ nextReleaseOn: "2033-05-19" })))).toMatchObject({
      nextCheck: "2033-05-19",
      nextCheckLabel: "Next release",
    });
    expect(metric(applyHubRelease(reader, graduationProjection({ releasedOn: "2027-04-30" }))).nextCheck).toBe(
      "2027-05-01",
    );
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "graduation");
    const html = applyHubRelease(reader, graduationProjection());
    expect(others(html)).toEqual(others(reader));
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "graduation" && page.snapshot === snapshot)!.html;
    for (const revision of ["2026-11-09", "2026-12-22"])
      expect((await embed(`?revision=${revision}`, html)).html).toBe(built(`${revision}/chart`));
    expect((await embed("", reader)).html).toBe(built());
    expect((await embed("number/", reader)).html).toBe(built("number"));
  });
});

describe("Data Hub graduation releases that Boardwalk refuses", () => {
  const release = graduationProjection().release;
  const { points } = release;
  const rows = release.breakdowns![0].rows;
  const rated = (index: number, value: number | null) =>
    points.map((point, at) =>
      at === index ? { ...point, value, ...(value === null ? { missingReason: "None" } : {}) } : point,
    );
  const groups = (...list: { label: string; value: number }[]) => ({ breakdowns: [{ title: "Groups", rows: list }] });
  it.each([
    ["a calendar year", { period: { start: "2031-01-01", end: "2031-12-31", label: "" } }, "period"],
    ["a period of four years", { period: { ...release.period, start: "2027-07-01" } }, "period"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["two classes", { points: points.slice(-2) }, "points"],
    ["a class left out", { points: points.filter((_, index) => index !== 2) }, "points"],
    ["a class without a rate", { points: rated(1, null) }, "points"],
    ["an older newest class", { points: points.slice(0, -1) }, "points"],
    [
      "a date inside a year",
      { points: points.map((point, index) => (index ? point : { ...point, period: "2027-01-01" })) },
      "points",
    ],
    ["two decimals", { points: rated(1, 80.55) }, "points"],
    ["a share of one", { points: rated(1, 0.805) }, "points"],
    ["more than 100 percent", { points: rated(1, 100.1) }, "points"],
    ["a change of 10 points", { points: rated(1, 90.1) }, "points"],
    ["a value from another class", { value: 81.4 }, "value"],
    ["no student groups", { breakdowns: undefined }, "breakdowns"],
    ["one student group", groups(rows[0]), "breakdowns"],
    ["another student group", groups(rows[0], { label: "Multilingual learners", value: 71 }), "breakdowns"],
    ["a student count", groups(rows[0], { ...rows[1], value: 30_000 }), "breakdowns"],
    [
      "a comparison",
      {
        comparators: [
          {
            label: "Other",
            unit: "percent",
            value: 87,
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
    const figure = graduationProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });
});

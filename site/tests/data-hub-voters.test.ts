// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { counties, REPORTS, reportUrl, votersProjection } from "./fixtures/hub-voters";
import { jobsProjection } from "./fixtures/hub-jobs";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "voterregistration");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/voterregistration/embed/${path}`),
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
    click('#metric-voterregistration [data-open-figure="voterregistration"]');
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
// Counts, dates and reports that only the compiled record has.
const COMPILED =
  /6,756|6756228|6,641|6641982|6,747|6747375|114,246|8,853|1\.72%|0\.13%|2025|2026-1|Dec\.? 1|Nov\.? [13]|December|November|svrs-reports/;

describe("Data Hub voter registration from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...votersProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(votersProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, votersProjection());
    expect(html).toContain(
      '<tr><th scope="row">Registered voters</th><td>7,070,000</td><td>May 1, 2031 snapshot</td><td><a href="https://www.nj.gov/state/elections/example-2031-05-01.pdf">Example elections office, County registration report</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      const card = page.text("#metric-voterregistration").replace(/\s+/g, " ");
      for (const text of [
        "7,070,000",
        "May 1, 2031 snapshot",
        "Active registered voters statewide as of May 1, 2031, compared with May 1, 2030 and the March 15, 2031 report.",
        "Compared with May 1, 2030+1.00%+70,000 registered voters · May 1, 2030–May 1, 2031",
        "Compared with March 15, 2031−0.42%−30,000 registered voters · March 15–May 1, 2031",
        "Registered voters by county; May 1, 2031 versus May 1, 2030",
        "Atlantic200,0000.00%200,000200,000",
        "Warren1,170,000+6.36%1,100,0001,200,000",
        "New Jersey total7,070,000+1.00%7,000,0007,100,000",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      page.click('#metric-voterregistration [data-focus-metric="voterregistration"]');
      const larger = page.text("#v7-focus-dialog");
      expect(larger).toContain("+70,000 registered voters");
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(23);
      expect(csv[0]).toMatch(
        /"county","may_1_2030","march_15_2031","may_1_2031","year_change_count".*,"method_note","credit"$/,
      );
      expect(csv.at(-1)).toBe(
        `"STATEWIDE","7000000","7100000","7070000","70000","1","-30000","-0.4225",${REPORTS.map(([date]) => `"${reportUrl(date)}"`).join()},"source-verified snapshot","Registrations <sample>.","Example <credit>"`,
      );
      const svg = await page.download("svg");
      for (const text of ["7,070,000", "Example &lt;credit&gt;", "May 10, 2031"]) expect(svg).toContain(text);
      const json = JSON.parse(await page.download("json")).metric;
      expect(json.history.map((row: { value: number }) => row.value)).toEqual(REPORTS.map(([, total]) => total));
      const file = await page.download("html");
      expect(file).toContain("Example &lt;credit&gt;. Latest published figure.");
      expect(file).toContain("Registrations &lt;sample&gt;.");
      for (const text of [JSON.stringify(json), larger, svg, file, csv.join()]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain('<p class="value">7,070,000</p>');
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
    } finally {
      await page.close();
    }
  });

  it("holds no party counts and no compiled county counts", () => {
    const [data] = seed(applyHubRelease(reader, votersProjection())).geographicDatasets;
    expect(JSON.stringify(data)).not.toMatch(/UNA|DEM|REP|party/i);
    expect(JSON.stringify(data)).not.toMatch(COMPILED);
    expect(data.rows).toHaveLength(21);
  });
});

describe("Data Hub voter registration beside the rest of the page", () => {
  it.each([
    ["one voter more", 7_000_001, "+0.00%", "+1 registered voter", "May 1, 2030–May 1, 2031"],
    ["one voter less", 6_999_999, "−0.00%", "−1 registered voter", "May 1, 2030–May 1, 2031"],
    ["the same count", 7_000_000, "No change", "The same number of registered voters", "May 1, 2030–May 1, 2031"],
  ])("draws the same embed as the page for %s", async (_name, total, value, detail, period) => {
    const html = applyHubRelease(reader, votersProjection({}, [REPORTS[0], REPORTS[1], ["2031-05-01", total]]));
    expect(metric(html).comparisonsPublic[0]).toMatchObject({ value, detail, period });
    const page = mount(html);
    try {
      const served = main((await embed("", html)).html);
      expect(served).toBe(main(page.preview("chart")));
      expect(served).not.toMatch(/NaN|undefined|null/);
    } finally {
      await page.close();
    }
  });

  it("names both years when the report before is from the year before", () => {
    const html = applyHubRelease(
      reader,
      votersProjection({}, [
        ["2030-01-02", 7_000_000],
        ["2030-11-05", 7_050_000],
        ["2031-01-01", 7_060_000],
      ]),
    );
    expect(metric(html).comparisonsPublic[1].period).toBe("Nov. 5, 2030–Jan. 1, 2031");
  });

  it("shows the next report from the release, or keeps the planned date until the state publishes", () => {
    const row = (html: string) =>
      seed(html).releaseCalendar.find((item: { dataset: string }) => item.dataset === "voterregistration");
    const plain = applyHubRelease(reader, votersProjection());
    expect(metric(plain).nextCheck).toBeUndefined();
    expect(metric(plain).nextReleaseLabel).toBeUndefined();
    expect(row(plain)).toBeUndefined();
    const next = applyHubRelease(reader, votersProjection({ nextReleaseOn: "2031-06-04" }));
    expect(metric(next)).toMatchObject({ nextCheck: "2031-06-04", nextCheckLabel: "Next release" });
    expect(row(next)).toMatchObject({
      date: "2031-06-04",
      type: "confirmed",
      publicLabel: "Voter registration by county",
    });
    const same = applyHubRelease(
      reader,
      votersProjection({ releasedOn: "2026-12-02" }, [
        ["2025-12-01", 7_000_000],
        ["2026-11-03", 7_050_000],
        ["2026-12-01", 7_060_000],
      ]),
    );
    expect(metric(same).nextCheck).toBe("2027-01-04");
    expect(row(same)).toEqual(row(reader));
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) =>
      seed(html).metrics.filter((item: { id: string }) => item.id !== "voterregistration");
    const html = applyHubRelease(reader, votersProjection());
    expect(others(html)).toEqual(others(reader));
    const saved = pages.filter((page) => page.id === "voterregistration" && /^\d.*chart$/.test(page.snapshot ?? ""));
    expect(saved.length).toBeGreaterThan(0);
    for (const page of saved)
      expect((await embed(`?revision=${page.snapshot!.slice(0, 10)}`, html)).html).toBe(page.html);
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "voterregistration" && page.snapshot === snapshot)!.html;
    expect((await embed("", reader)).html).toBe(built());
    expect((await embed("number/", reader)).html).toBe(built("number"));
  });

  it("can stand beside a jobs release", () => {
    const html = [votersProjection(), jobsProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>7,070,000</td>");
    expect(html).toContain("<td>+5,300 jobs</td>");
  });
});

describe("Data Hub voter registration releases that Boardwalk refuses", () => {
  const release = votersProjection().release;
  const lists = release.breakdowns!;
  const [year, before] = release.comparators;
  const dates = (...changes: [string, number][]) => votersProjection({}, changes).release;
  const list = (place: number, change: Partial<(typeof lists)[number]>) => ({
    breakdowns: lists.map((item, index) => (index === place ? { ...item, ...change } : item)),
  });
  const compared = (change: Partial<typeof year>) => ({ comparators: [{ ...year, ...change }, before] });
  it.each([
    ["a month", { period: { start: "2031-05-01", end: "2031-05-31", label: "" } }, "period"],
    ["two reports", dates(REPORTS[1], REPORTS[2]), "points"],
    ["a year before from another month", dates(["2030-06-01", 7e6], REPORTS[1], REPORTS[2]), "points"],
    ["an old report before", dates(REPORTS[0], ["2031-01-01", 7e6], REPORTS[2]), "points"],
    ["two reports of one month", dates(REPORTS[0], ["2031-05-01", 7e6], ["2031-05-20", 7e6]), "points"],
    ["a count in thousands", dates(["2030-05-01", 7000], ["2031-03-15", 7100], ["2031-05-01", 7070]), "points"],
    ["a large change", dates(["2030-05-01", 9_500_000], REPORTS[1], REPORTS[2]), "points"],
    ["another value", { value: 7_070_001 }, "value"],
    ["no comparisons", { comparators: [] }, "comparators"],
    ["a comparison with another total", compared({ value: 7_000_001 }), "comparators"],
    [
      "a comparison with another state",
      compared({ geography: { level: "state", code: "NY", label: "New York" } }),
      "comparators",
    ],
    ["one address for two reports", compared({ source: before.source }), "comparators"],
    [
      "an earlier report from another website",
      compared({ source: { ...year.source, url: "https://example.org/" } }),
      "comparators",
    ],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["no counties", { breakdowns: undefined }, "breakdowns"],
    ["two lists", { breakdowns: lists.slice(1) }, "breakdowns"],
    ["another title", list(0, { title: "May 2030" }), "breakdowns"],
    ["a missing county", list(1, { rows: lists[1].rows.slice(1) }), "breakdowns"],
    [
      "another county name",
      list(1, { rows: lists[1].rows.map((row, index) => (index ? row : { ...row, label: "Atlantic County" })) }),
      "breakdowns",
    ],
    ["counties that do not add up", list(2, { rows: counties(7_070_001) }), "breakdowns"],
    [
      "counties in another order of size",
      list(0, {
        rows: lists[0].rows.map((row, index) =>
          index < 20 ? { ...row, value: lists[0].rows[19 - index].value } : row,
        ),
      }),
      "breakdowns",
    ],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    const figure = votersProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });

  it("takes the lists, the counties and the comparisons in any order", () => {
    const html = applyHubRelease(
      reader,
      votersProjection({
        breakdowns: [...lists].reverse().map((item) => ({ ...item, rows: [...item.rows].reverse() })),
        comparators: [before, year],
      }),
    );
    expect(seed(html)).toEqual(seed(applyHubRelease(reader, votersProjection())));
  });
  it("does not take a dataset of percentages for this figure", () => {
    expect(hubReleaseProblem({ ...release, unit: "percent" })).toBeNull();
  });
});

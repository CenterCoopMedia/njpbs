// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { budgetProjection, DEPARTMENTS, TYPES } from "./fixtures/hub-budget";
import { jobsProjection } from "./fixtures/hub-jobs";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "statebudget");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/statebudget/embed/${path}`),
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
    click('#metric-statebudget [data-open-figure="statebudget"]');
    click(`input[name="figure-view"][value="${view}"]`);
  };
  return {
    click,
    text: (selector: string) => window.document.querySelector(selector)!.textContent!,
    preview(view: string) {
      open(view);
      return (window.document.querySelector("#figure-frame") as unknown as { srcdoc: string }).srcdoc;
    },
    departments: () => click('#metric-statebudget [data-budget-view="departments"]'),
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
// Amounts, years and sources that only the compiled record has.
const COMPILED =
  /FY ?2027|July 2026|June 2027|2026-07|2027-0|60\.7|60,743|24,859|40\.9|21,800|c\.27|Sections? D|Veterans|Nov\.? 9, 2026/;

describe("Data Hub state budget from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...budgetProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    expect(hubReleaseProblem(budgetProjection().release)).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, budgetProjection());
    expect(html).toContain(
      '<tr><th scope="row">State government budget</th><td>$70.00 billion</td><td>Enacted FY2031 budget (July 2030–June 2031) · state-funded appropriations</td><td><a href="https://pub.njleg.state.nj.us/example.pdf">Example legislative office, Budget scoresheet</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    expect(metric(html).keywords).toContain("FY2031");
    const page = mount(html);
    try {
      const card = page.text("#metric-statebudget");
      for (const text of [
        "$70.00 billion",
        "State aid and grants-in-aid are the largest spending types, at 37.1% and 34.3%.",
        "rectangle area represents share of the $70.00 billion total",
        "enacted FY2031 state-funded appropriations",
        "$26,000,000,000",
        "Enacted act <sample>.",
        "Example legislative office, Budget scoresheet",
        "Example <credit>",
      ])
        expect(card).toContain(text);
      page.click('#metric-statebudget [data-focus-metric="statebudget"]');
      const larger = page.text("#v7-focus-dialog");
      expect(larger).toContain("$24.00B · 34.3%");
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(7);
      expect(csv[0]).toMatch(/,"method_note","credit"$/);
      expect(csv[5]).toBe(
        '"types","Debt service","1000000000","1.4286","Example legislative office, Budget scoresheet","https://pub.njleg.state.nj.us/example.pdf","FY2031","dollars; source reports thousands","Enacted act <sample>.","Example <credit>"',
      );
      const svg = await page.download("svg");
      for (const text of [
        "New Jersey FY2031 state budget",
        "$70.00 billion",
        "Source: Example legislative office, Budget scoresheet.",
        "Example &lt;credit&gt;",
        "Source checked Jul 10, 2030. Published on NJ PBS.",
      ])
        expect(svg).toContain(text);
      const json = JSON.parse(await page.download("json")).metric;
      expect(json.value).toBe(70);
      expect(json.budgetScorecard.departmentAccounts).toHaveLength(DEPARTMENTS.length);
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
        expect(served.html).toContain("$70.00 billion");
        expect(served.html).not.toMatch(/<script/);
        expect(main(served.html)).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
    } finally {
      await page.close();
    }
  });

  it("shows the 6 largest departments, one group for the others, and the table of all", async () => {
    const page = mount(applyHubRelease(reader, budgetProjection()));
    try {
      page.departments();
      const card = page.text("#metric-statebudget");
      const legend = page.text("#metric-statebudget .budget-legend");
      expect(legend).toBe(
        "Education$25.00B · 35.7%Human Services$14.00B · 20.0%Other departments and accounts (4 combined)$5.00B · 7.1%Interdepartmental Accounts$9.00B · 12.9%Treasury$7.00B · 10.0%Transportation$6.00B · 8.6%Children and Families$4.00B · 5.7%",
      );
      expect(card).toContain("View all 10 individual departments and accounts");
      expect(card).toContain("Judiciary$500,000,000");
      expect(card).not.toMatch(COMPILED);
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(12);
      expect(csv.at(-1)).toContain('"departments","TOTAL","70000000000","100.0000"');
      const svg = await page.download("svg");
      expect(svg).toContain("FY2031 state-funded budget: departments and accounts");
      expect(svg).not.toMatch(COMPILED);
      expect(await page.download("html")).not.toMatch(COMPILED);
    } finally {
      await page.close();
    }
  });
});

describe("Data Hub state budget beside the rest of the page", () => {
  it.each([
    [
      "one large type",
      [60_000, 5_000, 3_000, 1_000, 1_000],
      "State aid and grants-in-aid are the largest spending types, at 85.7% and 7.1%.",
    ],
    [
      "another order",
      [10_000, 12_000, 25_000, 20_000, 3_000],
      "Direct state services and capital construction are the largest spending types, at 35.7% and 28.6%.",
    ],
    ["a very small type", [26_000, 24_000, 14_000, 5_999.999, 0.001], "State aid and grants-in-aid"],
  ] as [string, number[], string][])("draws the same embed as the page for %s", async (_name, amounts, insight) => {
    const html = applyHubRelease(
      reader,
      budgetProjection(
        {},
        TYPES.map(([label], index) => [label, amounts[index]]),
      ),
    );
    expect(metric(html).insight).toContain(insight);
    const page = mount(html);
    try {
      const served = main((await embed("", html)).html);
      expect(served).toBe(main(page.preview("chart")));
      expect(served).not.toMatch(/NaN|undefined|null|Infinity/);
    } finally {
      await page.close();
    }
  });

  it("wraps a long source and a long credit in the picture like the page", async () => {
    const { release } = budgetProjection();
    const html = applyHubRelease(
      reader,
      budgetProjection({
        source: { ...release.source, title: `${"Long title ".repeat(14)}${"x".repeat(130)}` },
        reuse: { ...release.reuse, note: "Credit words ".repeat(12).trim() },
      }),
    );
    const page = mount(html);
    try {
      expect(main((await embed("", html)).html)).toBe(main(page.preview("chart")));
    } finally {
      await page.close();
    }
  });

  it("shows the next budget from the release, or keeps the planned date until the state publishes", () => {
    const row = (html: string) =>
      seed(html).releaseCalendar.find((item: { dataset: string }) => item.dataset === "statebudget");
    const plain = applyHubRelease(reader, budgetProjection());
    expect(metric(plain).nextCheck).toBeUndefined();
    expect(metric(plain).nextReleaseLabel).toBeUndefined();
    expect(row(plain)).toBeUndefined();
    const dated = applyHubRelease(reader, budgetProjection({ nextReleaseOn: "2031-07-01" }));
    expect(metric(dated)).toMatchObject({ nextCheck: "2031-07-01", nextCheckLabel: "Next release" });
    expect(row(dated)).toMatchObject({ date: "2031-07-01", type: "confirmed", publicLabel: "FY2032 state budget" });
    const same = applyHubRelease(reader, budgetProjection({}, TYPES, DEPARTMENTS, 2027));
    expect(metric(same).nextCheck).toBe("2027-03-01");
    expect(row(same)).toEqual(row(reader));
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "statebudget");
    const html = applyHubRelease(reader, budgetProjection());
    expect(others(html)).toEqual(others(reader));
    const saved = pages.filter((page) => page.id === "statebudget" && /^\d.*chart$/.test(page.snapshot ?? ""));
    expect(saved.length).toBeGreaterThan(0);
    for (const page of saved)
      expect((await embed(`?revision=${page.snapshot!.slice(0, 10)}`, html)).html).toBe(page.html);
    const built = (snapshot?: string) =>
      pages.find((page) => page.id === "statebudget" && page.snapshot === snapshot)!.html;
    expect((await embed("", reader)).html).toBe(built());
    expect((await embed("number/", reader)).html).toBe(built("number"));
  });

  it("can stand beside a jobs release", () => {
    const html = [budgetProjection(), jobsProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>$70.00 billion</td>");
    expect(html).toContain("<td>+5,300 jobs</td>");
  });
});

describe("Data Hub state budget releases that Boardwalk refuses", () => {
  const release = budgetProjection().release;
  const [types, departments] = release.breakdowns!;
  const changed = (list: typeof types, index: number, row: Partial<(typeof types.rows)[number]>) => ({
    ...list,
    rows: list.rows.map((item, place) => (place === index ? { ...item, ...row } : item)),
  });
  const total = (value: number) => ({ value, points: [{ ...release.points[0], value }] });
  it.each([
    ["a calendar year", { period: { start: "2031-01-01", end: "2031-12-31", label: "" } }, "period"],
    ["an earlier budget", budgetProjection({}, TYPES, DEPARTMENTS, 2026).release, "period"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["a total in thousands", total(70_000_000), "value"],
    ["a total with single dollars", total(70_000_000_001), "value"],
    ["two observations", { points: [{ period: "2030-06-30", value: 1 }, ...release.points] }, "points"],
    ["another date", { points: [{ ...release.points[0], period: "2030-07-01" }] }, "points"],
    ["another observation", { points: [{ ...release.points[0], value: 71e9 }] }, "value"],
    ["no categories", { breakdowns: undefined }, "breakdowns"],
    ["one list", { breakdowns: [types] }, "breakdowns"],
    ["three lists", { breakdowns: [types, departments, { ...types, title: "Other" }] }, "breakdowns"],
    ["another title", { breakdowns: [types, { ...departments, title: "Agencies" }] }, "breakdowns"],
    ["another spending type", { breakdowns: [changed(types, 0, { label: "Aid" }), departments] }, "breakdowns"],
    ["few departments", { breakdowns: [types, { ...departments, rows: departments.rows.slice(0, 7) }] }, "breakdowns"],
    [
      "a group of departments",
      { breakdowns: [types, changed(departments, 0, { label: "Other departments and accounts" })] },
      "breakdowns",
    ],
    ["a formula as a name", { breakdowns: [types, changed(departments, 0, { label: "=Debt" })] }, "breakdowns"],
    ["an empty amount", { breakdowns: [types, changed(departments, 0, { value: 0 })] }, "breakdowns"],
    ["types that do not add up", { breakdowns: [changed(types, 0, { value: 26_001e6 }), departments] }, "breakdowns"],
    [
      "departments that do not add up",
      { breakdowns: [types, changed(departments, 0, { value: 999e6 })] },
      "breakdowns",
    ],
    [
      "a comparison",
      {
        comparators: [
          {
            label: "Other",
            unit: "usd",
            value: 60e9,
            period: release.period,
            geography: { level: "state", code: "NY", label: "New York" },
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
    const figure = budgetProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });

  it("takes the two lists in any order", () => {
    const html = applyHubRelease(reader, budgetProjection({ breakdowns: [departments, types] }));
    expect(metric(html)).toEqual(metric(applyHubRelease(reader, budgetProjection())));
  });
  it("refuses a margin of error, which the figure does not show", () => {
    expect(hubReleaseProblem({ ...release, marginOfError: 1000 })).toMatch(/^marginOfError: /);
  });
  it("does not take a dataset in billions for this figure", () => {
    expect(hubReleaseProblem({ ...release, unit: "usd_billion" })).toBeNull();
  });
});

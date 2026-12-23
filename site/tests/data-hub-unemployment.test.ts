// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { electricityProjection } from "./fixtures/hub-electricity";
import { UNEMPLOYMENT_RATES, unemploymentProjection } from "./fixtures/hub-unemployment";
import { wageProjection } from "./fixtures/hub-wage";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const NOW = "2027-05-21T12:00:00Z";
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "unemployment");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/unemployment/embed/${path}`),
    async (asset) => {
      const found = pages.find(
        (page) =>
          `/data/figures/${page.id}/embed/${page.snapshot ? `${page.snapshot}/` : ""}` === new URL(asset.url).pathname,
      );
      return new Response(found?.html, { status: found ? 200 : 404, headers: { "content-type": "text/html" } });
    },
    async () => new Response(hub),
    () => Date.parse(NOW),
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
  window.eval(`Date = class extends Date { constructor(...args) { super(...(args.length ? args : ["${NOW}"])); } };`);
  window.eval(html.match(/<script>([\s\S]*?)<\/script>/i)![1]);
  const click = (selector: string) => (window.document.querySelector(selector) as unknown as { click(): void }).click();
  const open = (view: string) => {
    click('#metric-unemployment [data-open-figure="unemployment"]');
    click(`input[name="figure-view"][value="${view}"]`);
  };
  return {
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
const ending = (...last: (number | null)[]) => [...UNEMPLOYMENT_RATES.slice(0, -last.length), ...last];

describe("Data Hub unemployment rate from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...unemploymentProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, unemploymentProjection());
    expect(html).toContain(
      '<tr><th scope="row">Unemployment rate</th><td>5.3%</td><td>April 2027</td><td><a href="https://www.nj.gov/labor/example.shtml">Example labor department, Monthly jobs report</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      const card = page.text("#metric-unemployment");
      for (const text of [
        "5.3%",
        "April 2027",
        "Up 0.2 percentage point from March's 5.1%",
        "above the U.S. April unemployment rate of 4.4%.",
        "The line breaks at an unavailable May 2026 observation; the gap is not a zero.",
      ])
        expect(card).toContain(text);
      expect(page.text('#stats-overview [href="#metric-unemployment"]')).toContain("U.S. unemployment rate: 4.4%");
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(62);
      expect(csv[1]).toContain('"2022-04"');
      expect(csv.find((line) => line.includes('"2026-05"'))).toContain("missing from source");
      expect(csv.at(-1)).toContain('"Example <credit>"');
      expect(await page.download("svg")).toContain("5.3%");
      const json = JSON.parse(await page.download("json"));
      expect(json.metric.value).toBe(5.3);
      // No text or date from the compiled series stays behind.
      for (const text of [JSON.stringify(json.metric), card, await page.download("svg")])
        expect(text).not.toMatch(/October 2025|November 2026|NJUR|LAUS|Dec\.? 17|2026-12-17|4\.1%/);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain('<p class="value">5.3%</p><p class="period">April 2027</p>');
        expect(served.html).not.toMatch(/<script|4\.1%/);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
    } finally {
      await page.close();
    }
  });

  it.each([
    ["no missing month", UNEMPLOYMENT_RATES.map((rate) => rate ?? 6), 4.4],
    ["one month between two missing months", ending(null, 5.6, null, 5.3), 4.4],
    ["three missing months", ending(null, null, 5.3), 4.4],
    ["a missing month one year ago", UNEMPLOYMENT_RATES.map((rate, index) => (index === 51 ? null : rate)), 4.4],
    ["no change", ending(5.3, 5.3), 5.3],
    ["a change of one point", ending(4.3, 5.3), 6.3],
    ["a whole number", ending(5.1, 5), 4],
    ["a rate above the 8% axis", ending(9.6, 9.9), 4],
    ["a rate far above the 8% axis", ending(5.1, 16.8), 14.7],
    ["exactly 61 months", UNEMPLOYMENT_RATES.slice(-61), 4.4],
    ["ten years", [...Array(56).fill(6), ...UNEMPLOYMENT_RATES], 4.4],
  ] as [string, (number | null)[], number][])("draws the same embed as the page for %s", async (_name, rates, us) => {
    const html = applyHubRelease(reader, unemploymentProjection({}, { rates, us }));
    const page = mount(html);
    try {
      const served = (await embed("", html)).html;
      expect(main(served)).toBe(main(page.preview("chart")));
      expect(served).not.toMatch(/NaN|undefined|null/);
      expect(metric(html).history).toHaveLength(61);
    } finally {
      await page.close();
    }
  });

  it.each([
    [ending(5.3, 5.3), 5.3, "Unchanged from March's 5.3%", "; the same as the U.S. April unemployment rate of 5.3%."],
    [ending(5.5, 5.3), 5.4, "Down 0.2 percentage point from March's 5.5%", "; 0.1 percentage point below the U.S."],
    [ending(3.3, 5.3), 4, "Up 2.0 percentage points from March's 3.3%", "; 1.3 percentage points above the U.S."],
    [
      ending(null, 5.3),
      5.4,
      /^\d\.\d percentage points? (above|below) April 2026;/,
      "; 0.1 percentage point below the U.S.",
    ],
  ] as [(number | null)[], number, string | RegExp, string][])(
    "states the change in words (%#)",
    (rates, us, opening, national) => {
      const { insight } = metric(applyHubRelease(reader, unemploymentProjection({}, { rates, us })));
      if (typeof opening === "string") expect(insight.startsWith(opening)).toBe(true);
      else expect(insight).toMatch(opening);
      expect(insight).toContain(national);
    },
  );

  it("draws a dot for a month between two missing months", async () => {
    const html = applyHubRelease(reader, unemploymentProjection({}, { rates: ending(null, 5.6, null, 5.3) }));
    const lines = [...(await embed("", html)).html.matchAll(/<path d="M([\d. ]+) L([\d. ]+)"/g)];
    expect(lines.filter(([, from, to]) => from === to)).toHaveLength(4);
  });

  it("says that the rate is unchanged in the overview", async () => {
    const page = mount(applyHubRelease(reader, unemploymentProjection({}, { rates: ending(5.3, 5.3) })));
    try {
      expect(page.text('#stats-overview [href="#metric-unemployment"]')).toContain("Unchanged from Mar 2027");
    } finally {
      await page.close();
    }
  });

  it("lists the next report from the release, or keeps the planned date until the source publishes", () => {
    const rows = (html: string) =>
      seed(html).releaseCalendar.filter((row: { dataset: string }) => row.dataset === "unemployment");
    expect(rows(applyHubRelease(reader, unemploymentProjection()))).toEqual([]);
    expect(rows(applyHubRelease(reader, unemploymentProjection({ nextReleaseOn: "2027-06-17" })))).toMatchObject([
      { date: "2027-06-17", label: "NJ May employment estimates", publicLabel: "New Jersey employment estimates" },
    ]);
    const early = applyHubRelease(reader, unemploymentProjection({ releasedOn: "2026-12-18" }));
    expect(rows(early)).toMatchObject([{ date: "2027-01-21" }]);
    expect(metric(early)).toMatchObject({ nextCheck: "2027-01-21" });
    const others = (html: string) =>
      seed(html).releaseCalendar.filter((row: { dataset: string }) => row.dataset !== "unemployment");
    expect(others(early)).toEqual(others(reader));
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "unemployment");
    const html = applyHubRelease(reader, unemploymentProjection());
    expect(others(html)).toEqual(others(reader));
    for (const revision of ["2026-11-09", "2026-12-22"])
      expect((await embed(`?revision=${revision}`, html)).html).toBe(
        pages.find((page) => page.id === "unemployment" && page.snapshot === `${revision}/chart`)!.html,
      );
    const unconnected = (await embed("", reader)).html;
    expect(unconnected).toContain('<p class="value">4.1%</p>');
    expect(unconnected).toContain(
      "The line breaks at an unavailable October 2025 observation; the gap is not a zero.</p>",
    );
  });

  it("refuses categories on a figure that does not show them", () => {
    const breakdowns = [{ title: "By county", rows: [{ label: "Essex", value: 5 }] }];
    for (const { release } of [electricityProjection(), wageProjection(), unemploymentProjection()]) {
      expect(hubReleaseProblem(release)).toBeNull();
      expect(hubReleaseProblem({ ...release, breakdowns })).toMatch(/^breakdowns: .* does not show categories/);
    }
  });

  it("refuses margins of error, because this figure does not show them", () => {
    const { release } = unemploymentProjection();
    const [first, ...points] = release.points;
    const [comparator] = release.comparators;
    const cases: [string, Partial<typeof release>][] = [
      ["marginOfError", { marginOfError: 0.4 }],
      ["points.0.marginOfError", { points: [{ ...first, marginOfError: 0 }, ...points] }],
      ["comparators.0.marginOfError", { comparators: [{ ...comparator, marginOfError: 0.1 }] }],
    ];
    for (const [path, changes] of cases)
      expect(hubReleaseProblem({ ...release, ...changes })).toMatch(
        new RegExp(`^${path}: .* does not show margins of error`),
      );
  });

  it("can stand beside an electricity release and a wage release", () => {
    const html = [electricityProjection(), wageProjection(), unemploymentProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    for (const text of [
      "<td>31.25¢/kWh</td>",
      "<td>$16.25 in 2027; $17.50 in 2028</td>",
      "<td>5.3%</td><td>April 2027</td>",
    ])
      expect(html).toContain(text);
  });
});

describe("Data Hub unemployment releases that Boardwalk refuses", () => {
  const release = unemploymentProjection().release;
  const [us] = release.comparators;
  it.each([
    ["a quarter", { period: { ...release.period, end: "2027-06-30" } }, "period.start"],
    ["an unadjusted series", { adjustment: "not_seasonally_adjusted" }, "adjustment"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["fewer than 61 months", { points: release.points.slice(-60) }, "points"],
    [
      "one rate after 60 missing months",
      {
        points: release.points
          .slice(-61)
          .map((point, index) => (index === 60 ? point : { ...point, value: null, missingReason: "Not published" })),
      },
      "points",
    ],
    ["a month left out", { points: release.points.filter((_, index) => index !== 10) }, "points"],
    [
      "a date inside a month",
      { points: release.points.map((point, index) => (index ? point : { ...point, period: "2022-01-15" })) },
      "points",
    ],
    [
      "a rate typed without its decimal point",
      { points: release.points.map((point, index) => (index === 5 ? { ...point, value: 65 } : point)) },
      "points",
    ],
    [
      "a rate with two decimal places",
      { points: release.points.map((point, index) => (index === 5 ? { ...point, value: 6.55 } : point)) },
      "points",
    ],
    ["a value from another month", { value: 5.1 }, "value"],
    ["an older newest month", { points: release.points.slice(0, -1) }, "value"],
    ["no U.S. rate", { comparators: [] }, "comparators"],
    ["two U.S. rates", { comparators: [us, us] }, "comparators"],
    [
      "a U.S. rate for another month",
      { comparators: [{ ...us, period: { start: "2027-03-01", end: "2027-03-31", label: "" } }] },
      "comparators",
    ],
    ["an unadjusted U.S. rate", { comparators: [{ ...us, adjustment: "not_seasonally_adjusted" }] }, "comparators"],
    [
      "a U.S. rate from another website",
      { comparators: [{ ...us, source: { ...us.source, url: "https://example.org/" } }] },
      "comparators",
    ],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    const figure = unemploymentProjection(changes);
    expect(hubReleaseProblem(figure.release)).toMatch(new RegExp(`^${field}: `));
    expect(() => applyHubRelease(reader, figure)).toThrow(field);
  });
});

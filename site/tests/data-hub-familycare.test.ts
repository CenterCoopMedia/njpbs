// @vitest-environment node
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import type { DatasetPublicProjection } from "../../packages/content-core/src/data-figure";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
import { serveDataHubEmbed } from "../../packages/content-core/src/data-hub-embed";
import { applyHubRelease, hubReleaseProblem } from "../../packages/content-core/src/data-hub-releases";
import { dataHubEmbedPages } from "../src/lib/data-hub-embed-pages";
import { eligibility, ENROLLED_2028, familyCareProjection } from "./fixtures/hub-familycare";
import { jobsProjection } from "./fixtures/hub-jobs";

const reader = readFileSync(new URL("../src/data/njpbs-data-hub-v16.html", import.meta.url), "utf8");
const pages = await dataHubEmbedPages({ DATA_HUB_PUBLIC: "1" });
const seed = (html: string) =>
  JSON.parse(html.match(/<script id="source-data" type="application\/json">([\s\S]*?)<\/script>/)![1]);
const metric = (html: string) => seed(html).metrics.find((item: { id: string }) => item.id === "familycare");

async function embed(path: string, hub: string) {
  const response = await serveDataHubEmbed(
    new Request(`https://njpbs.org/data/figures/familycare/embed/${path}`),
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
    click('#metric-familycare [data-open-figure="familycare"]');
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
// Counts, dates and words that only the compiled record has.
const COMPILED =
  /1,?786,?101|1,?809,?464|23,?363|5,?040|812,?517|October|Oct\b|\bten\b|2025|2026|enrollment_|Official|November 9/;

describe("Data Hub FamilyCare enrollment from an approved dataset release", () => {
  it("uses a release that Boardwalk accepts", () => {
    expect(() =>
      validateDatasetRelease(
        {
          ...familyCareProjection().release,
          reuse: { display: "allowed", exports: "allowed", evidence: "Synthetic", note: "" },
        },
        { complete: true },
      ),
    ).not.toThrow();
    const { release } = familyCareProjection();
    expect(hubReleaseProblem(release)).toBeNull();
    // The figure needs the months from January, and the order of the categories is free.
    expect(
      hubReleaseProblem({
        ...release,
        points: release.points.slice(12),
        breakdowns: [{ title: "Groups", rows: [...release.breakdowns![0].rows].reverse() }],
      }),
    ).toBeNull();
  });

  it("shows the release on the page, in the downloads, in the table and in the latest embeds", async () => {
    const html = applyHubRelease(reader, familyCareProjection());
    expect(html).toContain(
      '<tr><th scope="row">NJ FamilyCare enrollment</th><td>1,591,400</td><td>May 2028</td><td><a href="https://www.nj.gov/humanservices/example.pdf">Example state agency, Enrollment counts</a> · Example &lt;credit&gt; · Download the data: <a href=',
    );
    const page = mount(html);
    try {
      // Related stories have their own dates.
      const read = () => page.text("#metric-familycare").split("Related reporting")[0];
      const card = read();
      for (const text of [
        "1,591,400",
        "Change since January 2028−8,600-0.5% from 1,600,000 people in January.",
        "Change since April 2028+2,1000.13% from 1,589,300 people in April.",
        "How enrollment has changed in 2028",
        "January–May · net change from January, people",
        "zero is the January baseline of 1,600,000, not zero enrollment.",
        "View all five monthly totals and changes",
        "People enrolled <each month>.",
        "Example state agency, Enrollment counts",
      ])
        expect(card).toContain(text);
      expect(page.text("#metric-familycare")).toContain("Example <credit>");
      expect(metric(html).insight).toBe(
        "NJ FamilyCare enrollment declined by 8,600 (0.5%) from January 2028 to May 2028; May enrollment was 2,100 higher than April.",
      );
      expect(metric(html).comparisonsPublic.map((row: { value: string }) => row.value)).toEqual([
        "1,600,000 people",
        "−8,600 people (−0.5%)",
        "+2,100 people (+0.13%)",
      ]);
      const csv = (await page.download("csv")).trimEnd().split("\r\n");
      expect(csv).toHaveLength(12);
      expect(csv[0]).toMatch(/"change_from_january","share_of_may_percent",.*"method_note","credit"$/);
      expect(csv[5]).toContain('"monthly_total","2028-05","NJ FamilyCare","1591400","-8600"');
      expect(csv[6]).toContain('"eligibility_category","2028-05","Aged","90000"');
      expect(csv.at(-1)).toContain('"May sum of five eligibility categories","1591400"');
      const svg = await page.download("svg");
      for (const text of [
        "Change since January 2028",
        "January: 1,600,000",
        "Net change: −8,600 (−0.5%)",
        "Source: Example state agency, Enrollment counts.",
        "Example &lt;credit&gt;",
      ])
        expect(svg).toContain(text);
      const json = JSON.stringify(JSON.parse(await page.download("json")).metric);
      expect(json).toContain('"eligibilityCategories":[{"category":"Aged","count":90000}');
      const file = await page.download("html");
      expect(file).toContain("Latest published figure.");
      expect(file).toContain("Published on NJ PBS · Example &lt;credit&gt;.");
      for (const text of [card, csv.join(), svg, json, file]) expect(text).not.toMatch(COMPILED);
      for (const [path, view] of [
        ["", "chart"],
        ["?view=number", "number"],
        ["number/", "number"],
      ]) {
        const served = await embed(path, html);
        expect(served.status).toBe(200);
        expect(served.html).toContain("1,591,400");
        expect(served.html).not.toMatch(/<script/);
        expect(served.html).not.toMatch(COMPILED);
        // The Worker draws the same document as the page.
        expect(main(served.html)).toBe(main(page.preview(view)));
      }
      page.click('#metric-familycare [data-familycare-view="categories"]');
      const groups = read();
      for (const text of [
        "Who is enrolled in May 2028",
        "Share of May 2028 enrollment",
        "700,000",
        "44.0% of total",
        "629,900",
        "261,500",
        "categories from the May report",
      ])
        expect(groups).toContain(text);
      const groupSvg = await page.download("svg");
      expect(groupSvg).toContain("Eligibility categories in May 2028");
      const groupFile = await page.download("html");
      for (const text of [groups, groupSvg, groupFile]) expect(text).not.toMatch(COMPILED);
    } finally {
      await page.close();
    }
  });

  it.each([
    ["January", [1600000], "since January 2027", "January 2027–January 2028 · net", "in January 2028; ", 13],
    ["February", [1600000, 1605000], "since January 2027", "all fourteen monthly", "to February 2028; ", 14],
    ["March", [1600000, 1605000, 1611000], "in 2028", "all three monthly", "rose by 11,000 (0.7%)", 3],
    ["no change", [1600000, 1605000, 1600000], "in 2028", "0.0% from 1,600,000", "was the same in March 2028 as", 3],
    ["no change in any month", [1600000, 1600000, 1600000], "in 2028", "−1k", "was the same as in February.", 3],
    ["a small loss", [1600000, 1605000, 1599999], "in 2028", ">0.0% from 1,600,000", "declined by 1 (0.0%)", 3],
    ["a loss of a fifth", [1600000, 1500000, 1280000], "in 2028", "−320,000", "declined by 320,000 (20.0%)", 3],
    [
      "12 months of growth",
      ENROLLED_2028.slice(0, 1).concat(Array.from({ length: 11 }, (_, i) => 1612345 + i * 9000)),
      "in 2028",
      "all twelve monthly",
      "rose by 102,345 (6.4%)",
      12,
    ],
    ["the largest numbers", [2400000, 1800000, 3000000], "in 2028", "+600,000", "rose by 600,000 (25.0%)", 3],
  ] as [string, number[], string, string, string, number][])(
    "draws the same embed as the page for %s",
    async (_name, now, heading, shown, insight, months) => {
      const html = applyHubRelease(reader, familyCareProjection({}, { now }));
      const page = mount(html);
      try {
        const served = (await embed("", html)).html;
        expect(main(served)).toBe(main(page.preview("chart")));
        expect(served).toContain(`How enrollment has changed ${heading}<`);
        expect(served).toContain(shown);
        if (insight !== "in January 2028; ") expect(metric(html).insight).toContain(insight);
        else expect(metric(html).insight).toContain("declined by 50,000 (3.0%) from January 2027 to January 2028;");
        page.click('#metric-familycare [data-familycare-view="categories"]');
        expect(page.count("#metric-familycare .familycare-values tbody tr")).toBe(5);
        expect(page.text("#metric-familycare") + main(served)).not.toMatch(/NaN|undefined|null|source review|-0\.0/);
        const drawn = [...served.matchAll(/<svg class="(familycare-svg|hub-phone-svg)"[\s\S]*?<\/svg>/g)];
        expect(drawn).toHaveLength(2);
        for (const [svg, name] of drawn) {
          expect(svg.match(/<circle /g)).toHaveLength(months);
          const [top, bottom] = name === "familycare-svg" ? [42, 300] : [20, 270];
          for (const [, y] of svg.matchAll(/<circle cx="[\d.]+" cy="([\d.]+)"/g)) {
            expect(Number(y)).toBeGreaterThan(top);
            expect(Number(y)).toBeLessThan(bottom - 20);
          }
          // The longest axis name fits left of the chart, at 10 units for each character.
          for (const [, x, label] of svg.matchAll(/<text x="([\d.]+)"[^>]*text-anchor="end">([+−]\d+k)</g))
            expect(Number(x)).toBeGreaterThanOrEqual(label.length * 10 + 4 - 1e-9);
          // The newest month always has its name.
          expect(svg.match(/>([A-Z][a-z]{2})<\/text>(?!.*>[A-Z][a-z]{2}<\/text>)/)![1]).toBe(
            new Date(Date.UTC(2028, now.length - 1, 1)).toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
          );
        }
      } finally {
        await page.close();
      }
    },
  );

  it("keeps the last value on a phone clear of the line", async () => {
    const places = async (now: number[]) => {
      const { html } = await embed("", applyHubRelease(reader, familyCareProjection({}, { now })));
      const phone = html.match(/<svg class="hub-phone-svg"[\s\S]*?<\/svg>/)![0];
      const label = Number(phone.match(/<text x="392" y="([\d.]+)"/)![1]);
      return label - Number(phone.match(/cy="([\d.]+)" r="7"/)![1]);
    };
    expect(await places([1600000, 1590000, 1595000])).toBeCloseTo(-14);
    expect(await places([1600000, 1595000, 1590000])).toBeCloseTo(24);
  });

  it("keeps the embed colors of the built figure", async () => {
    const colors = (html: string) =>
      [
        ...new Set(
          [...html.matchAll(/<(?:text|line|path|circle) [^>]*?(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1]),
        ),
      ].sort();
    const served = (await embed("", applyHubRelease(reader, familyCareProjection()))).html;
    expect(colors(served)).toEqual(colors((await embed("", reader)).html));
  });

  it("lists the next report from the release, or keeps a planned check until the source publishes", async () => {
    const rows = (html: string) =>
      seed(html).releaseCalendar.filter((row: { dataset: string }) => row.dataset === "familycare");
    expect(rows(applyHubRelease(reader, familyCareProjection()))).toEqual([]);
    const planned = applyHubRelease(reader, familyCareProjection({ nextReleaseOn: "2028-07-11" }));
    expect(metric(planned)).toMatchObject({ nextCheck: "2028-07-11", nextCheckLabel: "Next release" });
    const page = mount(planned);
    expect(page.text("#release-list")).toContain(
      "June 2028 NJ FamilyCare enrollmentConfirmed next publication: Jul 11, 2028",
    );
    await page.close();
    const early = applyHubRelease(reader, familyCareProjection({ releasedOn: "2026-11-20" }));
    expect(rows(early)).toEqual(rows(reader));
    expect(metric(early).nextCheck).toBe(metric(reader).nextCheck);
  });

  it("keeps formulas out of the CSV", async () => {
    const { release } = familyCareProjection();
    const source = { ...release.source, publisher: "=1+1" };
    const page = mount(applyHubRelease(reader, familyCareProjection({ source })));
    expect(await page.download("csv")).toContain('"\'=1+1, Enrollment counts"');
    await page.close();
  });

  it("leaves the other figures, the dated embeds and an unconnected page as they are", async () => {
    const others = (html: string) => seed(html).metrics.filter((item: { id: string }) => item.id !== "familycare");
    const html = applyHubRelease(reader, familyCareProjection());
    expect(others(html)).toEqual(others(reader));
    const dated = pages.filter((page) => page.id === "familycare" && page.snapshot?.endsWith("/chart"));
    expect(dated.length).toBeGreaterThan(0);
    for (const page of dated)
      expect((await embed(`?revision=${page.snapshot!.split("/")[0]}`, html)).html).toBe(page.html);
    expect((await embed("", reader)).html).toBe(pages.find((page) => page.id === "familycare" && !page.snapshot)!.html);
  });

  it("can stand beside a jobs release", () => {
    const html = [jobsProjection(), familyCareProjection()].reduce(
      (current, figure) => applyHubRelease(current, figure),
      reader,
    );
    expect(html).toContain("<td>+5,300 jobs</td>");
    expect(html).toContain("<td>1,591,400</td>");
  });
});

describe("Data Hub FamilyCare releases that Boardwalk refuses", () => {
  const release = familyCareProjection().release;
  const changed = (index: number, change: object) => ({
    points: release.points.map((point, place) => (place === index ? { ...point, ...change } : point)),
  });
  const rows = eligibility(1591400);
  const groups = (list: object[]) => ({ breakdowns: [{ title: "Eligibility categories", rows: list }] });
  const comparator = {
    label: "U.S.",
    unit: "people" as const,
    value: 70000000,
    period: release.period,
    geography: { level: "nation" as const, code: "US", label: "United States" },
    adjustment: "not_seasonally_adjusted" as const,
    source: release.source,
    comparisonNote: "A different area.",
  };
  it.each([
    ["the year to date", { period: { ...release.period, start: "2028-01-01" } }, "period"],
    ["a seasonally adjusted series", { adjustment: "seasonally_adjusted" }, "adjustment"],
    ["another website", { source: { ...release.source, url: "https://example.org/" } }, "source.url"],
    ["no observations", { points: [] }, "points"],
    ["a history that starts in February", { points: release.points.slice(13) }, "points"],
    ["a month left out", { points: release.points.filter((_, index) => index !== 14) }, "points"],
    ["an older newest month", { points: release.points.slice(0, -1) }, "points"],
    ["a month without a number", changed(13, { value: null, missingReason: "Late" }), "points"],
    ["thousands of people", changed(13, { value: 1604.2 }), "points"],
    ["zero people", changed(13, { value: 0 }), "points"],
    ["more than 3 million people", changed(13, { value: 3000001 }), "points"],
    ["a month 26% above January", changed(13, { value: 2016000 }), "points"],
    ["another value than the newest month", { value: 1589300 }, "value"],
    ["no categories", { breakdowns: undefined }, "breakdowns"],
    ["four categories", groups(rows.slice(0, 4)), "breakdowns"],
    ["an unknown category", groups([...rows.slice(0, 4), { ...rows[4], label: "Adults" }]), "breakdowns"],
    ["categories with another total", groups([...rows.slice(0, 4), { ...rows[4], value: 5 }]), "breakdowns"],
    ["a comparison", { comparators: [comparator] }, "comparators"],
    ["unclear export rights", { reuse: { display: "allowed", exports: "unknown", note: "" } }, "reuse.exports"],
  ] as [string, Partial<DatasetPublicProjection["release"]>, string][])("refuses %s", (_name, changes, field) => {
    expect(hubReleaseProblem(familyCareProjection(changes).release)).toMatch(new RegExp(`^${field}: `));
  });

  it("needs the year before for January and February", () => {
    const { release: january } = familyCareProjection({}, { now: [1600000] });
    expect(hubReleaseProblem({ ...january, points: january.points.slice(1) })).toMatch(/^points: .*January 2027/);
  });

  it("does not take another series for this figure", () => {
    const other = { ...release, breakdowns: undefined, source: { ...release.source, seriesId: "OTHER" } };
    expect(hubReleaseProblem(other)).toBeNull();
    expect(() => applyHubRelease(reader, { ...familyCareProjection(), release: other })).toThrow("does not describe");
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  isDataFigureData,
  withFigureOption,
  type DataFigureData,
  type DataFigureOptions,
  type DatasetPublicProjection,
} from "../packages/content-core/src/data-figure";
import { formatDatasetMargin, formatDatasetValue, renderDataFigure, renderDatasetChart } from "../packages/content-core/src/data-figure-render";
import type { DatasetBreakdown, DatasetUnit } from "../packages/content-core/src/datasets";

const data: DataFigureData = {
  datasetId: "synthetic-rate",
  version: { mode: "pinned", releaseId: "september-2026" },
  display: "expanded",
};

function projection(): DatasetPublicProjection {
  return {
    datasetId: "synthetic-rate",
    releaseId: "september-2026",
    revision: 2,
    digest: "a".repeat(64),
    approvedAt: "2026-10-20T14:00:00.000Z",
    release: {
      label: "Synthetic employment rate",
      unit: "percent",
      value: 4.2,
      period: { start: "2026-09-01", end: "2026-09-30", label: "September 2026" },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "seasonally_adjusted",
      points: [
        { period: "2026-06-30", value: 4 },
        { period: "2026-07-31", value: 4.1 },
        { period: "2026-08-31", value: null, missingReason: "Not reported" },
        { period: "2026-09-30", value: 4.2 },
        { period: "2026-10-31", value: 4.3 },
      ],
      chartText: "The synthetic rate is 4.2%. August is not reported. These values are for testing.",
      methodNote: "Synthetic monthly observations. No interpolation across missing data.",
      comparators: [],
      source: {
        publisher: "Example agency",
        title: "Synthetic monthly release",
        url: "https://example.test/data",
        seriesId: "example-rate",
      },
      releasedOn: "2026-10-15",
      verifiedOn: "2026-10-16",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "denied", note: "Example agency" },
    },
  };
}

describe("data figure block contract", () => {
  it("takes a plugin embed only with the latest approved release and a known size", () => {
    const latest: DataFigureData = { ...data, version: { mode: "latestApproved" } };
    const embed = { plugin: "data-hub", id: "electricity-price" };
    expect(isDataFigureData({ ...latest, embed }, true)).toBe(true);
    expect(isDataFigureData({ ...latest, embed: { ...embed, size: "large" } }, true)).toBe(true);
    expect(isDataFigureData({ ...data, embed }, true)).toBe(false);
    for (const change of [{ size: "medium" }, { size: 400 }, { plugin: "../x" }, { id: "" }, { id: 'a"b' }, { src: "https://example.test" }])
      expect(isDataFigureData({ ...latest, embed: { ...embed, ...change } }, true)).toBe(false);
  });
  it("frames the embed without permissions in place of the chart, and keeps the data around it", () => {
    const embedded: DataFigureData = { ...data, display: "compact", version: { mode: "latestApproved" }, embed: { plugin: "data-hub", id: "electricity-price", size: "small" } };
    const html = renderDataFigure("figure-1", embedded, projection());
    expect(html).toContain('src="/plugin-embeds/data-hub/electricity-price/synthetic-rate/"');
    expect(html).toContain('sandbox=""');
    expect(html).toContain("cms-data-figure__embed--small");
    expect(html).toContain('title="Synthetic employment rate chart"');
    expect(html).not.toContain("<svg");
    for (const kept of ["Synthetic employment rate</h2>", "4.2%", "The synthetic rate is 4.2%.", "View source values", "Synthetic monthly release", "Released October 15, 2026"])
      expect(html).toContain(kept);
    // Closed details would keep the frame out of sight and unloaded.
    expect(html.indexOf("<iframe")).toBeLessThan(html.indexOf("<details"));
    expect(renderDataFigure("figure-1", embedded, projection(), 2, "https://njpbs.org")).toContain('src="https://njpbs.org/plugin-embeds/');
    expect(renderDataFigure("figure-1", { ...embedded, options: { only: "table" } }, projection())).not.toContain("<iframe");
    expect(renderDataFigure("figure-1", { ...embedded, options: { only: "chart" } }, projection())).toContain("<iframe");
  });
  it("makes no new formatter for the values of a figure (#2220)", () => {
    const made = [vi.spyOn(Intl, "NumberFormat"), vi.spyOn(Intl, "DateTimeFormat")];
    try {
      expect(renderDataFigure("rate", data, projection())).toContain("October 15, 2026");
      for (const formatter of made) expect(formatter).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("strictly rejects unknown fields, invalid ids, and incomplete publish data", () => {
    expect(isDataFigureData(data, true)).toBe(true);
    expect(isDataFigureData({ ...data, extra: true }, true)).toBe(false);
    expect(isDataFigureData({ ...data, datasetId: "bad/id" }, true)).toBe(false);
    expect(isDataFigureData({ ...data, display: "chart" }, true)).toBe(false);
    expect(isDataFigureData({ datasetId: "", version: { mode: "pinned", releaseId: "" }, display: "compact" })).toBe(true);
    expect(isDataFigureData({ datasetId: "", version: { mode: "pinned", releaseId: "" }, display: "compact" }, true)).toBe(false);
    expect(isDataFigureData({ ...data, version: { mode: "latestApproved", releaseId: "forged" } }, true)).toBe(false);
  });
});

describe("data figure renderer", () => {
  // The unit stands above the chart, so a label on the axis has only a sign. The table has the full value.
  it.each([["number", "0", "15.92"], ["jobs", "0", "15.92"], ["people", "0", "15.92"], ["usd", "$0", "$15.92"], ["usd_month", "$0", "$15.92"],
    ["usd_hour", "$0", "$15.92"], ["usd_billion", "$0 billion", "$15.92 billion"], ["cents_kwh", "0", "15.92"]] as const)("includes zero in the range of %s", (unit, bottom, top) => {
    const item = projection();
    item.release.unit = unit;
    item.release.points = [{ period: "2020-01-01", value: 11 }, { period: "2023-01-01", value: 14.13 }, { period: "2026-01-01", value: 15.92 }];
    const markup = renderDataFigure("wages", data, item);
    expect(markup).toContain(`Scale bottom: </span>${bottom}</span>`);
    expect(markup).toContain(`Scale top: </span>${top}</span>`);
    expect(markup).toContain(`<td>${formatDatasetValue(11, unit)}</td>`);
    expect(markup).not.toContain('d="M 56 276'); // A positive observation stays above zero.
  });

  it("preserves negative counts and shows the zero end of their range", () => {
    const item = projection();
    item.release.unit = "jobs";
    item.release.points = [{ period: "2026-01-01", value: -20 }, { period: "2026-02-01", value: -10 }, { period: "2026-03-01", value: -15 }];
    const markup = renderDataFigure("job-loss", data, item);
    expect(markup).toContain("Scale bottom: </span>-20</span>");
    expect(markup).toContain("Scale top: </span>0</span>");
    expect(markup).not.toMatch(/Infinity|NaN/);
  });

  it("keeps zero amounts on the baseline and distinguishes missing observations", async () => {
    const item = projection();
    item.release.unit = "people";
    item.release.value = 0;
    item.release.points = [{ period: "2026-01-01", value: 0 }, { period: "2026-01-02", value: 0 }, { period: "2026-02-01", value: 0 }];
    const compiled = await import("../functions/lib/dataset-figures.js");
    for (const render of [renderDataFigure, compiled.renderDataFigure]) {
      const markup = render("empty-count", data, item);
      expect(markup).toContain('class="cms-data-figure__series" d="M 56 276 L 85.68 276 L 976 276"');
      expect(markup).toContain("Scale baseline: </span>0</span>");
      expect(markup).toContain("cms-data-figure__value-axis--baseline");
      expect(markup).not.toMatch(/Infinity|NaN/);
    }
    item.release.points = ["2026-01-01", "2026-02-01", "2026-03-01"].map((period) => ({ period, value: null, missingReason: "Not reported" }));
    const missing = renderDataFigure("missing-count", data, item);
    expect(missing).toContain('class="cms-data-figure__point-label">Missing</span>');
    expect(missing).not.toContain('class="cms-data-figure__point"');
    expect(missing).not.toMatch(/Infinity|NaN/);
  });

  it("retains the month for same-month snapshots compared across years", () => {
    const item = projection();
    item.release.period = { start: "2026-07-01", end: "2026-07-31", label: "July 2026" };
    item.release.points = [{ period: "2024-07-31", value: 3.9 }, { period: "2025-07-31", value: 4 }, { period: "2026-07-31", value: 4.2 }];
    const markup = renderDataFigure("july-comparison", data, item);
    expect(markup).toContain('class="cms-data-figure__axis-start">Jul 2024</span>');
    expect(markup).toContain('class="cms-data-figure__axis-end">Jul 2026</span>');
  });

  it("uses year labels for annual observations in source and compiled renderers", async () => {
    const item = projection();
    item.release.unit = "usd_hour";
    item.release.period = { start: "2026-01-01", end: "2026-12-31", label: "2026 annual rate" };
    item.release.points = [{ period: "2020-01-01", value: 11 }, { period: "2023-01-01", value: 14.13 }, { period: "2026-01-01", value: 15.92 }];
    const compiled = await import("../functions/lib/dataset-figures.js");
    for (const render of [renderDataFigure, compiled.renderDataFigure]) {
      const markup = render("annual-wage", data, item);
      expect(markup).toContain('class="cms-data-figure__axis-start">2020</span>');
      expect(markup).toContain('class="cms-data-figure__axis-end">2026</span>');
      expect(markup).toContain('<th scope="row">2020</th><td>$11 per hour</td>');
    }
    item.release.points = [{ period: "2026-01-01", value: 11 }, { period: "2026-01-15", value: 12 }, { period: "2026-02-01", value: 15.92 }];
    expect(renderDataFigure("monthly-wage", data, item)).toContain('class="cms-data-figure__axis-end">Feb 2026</span>');
  });

  it("keeps approved decimal precision in the headline and source values", async () => {
    const precise = projection();
    precise.release.value = 0.30000000000000004;
    precise.release.points[0].value = 0.0000123456789;
    precise.release.points[1].value = 1e-10;
    const compiled = await import("../functions/lib/dataset-figures.js");
    for (const render of [renderDataFigure, compiled.renderDataFigure]) {
      const html = render("precise-values", data, precise);
      expect(html).toContain("0.30000000000000004%");
      expect(html).toContain("<td>0.0000123456789%</td>");
      expect(html).toContain("<td>1E-10%</td>");
    }
  });

  it("escapes projected text and refuses an unsafe source URL", () => {
    const escaped = projection();
    escaped.release.label = '<script>alert("label")</script>';
    escaped.release.chartText = "<img src=x onerror=alert(1)>";
    const markup = renderDataFigure("figure-a", data, escaped);
    expect(markup).toContain("&lt;script&gt;");
    expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(markup).not.toContain("<script>");
    expect(markup).not.toContain("<img");

    const unsafe = projection();
    unsafe.release.source.url = "javascript:alert(1)";
    const refused = renderDataFigure("figure-a", data, unsafe);
    expect(refused).toContain("unavailable");
    expect(refused).not.toContain("javascript:");
    expect(refused).not.toContain("Synthetic employment rate");

    const privateEvidence = projection() as DatasetPublicProjection & {
      release: DatasetPublicProjection["release"] & { reuse: { evidence: string } };
    };
    privateEvidence.release.reuse.evidence = "private workflow evidence";
    expect(renderDataFigure("figure-a", data, privateEvidence)).toContain("unavailable");

    const licensed = projection();
    licensed.release.reuse.license = "CC BY 4.0";
    expect(renderDataFigure("figure-a", data, licensed)).not.toContain("unavailable");
    licensed.release.reuse.license = "x".repeat(301);
    expect(renderDataFigure("figure-a", data, licensed)).toContain("unavailable");
  });

  it("links the files of the shown revision unless export rights are denied", () => {
    expect(renderDataFigure("figure-a", data, projection())).not.toContain("Download the data");
    const licensed = projection();
    licensed.release.reuse = { ...licensed.release.reuse, exports: "allowed", license: "CC <BY> 4.0" };
    const html = renderDataFigure("figure-a", data, licensed);
    expect(html).toContain('<p class="cms-data-figure__downloads"><strong>Download the data:</strong> ' +
      '<span class="cms-data-figure__download-links"><a href="/api/v1/datasets/synthetic-rate/september-2026.csv?revision=2" download>CSV</a> ' +
      '<a href="/api/v1/datasets/synthetic-rate/september-2026.json?revision=2" download>JSON</a></span> <span>License: CC &lt;BY&gt; 4.0</span></p></figcaption>');
    // The Boardwalk preview runs on another origin, so its links name the public site.
    expect(renderDataFigure("figure-a", data, licensed, 2, "https://njpbs.org"))
      .toContain('<a href="https://njpbs.org/api/v1/datasets/synthetic-rate/september-2026.csv?revision=2" download>CSV</a>');
    licensed.release.reuse.license = "";
    const open = renderDataFigure("figure-a", data, licensed);
    expect(open).toContain("download>JSON</a></span></p></figcaption>");
    expect(open).not.toContain("License:");
    licensed.release.reuse.exports = "denied";
    expect(renderDataFigure("figure-a", data, licensed)).not.toContain("Download the data");
  });

  it("splits a line at missing data and does not invent a one-point trend", () => {
    const withGap = renderDataFigure("figure-gap", data, projection());
    expect(withGap.match(/class="cms-data-figure__series"/g)).toHaveLength(2);
    expect(withGap).toContain("Not reported");

    // An observation between two gaps has no line, so its marker is all that shows it.
    const apart = projection();
    apart.release.points = [4, null, 4, null, 4].map((value, index) => ({ period: `2026-0${index + 1}-28`, value, ...(value === null ? { missingReason: "Not reported" } : {}) }));
    const markers = renderDataFigure("figure-apart", data, apart);
    expect(markers.match(/class="cms-data-figure__point"/g)).toHaveLength(3);
    expect(markers).not.toContain('class="cms-data-figure__series"');
    expect(markers).toContain('<span class="cms-data-figure__sr-only">Value: </span>4%</span>');

    // One observation that is the headline value adds nothing beside it, and stands alone without it.
    const single = projection();
    single.release.points = [{ period: "2026-09-30", value: 4.2 }];
    const number = "<dt>Sep 2026</dt><dd>4.2%</dd>";
    const onePoint = renderDataFigure("figure-point", data, single);
    for (const absent of ["<svg", number]) expect(onePoint).not.toContain(absent);
    expect(renderDataFigure("figure-point", { ...data, options: { only: "chart" } }, single)).toContain(number);

    single.release.points = [{ period: "2026-09-30", value: null, missingReason: "Not reported" }];
    expect(renderDataFigure("figure-missing", data, single)).toContain("<dt>Sep 2026</dt><dd>Missing</dd>");
  });

  it("shows two observations as numbers with the change in words", () => {
    const show = (unit: DatasetUnit, values: number[], margins: (number | undefined)[] = [], [start, end, label] = ["2025-01-01", "2025-12-31", "Calendar year 2025"]) => {
      const item = projection();
      const first = `${Number(start.slice(0, 4)) - 1}${start.slice(4)}`;
      Object.assign(item.release, { unit, value: values[1], period: { start, end, label } });
      item.release.points = [first, start].map((period, index) => ({ period, value: values[index], ...(margins[index] === undefined ? {} : { marginOfError: margins[index] }) }));
      const markup = renderDataFigure("two", data, item);
      expect(markup).not.toContain("<svg");
      return /<dl>(.*?)<\/dl><p class="cms-data-figure__change">(.*?)<\/p>/.exec(markup)!.slice(1).map((part) => part.replace(/<[^>]+>/g, " ").replace(/ +/g, " ").trim());
    };
    expect(show("usd", [10095, 10570])).toEqual(["2024 $10,095 2025 $10,570", "Up $475 (4.7%) from 2024 to 2025."]);
    expect(show("percent", [4.3, 4])[1]).toBe("Down 0.3 percentage points from 2024 to 2025.");
    expect(show("jobs", [-1300, 1200])[1]).toBe("Up 2,500 jobs from 2024 to 2025.");
    expect(show("people", [5, 5])[1]).toBe("No change from 2024 to 2025.");
    // A school year has the form that its release uses. The table and the files keep the exact amounts.
    expect(show("usd", [12055398333, 12427526443], [], ["2026-07-01", "2027-06-30", "2026-27 school year"]))
      .toEqual(["2025-26 $12.1 billion 2026-27 $12.4 billion", "Up $372.1 million (3.1%) from 2025-26 to 2026-27."]);
    expect(show("usd", [1, 2], [], ["2026-07-01", "2027-06-30", "Fiscal year 2027"])[0]).toBe("2026 $1 2027 $2");
    // A survey difference inside its margins is not a change.
    expect(show("usd", [107112, 107797], [1023, 1374])).toEqual(["2024 $107,112 ± $1,023 2025 $107,797 ± $1,374", "The difference of $685 between 2024 and 2025 is within the margins of error."]);
    // Equal estimates are not a proof of no change. A margin of zero is an exact value.
    for (const margins of [[1, 2], [1, undefined], [undefined, 0]])
      expect(show("percent", [5, 5], margins)[1]).toBe("The estimates for 2024 and 2025 are the same, but the real values may differ.");
    expect(show("percent", [5, 5], [0, 0])[1]).toBe("No change from 2024 to 2025.");
    // With one margin only, the sentence does not call the difference a change.
    expect(show("usd", [100, 110], [undefined, 1])).toEqual(["2024 $100 2025 $110 ± $1", "The difference between 2024 and 2025 is $10. The margin of error for 2024 is not given, so this may not be a real change."]);
    expect(show("usd", [100, 110], [1, undefined])[1]).toContain("The margin of error for 2025 is not given");
    expect(show("usd", [100, 110], [undefined, 12])[1]).toBe("The difference of $10 between 2024 and 2025 is within the margins of error.");
    expect(show("usd", [100, 110], [0, 1])[1]).toBe("Up $10 (10%) from 2024 to 2025.");
  });

  it("names the day of observations that share one month", () => {
    const item = projection();
    item.release.points = ["2026-09-01", "2026-09-30"].map((period, index) => ({ period, value: 4 + index }));
    const two = renderDataFigure("days", data, item);
    expect(two).toContain("<dt>Sep 1, 2026</dt><dd>4%</dd>");
    expect(two).toContain("Up 1 percentage point from Sep 1, 2026 to Sep 30, 2026.");
    item.release.points.splice(1, 0, { period: "2026-09-15", value: 6 });
    expect(renderDataFigure("days", data, item)).toContain('axis-start">Sep 1, 2026</span><span class="cms-data-figure__axis-end">Sep 30, 2026</span>');
    item.release.points[0].period = "2026-08-31";
    expect(renderDataFigure("days", data, item)).toContain('axis-start">Aug 2026</span><span class="cms-data-figure__axis-end">Sep 2026</span>');
  });

  it("names the year of an observation the way the release writes its own period", () => {
    const years = (label: string, day: string) => {
      const item = projection();
      item.release.period = { start: "2026-07-01", end: "2027-06-30", label };
      item.release.points = [2025, 2026, 2027].map((year, index) => ({ period: `${year}-${day}`, value: index + 1 }));
      return [...renderDataFigure("years", data, item).matchAll(/<tr><th scope="row">(.*?)<\/th>/g)].map(([, year]) => year);
    };
    // The date can be at the start, in the middle or at the end of the year that crosses January.
    expect(years("2026-27 school year", "07-01")).toEqual(["2025-26", "2026-27", "2027-28"]);
    for (const day of ["05-01", "06-30"]) expect(years("2026-27 school year", day)).toEqual(["2024-25", "2025-26", "2026-27"]);
    expect(years("Fiscal year 2027", "07-01")).toEqual(["2026", "2027", "2028"]);
    for (const day of ["05-01", "06-30"]) expect(years("Fiscal year 2027", day)).toEqual(["2025", "2026", "2027"]);
  });

  it("rounds a large amount only where the table has the exact one", () => {
    const item = projection();
    Object.assign(item.release, { unit: "usd", value: 60743569000, points: [{ period: "2026-06-30", value: 60743569000 }] });
    const markup = renderDataFigure("budget", data, item);
    expect(markup).toContain('__value">$60.7 billion</p>');
    expect(markup).toContain("<td>$60,743,569,000</td>");
    // Without the table, the number and the observations keep every digit.
    expect(renderDataFigure("budget", { ...data, options: { only: "number" } }, item)).toContain('__value">$60,743,569,000</p>');
    expect(renderDataFigure("budget", { ...data, options: { only: "chart" } }, item)).toContain("<dd>$60,743,569,000</dd>");
    item.release.points[0].value = 1;
    expect(renderDataFigure("budget", data, item)).toContain('__value">$60,743,569,000</p>');
  });

  it("draws each list of categories as bars, in the order it asks for", async () => {
    const item = projection();
    const list = { title: "By county", rows: [{ label: "Atlantic", value: 3 }, { label: "Essex", value: 6 }, { label: "Salem", value: 1.5 }] };
    const compiled = await import("../functions/lib/dataset-figures.js");
    const bars = (breakdown: DatasetBreakdown, render = renderDataFigure) => {
      item.release.breakdowns = [breakdown];
      const markup = render("bars", data, item);
      const [, attributes, rows] = /<ul class="cms-data-figure__bars([^>]*)>(.*?)<\/ul>/.exec(markup) ?? [];
      return { markup, attributes, rows: [...(rows ?? "").matchAll(/<li class="cms-data-figure__bar"><span>(.*?)<\/span> <span style="(.*?)">(.*?)<b>(.*?)<\/b>/g)].map(([, name, style, bar, value]) => [name, style, Boolean(bar), value]) };
    };
    expect(bars(list).rows.map(([name]) => name)).toEqual(["Atlantic", "Essex", "Salem"]);
    expect(bars(list).markup).toContain('<th scope="col">Category</th>');
    for (const render of [renderDataFigure, compiled.renderDataFigure]) {
      const ranked = bars({ ...list, rowLabel: "County", order: "highest", markValue: true }, render);
      expect(ranked.rows).toEqual([["New Jersey", "--end:70", false, "4.2%"], ["Essex", "--end:100", true, "6%"], ["Atlantic", "--end:50", true, "3%"], ["Salem", "--end:25", true, "1.5%"]]);
      expect(ranked.attributes).toContain("--mark:70");
      // The table keeps the order of the release, to look up a name.
      expect(ranked.markup).toContain('<th scope="col">County</th><th scope="col">Value</th></tr></thead><tbody><tr><th scope="row">Atlantic</th>');
    }
    expect(bars({ ...list, order: "listed" } as never).markup).toContain("unavailable");

    // Signed values grow from one zero line. A temperature has no true zero, so it has no bars.
    item.release.unit = "jobs";
    const signed = bars({ title: "By industry", rows: [{ label: "Construction", value: 600 }, { label: "Government", value: -200 }] });
    expect(signed.attributes).toContain("--zero:25");
    expect(signed.rows.map(([, style]) => style)).toEqual(["--from:25;--size:75;--end:100", "--from:0;--size:25;--end:100"]);
    item.release.unit = "fahrenheit";
    expect(bars(list).rows).toEqual([]);
  });

  it("scopes SVG and disclosure ids to each repeated block use", () => {
    const first = renderDataFigure("figure-first", data, projection());
    const second = renderDataFigure("figure-second", data, projection());
    expect(first).toContain('id="data-figure-figure-first-chart-title"');
    expect(first).toContain('id="data-figure-figure-first-details"');
    expect(second).toContain('id="data-figure-figure-second-chart-title"');
    expect(second).toContain('id="data-figure-figure-second-details"');
    expect(first).not.toContain("data-figure-figure-second");
    expect(second).not.toContain("data-figure-figure-first");
  });

  it("binds accessible chart, table, source, and metadata to the admitted projection", () => {
    const markup = renderDataFigure("figure-bound", data, projection(), 3);
    expect(markup).toContain("<h3>Synthetic employment rate</h3>");
    expect(markup).toContain('role="img" aria-labelledby="data-figure-figure-bound-chart-title data-figure-figure-bound-chart-description"');
    expect(markup).toContain("The synthetic rate is 4.2%");
    expect(markup).toContain("Scale top: </span>4.3%");
    expect(markup).toContain("Scale bottom: </span>4%");
    expect(markup).toContain("<table>");
    expect(markup).toContain("<caption>Source values for Synthetic employment rate</caption>");
    expect(markup).toContain('<th scope="col">Period</th>');
    expect(markup).toContain('<th scope="row">August 31, 2026</th>');
    expect(markup).toContain('href="https://example.test/data"');
    expect(markup).toContain("Released October 15, 2026");
    expect(markup).toContain("Verified October 16, 2026");
    expect(markup).toContain("Credit:</strong> Example agency");

    expect(markup).not.toContain("Next release");
    const planned = projection();
    planned.release.nextReleaseOn = "2026-11-20";
    expect(renderDataFigure("figure-bound", data, planned)).toContain("<span>Next release expected November 20, 2026</span>");
    planned.release.nextReleaseOn = planned.release.releasedOn;
    expect(renderDataFigure("figure-bound", data, planned)).toContain("unavailable");

    const split = projection();
    split.release.breakdowns = [{ title: "By <industry>", rows: [{ label: "Trade & transport", value: 1.5 }, { label: "Government", value: 0 }] }];
    const withCategories = renderDataFigure("figure-bound", data, split, 3);
    const table = /<div class="cms-data-figure__values"><div [^>]*aria-label="By &lt;industry&gt;">.*?<\/table><\/div><\/div>/.exec(withCategories)![0];
    const withoutBars = (html: string) => html.replace(/<div class="cms-data-figure__bar-charts">.*?<\/ul><\/div><\/div>/, "");
    expect(withCategories).toContain("<span>Trade &amp; transport</span>");
    expect(table).toContain('<tr><th scope="row">Trade &amp; transport</th><td>1.5%</td></tr><tr><th scope="row">Government</th><td>0%</td></tr>');
    // The categories are the only change to the figure.
    expect(withoutBars(withCategories).replace(table, "")).toBe(markup);
    // Each list has its own table, in the order of the release.
    split.release.breakdowns.push({ title: "By county", rows: [{ label: "Essex", value: 2 }] });
    const two = renderDataFigure("figure-bound", data, split, 3);
    expect(withoutBars(two).replace(/<div class="cms-data-figure__values"><div [^>]*aria-label="By county">.*?<\/table><\/div><\/div>/, "")).toBe(withoutBars(withCategories));
    expect(two.indexOf("<caption>By &lt;industry&gt;")).toBeLessThan(two.indexOf("<caption>By county"));
    split.release.breakdowns[1].title = "By <industry> ";
    expect(renderDataFigure("figure-bound", data, split)).toContain("unavailable");
    split.release.breakdowns = [{ title: "By county", rows: [] }];
    expect(renderDataFigure("figure-bound", data, split)).toContain("unavailable");
    split.release.breakdowns = [];
    expect(renderDataFigure("figure-bound", data, split)).toContain("unavailable");

    const mismatched = projection();
    mismatched.datasetId = "another-dataset";
    expect(renderDataFigure("figure-bound", data, mismatched)).toContain("unavailable");

    const compact = renderDataFigure("figure-compact", { ...data, display: "compact" }, projection());
    expect(compact.indexOf("View chart, source values and method")).toBeLessThan(compact.indexOf("<svg"));
    expect(compact.match(/<table>/g)).toHaveLength(1);
    expect(compact).toContain("The synthetic rate is 4.2%");
  });

  it("keeps the expanded source table separate from method notes and adds a column only for missing observations", async () => {
    const compiled = await import("../functions/lib/dataset-figures.js");
    for (const render of [renderDataFigure, compiled.renderDataFigure]) {
      const item = projection();
      const markup = render("figure-source-table", data, item);
      const [table, method] = Array.from(markup.matchAll(/<details\b[^>]*>(.*?)<\/details>/gs), match => match[1]);
      expect(table).toContain('<th scope="col">Note</th>');
      expect(table).toContain("<td>Missing</td><td>Not reported</td>");
      expect(table).toContain("<td>4%</td><td></td>");
      expect(table).not.toContain(item.release.methodNote);
      expect(method).toContain(item.release.methodNote);
      expect(method).not.toContain("<table>");

      item.release.points = item.release.points.filter(point => point.value !== null);
      const complete = render("figure-source-table", data, item);
      expect(complete).not.toContain('<th scope="col">Note</th>');
      expect(complete).toContain("<td>4%</td></tr>");
    }
  });

  it("keeps headline coverage tied to its approved period when the chart spans other dates", () => {
    const item = projection();
    const markup = renderDataFigure("figure-coverage", data, item);
    expect(markup).toContain("September 1, 2026 through September 30, 2026");
    expect(markup).toContain("Released October 15, 2026");

    item.release.period.start = item.release.period.end;
    const singleDay = renderDataFigure("figure-coverage", data, item);
    expect(singleDay).toContain("Headline coverage:</strong> September 30, 2026</p>");
  });
});

describe("frozen data figure admission", () => {
  it("keeps dataset revisions outside the seal while every editorial change changes it", async () => {
    const { editorialSnapshotDigest } = await import("../functions/lib/dataset-refresh-identity.js");
    const snapshot = { sourceVersion: 2, metadata: { title: "Published story", slug: "published-story" },
      blocks: [{ id: "figure-a", data }], datasetFigures: { revision: 1 } };
    const seal = editorialSnapshotDigest(snapshot);
    expect(editorialSnapshotDigest({ ...snapshot, datasetFigures: { revision: 2 } })).toBe(seal);
    for (const changed of [
      { ...snapshot, sourceVersion: 3 },
      { ...snapshot, metadata: { ...snapshot.metadata, title: "Changed story" } },
      { ...snapshot, blocks: [{ id: "figure-a", data: { ...data, display: "compact" } }] },
      { ...snapshot, newEditorialField: "New value" },
    ]) expect(editorialSnapshotDigest(changed)).not.toBe(seal);
  });

  it("rejects duplicate, orphaned, private and mismatched bindings", async () => {
    const { isDatasetFigures, createDatasetFigureResolver } = await import("../packages/content-core/src/dataset-figures");
    const release = projection();
    const binding = { blockId: "figure-a", datasetId: data.datasetId, releaseId: release.releaseId,
      revision: release.revision, digest: release.digest };
    const frozen = { figures: [binding], releases: [release] };
    expect(isDatasetFigures(frozen)).toBe(true);
    expect(isDatasetFigures({ figures: [binding, binding], releases: [release] })).toBe(false);
    expect(isDatasetFigures({ figures: [binding], releases: [] })).toBe(false);
    expect(isDatasetFigures({ ...frozen, private: "workflow" })).toBe(false);
    const resolve = createDatasetFigureResolver(frozen);
    expect(resolve("figure-a", data)?.releaseId).toBe("september-2026");
    expect(resolve("different-block", data)).toBeNull();
    expect(resolve("figure-a", { ...data, version: { mode: "pinned", releaseId: "different-release" } })).toBeNull();
  });

  it("refuses two electricity figures on the Data Hub, also when they share one release", async () => {
    const { validateFrozenDatasetFigures } = await import("../functions/lib/dataset-dependencies.js");
    const { defaultDataHubBlocks } = await import("../packages/content-core/src/data-hub-composition");
    const { electricityProjection } = await import("../site/tests/fixtures/hub-electricity");
    const figure = electricityProjection();
    const block = (id: string, order: number) => ({ id, type: "data_figure", order, visible: true,
      data: { datasetId: figure.datasetId, version: { mode: "latestApproved" }, display: "expanded" } });
    const snapshot = (ids: string[]) => ({ blocks: [...defaultDataHubBlocks(), ...ids.map((id, index) => block(id, 25 + index))],
      datasetFigures: { figures: ids.map(blockId => ({ blockId, datasetId: figure.datasetId, releaseId: figure.releaseId,
        revision: figure.revision, digest: figure.digest })), releases: [figure] } });
    expect(() => validateFrozenDatasetFigures(snapshot(["one"]))).not.toThrow();
    expect(() => validateFrozenDatasetFigures(snapshot(["one", "two"]))).toThrow("Keep one electricity data figure");
  });

  it("refuses a small deduplicated input whose repeated figures exceed the HTML budget", async () => {
    const { validateFrozenDatasetFigures } = await import("../functions/lib/dataset-dependencies.js");
    const release = projection();
    const blocks = Array.from({ length: 200 }, (_, index) => ({ id: `figure-${String(index).padStart(3, "0")}`,
      type: "data_figure", visible: true, order: index, data }));
    const snapshot = { blocks, datasetFigures: { figures: blocks.map(block => ({ blockId: block.id,
      datasetId: data.datasetId, releaseId: release.releaseId, revision: release.revision, digest: release.digest })), releases: [release] } };
    expect(() => validateFrozenDatasetFigures(snapshot)).toThrow("rendered data figures exceed 256 KiB");
  });

  it("names a Page for the site menus without writing its figures, and still measures them when the Page is served", async () => {
    const { projectPublicPageDocument, publicPageNavigationIdentity } = await import("../functions/lib/public-content-projection.js");
    const { pageDocument } = await import("../site/tests/fixtures/published-pages/fixtures");
    const release = projection(), document = pageDocument("about");
    release.release.points = Array.from({ length: 120 }, (_, index) => ({
      period: new Date(Date.UTC(2016, index + 10, 0)).toISOString().slice(0, 10), value: 4 }));
    release.release.value = 4;
    const blocks = Array.from({ length: 40 }, (_, index) => ({ id: `figure-${String(index).padStart(3, "0")}`,
      type: "data_figure", visible: true, order: index, data }));
    const pageId = `page-${"1".repeat(32)}`;
    document.publiclyVisible = true;
    document.template = "genericPage";
    document.published.metadata.slug = "figures";
    document.published.blocks = blocks;
    document.published.datasetFigures = { figures: blocks.map(block => ({ blockId: block.id,
      datasetId: data.datasetId, releaseId: release.releaseId, revision: release.revision, digest: release.digest })), releases: [release] };
    const input = { pageId, document, now: new Date("2026-12-24T12:00:00.000Z") };
    expect(publicPageNavigationIdentity(input)).toEqual({ pageId, path: "/figures/" });
    expect(() => projectPublicPageDocument({ ...input, assets: new Map() })).toThrow("rendered data figures exceed 256 KiB");
    document.published.datasetFigures.releases = [];
    expect(() => publicPageNavigationIdentity(input)).toThrow("The frozen data figures are invalid.");
  });
});

describe("a data figure with margins of error", () => {
  const build = () => {
    const figure = projection();
    figure.release.breakdowns = [{ title: "By age", rows: [{ label: "Under 19", value: 3.1, marginOfError: 0.5 }, { label: "19 to 64", value: 9 }] }];
    return figure;
  };
  const show = (figure: DatasetPublicProjection) => renderDataFigure("figure-bound", data, figure);
  it("shows them in words, in each table and beside a comparison", () => {
    const figure = build();
    const { release } = figure;
    release.marginOfError = 1;
    release.points[0].marginOfError = 0;
    release.comparators = [{ label: "Last year", unit: "percent", value: 4, marginOfError: 0.1, period: release.period, geography: release.geography,
      adjustment: release.adjustment, source: release.source, comparisonNote: "" }];
    const html = show(figure);
    expect(html).toContain("Margin of error: plus or minus 1 percentage point, at the 90% confidence level.</p>");
    expect(html.match(/<th scope="col">Margin of error \(90% confidence\)<\/th>/g)).toHaveLength(2);
    expect(html).toContain("<td>4%</td><td>±0 percentage points</td><td></td></tr>");
    expect(html).toContain("<td>Missing</td><td>Not given</td><td>Not reported</td></tr>");
    expect(html).toContain('<th scope="row">Under 19</th><td>3.1%</td><td>±0.5 percentage points</td></tr><tr><th scope="row">19 to 64</th><td>9%</td><td>Not given</td></tr>');
    expect(html).toContain("<dt>Margin of error (90% confidence)</dt><dd>±0.1 percentage points</dd>");
  });
  it("adds the column only to a table that has one, and refuses a wrong margin", () => {
    const figure = build();
    expect(show(figure).match(/Margin of error/g)).toHaveLength(1);
    figure.release.breakdowns![0].rows[0].marginOfError = -1;
    expect(show(figure)).toContain("unavailable");
    figure.release.breakdowns = undefined;
    figure.release.points[2].marginOfError = 0.1;
    expect(show(figure)).toContain("unavailable");
  });
  it("uses the unit of the value", () => {
    expect(formatDatasetMargin(1374, "usd")).toBe("$1,374");
    expect(formatDatasetMargin(0.3, "percent_change")).toBe("0.3 percentage points");
  });

  it("accepts only known options and keeps no empty ones", () => {
    const options = { only: "chart", heading: "Own", introduction: "Text", comparisons: false, breakdowns: false, method: false, downloads: false };
    expect(isDataFigureData({ ...data, options }, true)).toBe(true);
    for (const wrong of [{}, null, [], { only: "map" }, { heading: "" }, { heading: "x".repeat(301) }, { introduction: "x".repeat(1001) },
      { method: true }, { source: false }, { extra: 1 }])
      expect(isDataFigureData({ ...data, options: wrong }, true)).toBe(false);
    const one = withFigureOption(data, "method", false);
    expect(one).toEqual({ ...data, options: { method: false } });
    expect(withFigureOption(one, "method", undefined)).toEqual(data);
    expect(withFigureOption(withFigureOption(data, "heading", "Own"), "heading", "")).not.toHaveProperty("options");
  });

  it("shows the chosen parts, and always the measure, its source and its dates", () => {
    const full = projection();
    full.release.breakdowns = [{ title: "By county", rows: [{ label: "Essex", value: 2 }] }];
    full.release.comparators = [{ label: "U.S. rate", unit: "percent", value: 3.9, adjustment: full.release.adjustment, period: full.release.period,
      geography: { level: "nation", code: "US", label: "United States" }, source: full.release.source, comparisonNote: "Same table." }];
    full.release.reuse.exports = "allowed";
    const parts = { number: 'class="cms-data-figure__value"', chart: "<svg", table: "<caption>Source values", comparisons: "Comparison context",
      breakdowns: "<caption>By county", bars: '<ul class="cms-data-figure__bars', method: full.release.methodNote, downloads: "Download the data" };
    const shown = (options?: DataFigureOptions, display: "compact" | "expanded" = "expanded") => {
      const html = renderDataFigure("figure-a", { ...data, display, ...(options ? { options } : {}) }, full);
      for (const fixed of [full.release.label, full.release.source.title, "Released ", "Headline coverage"]) expect(html).toContain(fixed);
      return Object.entries(parts).filter(([, text]) => html.includes(text)).map(([name]) => name);
    };
    const notes = ["comparisons", "method", "downloads"];
    for (const display of ["compact", "expanded"] as const) {
      expect(shown(undefined, display)).toEqual(Object.keys(parts));
      expect(shown({ only: "number" }, display)).toEqual(["number", ...notes]);
      expect(shown({ only: "chart" }, display)).toEqual(["chart", "comparisons", "bars", "method", "downloads"]);
      expect(shown({ only: "chart", breakdowns: false }, display)).toEqual(["chart", ...notes]);
      expect(shown({ only: "table" }, display)).toEqual(["table", "comparisons", "breakdowns", "method", "downloads"]);
      for (const name of ["comparisons", "breakdowns", "method", "downloads"] as const)
        expect(shown({ [name]: false }, display)).toEqual(Object.keys(parts).filter((part) => part !== name && (name !== "breakdowns" || part !== "bars")));
      expect(shown({ only: "number", comparisons: false, method: false, downloads: false }, display)).toEqual(["number"]);
    }
    const plain = renderDataFigure("figure-a", { ...data, options: { only: "table", method: false, comparisons: false } }, full);
    expect(plain).not.toContain("<details");
    expect(renderDataFigure("figure-a", { ...data, display: "compact", options: { method: false } }, full)).toContain("<summary>View chart, source values and comparisons</summary>");
  });

  it("puts the own heading and introduction in place and keeps the name of the measure", () => {
    const html = renderDataFigure("figure-a", { ...data, options: { heading: "Rent <up>", introduction: "First.\nSecond & third." } }, projection(), 3);
    const { label, period } = projection().release;
    expect(html).toContain(`<h3>Rent &lt;up&gt;</h3><p class="cms-data-figure__introduction">First.\nSecond &amp; third.</p>`);
    expect(html).toContain(`<p class="cms-data-figure__context"><span>${label}</span><span>${period.label}</span>`);
    // Spaces alone change nothing.
    expect(renderDataFigure("figure-a", { ...data, options: { heading: " ", introduction: " " } }, projection())).toBe(renderDataFigure("figure-a", data, projection()));
  });

  it("gives an approval its New Jersey day and keeps a plain date as it is", () => {
    // 8:30 p.m. on the day before, in winter and in summer time.
    for (const [approvedAt, day] of [["2026-12-24T01:30:00.000Z", "December 23, 2026"], ["2026-07-01T00:30:00.000Z", "June 30, 2026"]]) {
      const evening = { ...projection(), approvedAt };
      Object.assign(evening.release, { changeKind: "correction", changeNote: "August is new.", nextReleaseOn: "2026-12-24" });
      const html = renderDataFigure("figure-a", data, evening);
      expect(html).toContain(`Corrected ${day}: August is new.`);
      expect(html).toContain("Next release expected December 24, 2026");
      expect(renderDatasetChart(evening)).toContain(`Approved ${day}.`);
    }
  });
});

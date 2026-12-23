import type { DatasetPublicProjection } from "./data-figure.ts";
import type { DatasetMargin, DatasetRelease } from "./datasets.ts";
import {
  CENSUS_US,
  censusCalendar,
  censusEstimates,
  censusMarginNote,
  isNewJersey,
  type CensusRelease,
} from "./data-hub-census.ts";
import {
  connectedHubGuidance,
  HUB_SOURCE_DATA,
  hubCategories,
  hubCredit,
  hubDateLabel,
  hubDownloads,
  hubEscape,
  hubPublished,
  hubReuseProblem,
  hubSwap,
  type HubPublished,
} from "./data-hub-electricity.ts";
import type { HubTextComparison } from "./data-hub-text-embed.ts";
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

type UninsuredRelease = CensusRelease & Pick<DatasetRelease, "breakdowns">;
/** The Census Bureau numbers its variables by table. The Data Hub adds the survey and the state. */
export const HUB_UNINSURED_SERIES = "ACS1-S2701_C05_001E-NJ";
/** The age groups of the figure, in its order. */
export const HUB_UNINSURED_AGES = ["Adults ages 19–64", "Children under 19"];
/** The Census Bureau changed its questions in this survey year. The figure says so. */
const FIRST_YEAR = 2025;
const LOWEST_RATE = 0.5;
const HIGHEST_RATE = 40;
const LARGEST_MARGIN = 3;

interface Rate {
  view: "national" | "ages";
  population: string;
  label: string;
  rate: number;
  moe: number;
  year: number;
}
export interface HubUninsuredMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  description: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  uninsuredRates: { year: number; population: string; marginLevel: number; comparison: string; records: Rate[] };
  comparisonsPublic: HubTextComparison[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubUninsured(release: UninsuredRelease): boolean {
  return release.source.seriesId === HUB_UNINSURED_SERIES && release.unit === "percent" && isNewJersey(release);
}
const oneDecimal = (value: number) => Number(value.toFixed(1)) === value;
const isRate = ({ value, marginOfError }: { value: number | null } & DatasetMargin): boolean =>
  value !== null &&
  oneDecimal(value) &&
  value >= LOWEST_RATE &&
  value <= HIGHEST_RATE &&
  marginOfError !== undefined &&
  oneDecimal(marginOfError) &&
  marginOfError > 0 &&
  marginOfError <= LARGEST_MARGIN &&
  marginOfError <= value;
const LIMITS = `Each rate is a percent from ${LOWEST_RATE} to ${HIGHEST_RATE} with one decimal at most. Each margin is above 0, ${LARGEST_MARGIN} percentage points at most, and not larger than its rate.`;
function rates(release: UninsuredRelease): { year: number; records: Rate[] } | string {
  const result = censusEstimates(release, {
    name: "uninsured rate",
    places: [CENSUS_US],
    isEstimate: isRate,
    limits: LIMITS,
  });
  if (typeof result === "string") return result;
  const { year } = result;
  if (year < FIRST_YEAR)
    return `period: The Data Hub uninsured rate needs the survey year ${FIRST_YEAR} or later. The Census Bureau changed its questions in ${FIRST_YEAR}.`;
  const rows = hubCategories(release)?.rows ?? [],
    ages = HUB_UNINSURED_AGES.map((label) => rows.find((row) => row.label === label));
  if (rows.length !== ages.length || !ages.every((row) => row && isRate(row)))
    return `breakdowns: The Data Hub uninsured rate needs the rate of each age group in New Jersey and its margin of error. Use these ${ages.length} categories: ${HUB_UNINSURED_AGES.join(", ")}. ${LIMITS}`;
  return (
    hubReuseProblem(release.reuse) ?? {
      year,
      records: [
        ...result.rows.map(({ label, value, moe }) => ({
          view: "national" as const,
          population: `${label} · all ages`,
          label,
          rate: value,
          moe,
          year,
        })),
        ...ages.map((row) => ({
          view: "ages" as const,
          population: `New Jersey · ${row!.label[0].toLowerCase()}${row!.label.slice(1)}`,
          label: row!.label,
          rate: row!.value,
          moe: row!.marginOfError!,
          year,
        })),
      ],
    }
  );
}
/** Staff message for an uninsured rate release the Hub cannot show, or null. */
export function hubUninsuredProblem(release: UninsuredRelease): string | null {
  const result = isHubUninsured(release) ? rates(release) : null;
  return typeof result === "string" ? result : null;
}

const percent = (value: number) => `${value.toFixed(1)}%`;
const withMargin = (row: Rate) => `${percent(row.rate)} ±${row.moe.toFixed(1)} pp`;

/** Replace the compiled uninsured record and its row in the table for browsers without JavaScript. */
export function applyHubUninsured(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const result = rates(release);
  if (typeof result === "string") throw new Error(result);
  const { year, records } = result,
    [nj, us, adults, children] = records;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "uninsured");
  const { nextCheck, nextReleaseLabel, ...built } = seed.metrics[index];
  const difference = Number((nj.rate - us.rate).toFixed(1)),
    size = `${Math.abs(difference).toFixed(1)} percentage point${Math.abs(difference) > 1 ? "s" : ""}`,
    note = censusMarginNote({ value: nj.rate, moe: nj.moe }, { value: us.rate, moe: us.moe }, "rates");
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const age = (row: Rate, label: string): HubTextComparison => ({
    label,
    value: withMargin(row),
    detail: "Uninsured rate within this age group; 90% margin of error",
    period: String(year),
    kind: "age",
    sourceUrl,
  });
  const metric: HubUninsuredMetric = {
    ...built,
    // The compiled estimates belong to the compiled survey year.
    acs2025Uninsured: undefined,
    // The compiled check is for the survey after the compiled one.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : year === built.acs2025Uninsured.year
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: nj.rate,
    display: percent(nj.rate),
    period: `${year} ACS 1-year estimate`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `Share of New Jersey's civilian noninstitutionalized population without comprehensive health insurance in ${year}; ${year} American Community Survey 1-year estimates.`,
    insight: `In ${year}, ${percent(nj.rate)} of New Jersey residents in the ACS civilian noninstitutionalized population were uninsured versus ${percent(us.rate)} nationally.${note} Among New Jersey residents, the uninsured rate was ${percent(adults.rate)} for adults ages 19–64 and ${percent(children.rate)} for children under 19.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    chartTitle: `Uninsured rate in New Jersey and the United States · ${year}`,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    comparisonsPublic: [
      {
        label: "United States uninsured rate",
        value: withMargin(us),
        detail: `${year} ACS one-year; all ages; 90% margin of error`,
        period: String(year),
        kind: "national",
        sourceUrl,
      },
      {
        label: "New Jersey vs. United States",
        value: difference === 0 ? "No difference" : `${size} ${difference < 0 ? "lower" : "higher"}`,
        detail: `Difference of the rounded ${year} uninsured rates, not relative percent change.${note}`,
        period: String(year),
        kind: "difference",
        sourceUrl,
      },
      age(adults, "NJ adults ages 19–64"),
      age(children, "NJ children under 19"),
    ],
    uninsuredRates: {
      year,
      population: built.acs2025Uninsured.population,
      marginLevel: 90,
      comparison: `The ${year} New Jersey estimate is ${difference === 0 ? "the same as" : `${size} ${difference < 0 ? "below" : "above"}`} the national rate.${note} Both are survey estimates${difference === 0 ? "" : "; the difference is not a relative percent change"}.`,
      records,
    },
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  seed.releaseCalendar = censusCalendar(seed.releaseCalendar, year, release.nextReleaseOn);
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Residents without health insurance<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = {
  ink: string;
  secondary: string;
  grid: string;
  bg: string;
  track: string;
  highlight: string;
  data: string;
};
/** The built embed already holds the chart colors, in drawing order. */
function builtPalette(shell: string): Palette {
  const wide = /<svg class="uninsured-svg"[\s\S]*?<\/svg>/.exec(shell)![0],
    all = (pattern: RegExp) => [...wide.matchAll(pattern)].map((match) => match[1]);
  const [track, highlight, , data] = all(/<rect [^>]*?fill="([^"]+)"/g);
  return {
    ink: all(/<text x="12" [^>]*?fill="([^"]+)"/g)[0],
    secondary: all(/<text [^>]*?fill="([^"]+)"/g)[0],
    grid: all(/<line [^>]*?stroke="([^"]+)"/g)[0],
    bg: all(/<path [^>]*?stroke="([^"]+)"/g)[0],
    track,
    highlight,
    data,
  };
}
/** The national view of uninsuredChartSVG in the reader, wide and phone; a test holds them equal. */
function chart({ uninsuredRates: { year, records }, source }: HubUninsuredMetric, color: Palette): string {
  const rows = records.filter((row) => row.view === "national"),
    high = Math.max(...records.map((row) => row.rate + row.moe)),
    step = high > 20 ? 10 : 5,
    max = Math.ceil(high / step) * step,
    ticks = Array.from({ length: max / step + 1 }, (_, index) => index * step),
    anchor = (tick: number) => (tick === 0 ? "start" : tick === max ? "end" : "middle");
  const text = (x: number, y: number, value: string, size: number, weight: number, at: string, fill: string) =>
    `<text x="${x}" y="${y}" font-family="PBS Sans,Arial,sans-serif" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${at}">${value}</text>`;
  const start = 240,
    span = 526;
  let wide = "";
  for (const tick of ticks) {
    const x = start + (span * tick) / max;
    wide += `<line x1="${x.toFixed(2)}" y1="40" x2="${x.toFixed(2)}" y2="250" stroke="${color.grid}" stroke-width="1"/>`;
    wide += text(x, 286, `${tick}%`, 18, 450, anchor(tick), color.secondary);
  }
  for (const [index, row] of rows.entries()) {
    const y = 71 + index * 112,
      top = y - 3,
      end = start + (span * row.rate) / max,
      low = (start + (span * (row.rate - row.moe)) / max).toFixed(2),
      highEnd = (start + (span * (row.rate + row.moe)) / max).toFixed(2),
      whisker = `M${low} ${top + 16}H${highEnd}M${low} ${top + 7}V${top + 25}M${highEnd} ${top + 7}V${top + 25}`;
    wide +=
      text(12, y + 23, row.label, 22, 650, "start", color.ink) +
      `<rect x="${start}" y="${top}" width="${span}" height="32" fill="${color.track}"/>` +
      `<rect x="${start}" y="${top}" width="${(end - start).toFixed(2)}" height="32" fill="${index === 0 ? color.highlight : color.data}"><title>${row.population}: ${percent(row.rate)}, 90% margin of error ±${row.moe.toFixed(1)} percentage point</title></rect>` +
      `<path d="${whisker}" fill="none" stroke="${color.bg}" stroke-width="6"/><path d="${whisker}" fill="none" stroke="${color.ink}" stroke-width="2.8"/>` +
      text(790, y + 19, withMargin(row), 21, 720, "start", color.ink);
  }
  wide += text(start, 313, "Zero-based scale · whiskers show 90% margins of error", 17, 500, "start", color.secondary);
  const f = (value: number) => value.toFixed(1),
    at = (value: number) => (400 * value) / max;
  const label = (x: number, y: number, value: string, size: number, weight: number, side: string, fill: string) =>
    `<text x="${f(x)}" y="${f(y)}" fill="${fill}" text-anchor="${side}" font-size="${size}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${value}</text>`;
  const bar = (y: number, width: number, fill: string) =>
    `<rect x="0.0" y="${f(y)}" width="${f(width)}" height="30.0" fill="${fill}" />`;
  const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, size: number) =>
    `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${stroke}" stroke-width="${size}" />`;
  let phone = ticks.map((tick) => label(at(tick), 183, `${tick}%`, 17, 500, anchor(tick), color.secondary)).join("");
  for (const [index, row] of rows.entries()) {
    const y = 22 + index * 78,
      low = at(row.rate - row.moe),
      highEnd = at(row.rate + row.moe);
    const whisker = (stroke: string, size: number) =>
      line(low, y + 25, highEnd, y + 25, stroke, size) +
      line(low, y + 16, low, y + 34, stroke, size) +
      line(highEnd, y + 16, highEnd, y + 34, stroke, size);
    phone +=
      bar(y + 10, 400, color.track) +
      bar(y + 10, at(row.rate), index === 0 ? color.highlight : color.data) +
      whisker(color.bg, 6) +
      whisker(color.ink, 2.5) +
      label(0, y, row.label, 18, 650, "start", color.ink) +
      label(400, y, withMargin(row), 18, 750, "end", color.ink);
  }
  phone += text(0, 208, "Whiskers show 90% margins of error", 16, 500, "start", color.secondary);
  const description = `${rows.map((row) => `${row.population} ${row.rate.toFixed(1)} percent with 90 percent margin of error plus or minus ${row.moe.toFixed(1)} percentage point`).join("; ")}. All figures from ${source}. A zero-based scale is used.`;
  const svg = (className: string, id: string, w: number, h: number, marks: string) =>
    `<svg class="${className}" xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">${year} uninsured rate: New Jersey versus United States</title><desc id="${id}-desc">${hubEscape(description)}</desc>${marks}</svg>`;
  return (
    svg("uninsured-svg", "uninsured-embed-national", 980, 318, wide) +
    svg("hub-phone-svg", "uninsured-embed-national-phone", 400, 218, phone)
  );
}

/** Put one Hub record into the built embed document for the same view. */
export function hubUninsuredEmbed(shell: string, metric: HubUninsuredMetric, view: "chart" | "number"): string {
  const { year, comparison, records } = metric.uninsuredRates;
  const out = (url: string, label: string) =>
    `<a href="${hubEscape(url)}" target="_blank" rel="noopener noreferrer">${hubEscape(label)}<span class="sr-only"> (opens in new tab)</span></a>`;
  const figure = () =>
    `<div class="uninsured-panel-content"><h4>Uninsured residents: NJ versus U.S.</h4><p class="uninsured-chart-scope">${year} ACS one-year survey · civilian noninstitutionalized population</p><div class="uninsured-chart-scroller">${chart(metric, builtPalette(shell))}</div><p class="uninsured-chart-context">${hubEscape(comparison)}</p><div class="uninsured-table-scroller"><table class="uninsured-table"><caption>${year} uninsured rates and survey uncertainty</caption><thead><tr><th scope="col">Population</th><th scope="col">Uninsured rate</th><th scope="col">90% margin of error</th></tr></thead><tbody>${records
      .filter((row) => row.view === "national")
      .map(
        (row) =>
          `<tr><th scope="row">${row.population}</th><td>${percent(row.rate)}</td><td>±${row.moe.toFixed(1)} percentage point${row.moe === 1 ? "" : "s"}</td></tr>`,
      )
      .join("")}</tbody></table></div></div>`;
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="measure">${metric.display}</p><p>${metric.period} · NJ vs. U.S.</p>${view === "chart" ? figure() : `<p>${hubEscape(metric.description)}</p>`}<p>Census revised the ACS health-insurance questions and processing for 2025. This figure shows one survey year and no trend.</p><footer><p>Source: ${out(metric.sourceUrl, metric.source)}</p><p>${hubEscape(metric.methodNote)}</p><p>Source checked ${hubDateLabel(metric.checked)}. Latest published figure.</p><p>Published on NJ PBS${hubCredit(metric)}.</p></footer><footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · ${out("https://njpbs.org/data-hub/", "NJ PBS Data Hub")}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

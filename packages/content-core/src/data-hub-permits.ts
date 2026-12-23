import type { DatasetPublicProjection } from "./data-figure.ts";
import type { DatasetRelease } from "./datasets.ts";
import {
  connectedHubGuidance,
  HUB_SOURCE_DATA,
  hubCredit,
  hubDateLabel,
  hubDownloads,
  hubEscape,
  hubPublished,
  hubReuseProblem,
  hubSwap,
  type HubPublished,
} from "./data-hub-electricity.ts";
import { areMonthsInARow, isFullMonth, monthName, shiftMonth } from "./data-hub-months.ts";
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

/** The housing permits figure reads two years of monthly units from an approved release. */
type PermitsRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "adjustment" | "points" | "comparators" | "source"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** Census Bureau monthly units, not seasonally adjusted, as FRED names the series. */
export const HUB_PERMITS_SERIES = "NJBPPRIV";
export const HUB_PERMITS_SOURCE = "https://fred.stlouisfed.org/";
/** New Jersey permits 2,000 to 4,000 units in a month. The chart has room for five times as many. */
const LARGEST_MONTH = 20_000;

/** One month beside the same month a year before. */
interface Pair {
  /** YYYY-MM */
  date: string;
  month: string;
  value: number;
  previousYear: number;
  sourceUrl: string;
}
export interface HubPermitsMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  insight: string;
  source: string;
  sourceUrl: string;
  historyChartNote: string;
  monthlyReference: Pair[];
  ytd: { total: number; priorYearTotal: number; pctChange: number; [field: string]: unknown };
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubPermits(release: PermitsRelease): boolean {
  return (
    release.source.seriesId === HUB_PERMITS_SERIES &&
    release.unit === "number" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
const sum = (rows: Pair[], field: "value" | "previousYear") => rows.reduce((total, row) => total + row[field], 0);
function pairs(release: PermitsRelease): Pair[] | string {
  const last = release.period.end.slice(0, 7),
    year = Number(last.slice(0, 4)),
    january = `${year}-01`,
    count = Number(last.slice(5));
  // A field path before the colon marks that field in Boardwalk.
  if (release.period.start !== `${january}-01`)
    return "period.start: The Data Hub housing permits figure needs a period that starts on January 1 of the year it ends in.";
  if (!isFullMonth({ ...release.period, start: `${last}-01` }, last))
    return "period.end: The Data Hub housing permits figure needs a period that ends on the last day of the newest month.";
  if (release.adjustment !== "not_seasonally_adjusted")
    return "adjustment: The Data Hub housing permits figure needs units that are not seasonally adjusted.";
  if (!release.source.url.startsWith(HUB_PERMITS_SOURCE))
    return `source.url: The Data Hub housing permits figure needs a page that starts with ${HUB_PERMITS_SOURCE}.`;
  const points = release.points.filter((point) => point.period.slice(0, 7) >= shiftMonth(january, -12));
  if (
    !areMonthsInARow(release.points) ||
    points.length !== 12 + count ||
    points[0].period.slice(0, 7) !== shiftMonth(january, -12) ||
    points.some(({ value }) => value === null || !Number.isSafeInteger(value) || value <= 0 || value > LARGEST_MONTH)
  )
    return `points: The Data Hub housing permits figure needs the number of units for each month in a row, from January ${year - 1} or earlier to the last month of the period. Date each number the first of its month. Every month needs a whole number from 1 to ${LARGEST_MONTH.toLocaleString("en-US")}, because the figure adds the months.`;
  const rows = points.slice(12).map(({ period, value }, index): Pair => ({
    date: period.slice(0, 7),
    month: monthName(period.slice(0, 7), "short", false),
    value: value!,
    previousYear: points[index].value!,
    sourceUrl: release.source.url,
  }));
  if (sum(rows, "value") !== release.value)
    return "value: The number of units must equal the total of the months in the period.";
  if (release.comparators.length)
    return "comparators: The Data Hub housing permits figure compares each month with the same month a year before, from the observations. It shows no other comparison. Remove the comparisons.";
  return hubReuseProblem(release.reuse) ?? rows;
}
/** Staff message for a housing permits release the Hub cannot show, or null. */
export function hubPermitsProblem(release: PermitsRelease): string | null {
  const result = isHubPermits(release) ? pairs(release) : null;
  return typeof result === "string" ? result : null;
}

const units = (value: number) => value.toLocaleString("en-US");
const signedPercent = (value: number) => {
  const rounded = Number(value.toFixed(1));
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded).toFixed(1)}%`;
};
/** For example "1,178 fewer", or the text for no change. */
const changeText = (change: number, same: string) =>
  change === 0 ? same : `${units(Math.abs(change))} ${change < 0 ? "fewer" : "more"}`;
const COUNTS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** The words the figure uses for its months. */
function span(rows: Pair[]) {
  const last = rows.at(-1)!,
    year = Number(last.date.slice(0, 4)),
    now = monthName(last.date, "long", false),
    short = last.month === "May" ? "May" : `${last.month}.`,
    several = rows.length > 1,
    word = COUNTS[rows.length - 1];
  return {
    last,
    year,
    prior: year - 1,
    now,
    several,
    range: `${several ? "January–" : ""}${now}`,
    short: `${several ? "Jan.–" : ""}${short}`,
    same: several ? `${word} months` : "month",
    all: several ? `all ${word} months` : "the month",
  };
}

/** Replace the compiled housing permits record and its row in the table for browsers without JavaScript. */
export function applyHubPermits(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const rows = pairs(release);
  if (typeof rows === "string") throw new Error(rows);
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "housingpermits");
  const { nextCheck, nextReleaseLabel, ...base } = seed.metrics[index];
  const { last, year, prior, now, several, range, same } = span(rows);
  const total = release.value,
    priorYearTotal = sum(rows, "previousYear"),
    difference = total - priorYearTotal,
    pctChange = Number(((100 * difference) / priorYearTotal).toFixed(4)),
    change = signedPercent(pctChange);
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const january = rows[0].date;
  const metric: HubPermitsMetric = {
    ...base,
    // The compiled date holds until the source publishes again.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(nextCheck) > release.releasedOn
        ? { nextCheck, nextReleaseLabel }
        : {}),
    title: `New housing units permitted in ${year}`,
    value: total,
    display: units(total),
    period: `${range} ${year} (${rows.length === 12 ? "full year" : "year to date"}; monthly series)`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `New private housing units authorized by building permits in New Jersey, ${several ? `January through ${now}` : "in January"} ${year}, according to the unadjusted monthly Census series.`,
    insight: `${several ? `Between January and ${now} ${year}` : `In January ${year}`}, building permits authorized ${changeText(difference, "the same number of")} new housing units${difference === 0 ? " as" : ` (${change}) than`} ${several ? `the same ${same} of ${prior}, based on matching monthly observations` : `in January ${prior}`}.`,
    keywords: (base.keywords as string[]).map((word) =>
      word === "2026" ? String(year) : word === "2025" ? String(prior) : word,
    ),
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    history: rows.map(({ date, value }) => ({ date, value, sourceUrl })),
    chartTitle: `Monthly new housing units authorized, ${prior} vs. ${year}`,
    methodNote: release.methodNote,
    historyChartNote: `${release.chartText} ${release.methodNote}`,
    monthlyReference: rows,
    ytd: {
      start: january,
      end: last.date,
      total,
      priorYearTotal,
      [`differenceFrom${prior}`]: difference,
      pctChange,
      monthlySource: sourceUrl,
    },
    comparisonsPublic: [
      {
        label: `Same ${several ? "months" : "month"} in ${prior}`,
        value: `${units(priorYearTotal)} units`,
        detail: `${range}, from the same monthly series`,
        period: `${range} ${prior}`,
        kind: "historical",
        sourceUrl,
      },
      {
        label: "Year-over-year difference",
        value: `${difference < 0 ? "−" : difference > 0 ? "+" : ""}${units(Math.abs(difference))} units (${change})`,
        detail: "Units authorized, not completed housing",
        period: `${range} ${prior} to ${year}`,
        kind: "difference",
        sourceUrl,
      },
    ],
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  // The release's own next date replaces the confirmed one. Its report covers the month after this one.
  // The check for the annual totals has its own date.
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string; date: string; type: string }) => {
    if (row.dataset !== "housingpermits") return [row];
    if (row.type !== "confirmed" || !release.nextReleaseOn) return row.date > release.releasedOn ? [row] : [];
    const next = `${monthName(shiftMonth(last.date, 1))} building permits`;
    return [{ ...row, date: release.nextReleaseOn, timeET: null, label: `Census ${next}`, publicLabel: next }];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${metric.title}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">New housing units permitted in \d{4}<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { secondary: string; grid: string; data: string; highlight: string };
/** The built embed already holds the resolved design tokens. The two years have the first two bar colors. */
function builtPalette(shell: string): Palette {
  const [data, highlight] = [...shell.matchAll(/<rect [^>]*fill="([^"]+)"/g)].map((match) => match[1]);
  return {
    secondary: /<text [^>]*fill="([^"]+)"/.exec(shell)![1],
    grid: /<line [^>]*stroke="([^"]+)"/.exec(shell)![1],
    data,
    highlight,
  };
}
const f = (value: number) => value.toFixed(1);
/** Same drawing as the reader's housing permits chart; a test holds the two equal. */
function chart(rows: Pair[], compact: boolean, color: Palette): string {
  const W = compact ? 480 : 1000,
    H = compact ? 322 : 354,
    left = compact ? 67 : 90,
    right = compact ? 451 : 951,
    top = 35,
    bottom = compact ? 267 : 274;
  const { year, prior, range } = span(rows);
  const highest = Math.max(...rows.flatMap((row) => [row.value, row.previousYear])),
    tick = [1000, 2000, 5000].find((size) => highest <= size * 4)!,
    maximum = Math.max(4, Math.ceil(highest / tick)) * tick,
    y = (value: number) => bottom - (value / maximum) * (bottom - top);
  const step = (right - left) / rows.length,
    width = Math.min(compact ? 12 : 26, step * 0.29),
    space = compact ? 3 : 5;
  const text = (x: number, py: number, value: string, size: number, weight: number, anchor: string) =>
    `<text x="${f(x)}" y="${f(py)}" fill="${color.secondary}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${value}</text>`;
  const bar = (x: number, py: number, wide: number, high: number, fill: string) =>
    `<rect x="${f(x)}" y="${f(py)}" width="${f(wide)}" height="${f(high)}" fill="${fill}" />`;
  let marks = "";
  for (let value = 0; value <= maximum; value += tick)
    marks +=
      `<line x1="${f(left)}" y1="${f(y(value))}" x2="${f(right)}" y2="${f(y(value))}" stroke="${color.grid}" stroke-width="1" />` +
      text(left - 11, y(value) + 5, value === 0 ? "0" : `${value / 1000}k`, 17, 400, "end");
  marks += bar(left + 9, 8, 16, 12, color.data) + text(left + 31, 19, String(prior), compact ? 16 : 18, 650, "start");
  marks +=
    bar(left + (compact ? 115 : 139), 8, 16, 12, color.highlight) +
    text(left + (compact ? 137 : 161), 19, String(year), compact ? 16 : 18, 650, "start");
  for (const [index, row] of rows.entries()) {
    const x = left + step * (index + 0.5);
    for (const [name, value, start, fill] of [
      [prior, row.previousYear, x - width - space / 2, color.data],
      [year, row.value, x + space / 2, color.highlight],
    ] as const)
      marks += `<g><title>${row.month} ${name}: ${units(value)} housing units authorized</title>${bar(start, y(value), width, bottom - y(value), fill)}</g>`;
    // A narrow chart has no room for more than nine names, so it names every second month.
    if (!compact || rows.length < 10 || (rows.length - index) % 2 === 1)
      marks += text(x, bottom + 34, row.month, compact ? 18 : 17, 400, "middle");
  }
  const id = `viz-housingpermits-page-${compact ? "mobile" : "desktop"}`,
    heading = `Monthly housing units authorized, ${prior} vs. ${year}`;
  return `<svg class="history-svg--${compact ? "mobile" : "desktop"} v7-viz" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">${heading}</title><desc id="${id}-desc">${heading}. ${scope(range)}. ${reading(prior, year)}.</desc>${marks}</svg>`;
}
const scope = (range: string) => `${range} · unadjusted monthly units · same Census series`;
const reading = (prior: number, year: number) =>
  `Each pair compares the same month in ${prior} and ${year}, showing proposed housing units authorized, not completed homes. Monthly values can be revised.`;

/** Put one Hub record into the built embed document for the same view. */
export function hubPermitsEmbed(shell: string, metric: HubPermitsMetric, view: "chart" | "number"): string {
  const opens = '<span class="sr-only"> (opens in new tab)</span></a>',
    link = hubEscape(metric.sourceUrl),
    source = hubEscape(metric.source),
    { monthlyReference: rows, ytd } = metric;
  const { last, year, prior, now, range, short, same, all } = span(rows);
  // January has no earlier month in the chart, so it stands beside the January before.
  const before = rows.at(-2),
    monthChange = last.value - (before ? before.value : last.previousYear),
    earlier = before ? monthName(before.date) : `${now} ${prior}`;
  const chartBody = () => {
    const color = builtPalette(shell);
    return `<p class="context">${hubEscape(metric.insight)}</p><section class="history-block v7-history v9-housing-context" aria-label="${year} housing permits and comparison periods">
      <dl class="v9-numeric-deltas"><div><dt>${short} ${prior} · ${units(ytd.priorYearTotal)} units</dt><dd class="v9-number">${signedPercent(ytd.pctChange)}</dd><dd class="v9-explainer">${changeText(ytd.total - ytd.priorYearTotal, "The same number of")} units authorized in ${year}, comparing the same ${same}.</dd></div>
      <div><dt>Latest month · ${now} ${year}</dt><dd class="v9-number">${units(last.value)}</dd><dd class="v9-explainer">Housing units authorized in ${now}, ${monthChange === 0 ? `the same number as ${earlier}` : `${changeText(monthChange, "")} than ${earlier}`}.</dd></div></dl>
      <div class="history-block__head"><p class="history-block__title">Monthly housing units authorized, ${prior} vs. ${year}</p><p class="history-block__unit">${scope(range)}</p></div>
      <div class="history-plot">${chart(rows, false, color)}${chart(rows, true, color)}</div>
      <p class="v7-reading">${reading(prior, year)}</p>
      <details class="v9-precip-archive"><summary>View ${all} and compare with ${prior}</summary><div class="history-table-scroller"><table class="v9-history-table"><caption class="sr-only">Monthly New Jersey housing units authorized in ${year} and ${prior}</caption><thead><tr><th scope="col">Month</th><th scope="col">${year}</th><th scope="col">${prior}</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${row.month}</th><td>${units(row.value)}</td><td>${units(row.previousYear)}</td></tr>`).join("")}</tbody><tfoot><tr><th scope="row">${short} total</th><td>${units(ytd.total)}</td><td>${units(ytd.priorYearTotal)}</td></tr></tfoot></table></div></details>

      <details class="v7-source-notes"><summary>Method and reporting limits</summary><p>${hubEscape(metric.historyChartNote)}</p><p><a href="${link}" target="_blank" rel="noopener noreferrer">${source}${opens}</p></details>
    </section>`;
  };
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="value">${metric.display}</p><p class="period">${metric.period}</p>${view === "number" ? "" : chartBody()}
      <footer class="meta"><p><strong>Source:</strong> <a href="${link}" target="_blank" rel="noopener noreferrer">${source}${opens}</p><p><strong>Checked:</strong> ${hubDateLabel(metric.checked)}. Latest published figure.</p><p class="note">Published on NJ PBS${hubCredit(metric)}</p></footer>
    <footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · <a href="https://njpbs.org/data-hub/" target="_blank" rel="noopener noreferrer">NJ PBS Data Hub${opens}</p></footer></main>`;
  // The built document holds the compiled year in its title.
  return hubSwap(
    hubSwap(shell, /<title>New housing units permitted in \d{4}/, () => `<title>${hubEscape(metric.title)}`),
    /<main>[\s\S]*<\/main>/,
    () => main,
  );
}

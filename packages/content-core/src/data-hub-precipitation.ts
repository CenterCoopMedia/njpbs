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
import { areMonthsInARow, isFullMonth, monthName, shiftMonth, yearToDate } from "./data-hub-months.ts";
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

/** The precipitation figure reads two years of monthly totals and the 12 monthly normals. */
type PrecipitationRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "adjustment" | "points" | "comparators" | "source" | "breakdown"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The source gives its table no series identifier, so the Data Hub names it after the table's own codes. */
export const HUB_PRECIPITATION_SERIES = "RUTGERS-NCLIMDIV-PCPN-NJ00";
export const HUB_PRECIPITATION_SOURCE = "https://climate.rutgers.edu/";
export const HUB_NORMALS_TITLE = "1991–2020 normal";
/** The chart has room for a month this far above its normal. No New Jersey month comes near it. */
const LARGEST_MONTH = 30;

interface Month {
  /** YYYY-MM */
  date: string;
  month: string;
  value: number;
  previousYear: number;
  normal: number;
  departure: number;
  sourceUrl: string;
}
interface Totals {
  total: number;
  priorYearTotal: number;
  normalTotal: number;
  differenceFromNormal: number;
  [field: string]: unknown;
}
export interface HubPrecipitationMetric {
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
  monthlyReference: Month[];
  ytd: Totals;
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubPrecipitation(release: PrecipitationRelease): boolean {
  return (
    release.source.seriesId === HUB_PRECIPITATION_SERIES &&
    release.unit === "inches" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
const cents = (value: number) => Math.round(value * 100) / 100;
const isInches = (value: number | null): value is number =>
  value !== null && value >= 0 && value <= LARGEST_MONTH && Math.abs(cents(value) - value) < 1e-9;
const sum = (rows: Month[], field: "value" | "previousYear" | "normal") =>
  cents(rows.reduce((total, row) => total + row[field], 0));
/** January to December, as the categories name them. */
const MONTHS = Array.from({ length: 12 }, (_, index) => monthName(shiftMonth("2000-01", index), "long", false));
function months(release: PrecipitationRelease): Month[] | string {
  const last = release.period.end.slice(0, 7),
    year = Number(last.slice(0, 4)),
    january = `${year}-01`,
    count = Number(last.slice(5));
  // A field path before the colon marks that field in Boardwalk.
  if (release.period.start !== `${january}-01`)
    return "period.start: The Data Hub precipitation figure needs a period that starts on January 1 of the year it ends in.";
  if (!isFullMonth({ ...release.period, start: `${last}-01` }, last))
    return "period.end: The Data Hub precipitation figure needs a period that ends on the last day of the newest month.";
  if (release.adjustment !== "not_applicable")
    return "adjustment: The Data Hub precipitation figure needs totals without a seasonal adjustment. Choose Not applicable.";
  if (!release.source.url.startsWith(HUB_PRECIPITATION_SOURCE))
    return `source.url: The Data Hub precipitation figure needs a page that starts with ${HUB_PRECIPITATION_SOURCE}.`;
  const points = release.points.filter((point) => point.period.slice(0, 7) >= shiftMonth(january, -12));
  if (
    !areMonthsInARow(release.points) ||
    points.length !== 12 + count ||
    points[0].period.slice(0, 7) !== shiftMonth(january, -12) ||
    !points.every((point) => isInches(point.value))
  )
    return `points: The Data Hub precipitation figure needs the inches for each month in a row, from January ${year - 1} or earlier to the last month of the period. Date each total the first of its month. Every month needs a number from 0 to ${LARGEST_MONTH} with two decimal places at most, because the figure adds the months.`;
  const normals = release.breakdown?.rows ?? [];
  if (
    release.breakdown?.title !== HUB_NORMALS_TITLE ||
    normals.length !== 12 ||
    !normals.every((row, index) => row.label === MONTHS[index] && row.value > 0 && isInches(row.value))
  )
    return `breakdown: The Data Hub precipitation figure needs the monthly normals as categories. Use the title “${HUB_NORMALS_TITLE}” and 12 categories from January to December, each in inches with two decimal places at most.`;
  const rows = points.slice(12).map(({ period, value }, index): Month => {
    const date = period.slice(0, 7),
      normal = normals[index].value;
    return {
      date,
      month: monthName(date, "short", false),
      value: value!,
      previousYear: points[index].value!,
      normal,
      departure: cents(value! - normal),
      sourceUrl: release.source.url,
    };
  });
  if (sum(rows, "value") !== release.value)
    return "value: The precipitation must equal the total of the months in the period.";
  if (sum(rows, "previousYear") === 0)
    return "points: The same months a year before have no precipitation. Check the numbers.";
  if (release.comparators.length)
    return "comparators: The Data Hub precipitation figure compares each month with the year before, from the observations, and with the normal, from the categories. It shows no other comparison. Remove the comparisons.";
  return hubReuseProblem(release.reuse) ?? rows;
}
/** Staff message for a precipitation release the Hub cannot show, or null. */
export function hubPrecipitationProblem(release: PrecipitationRelease): string | null {
  const result = isHubPrecipitation(release) ? months(release) : null;
  return typeof result === "string" ? result : null;
}

const inches = (value: number) => `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })} in.`;
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}`;
/** For example "9.4% wetter than". A change that rounds to zero has its own words. */
function percentWords(change: number, base: number, less: string, more: string, same: string): string {
  const percent = ((Math.abs(change) / base) * 100).toFixed(1);
  return percent === "0.0" ? same : `${percent}% ${change < 0 ? less : more}`;
}
const beside = (change: number, base: number) =>
  percentWords(change, base, "drier than", "wetter than", "about as wet as");
const besideNormal = (totals: Totals) =>
  percentWords(totals.differenceFromNormal, totals.normalTotal, "below", "above", "about equal to");
const span = (rows: Month[]) => ({ last: rows.at(-1)!, ...yearToDate(rows.at(-1)!.date) });

/** Replace the compiled precipitation record and its row in the table for browsers without JavaScript. */
export function applyHubPrecipitation(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const rows = months(release);
  if (typeof rows === "string") throw new Error(rows);
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "precipitation");
  const { nextCheck, nextReleaseLabel, ...base } = seed.metrics[index];
  const { last, year, prior, now, several, range, short, same } = span(rows);
  const total = release.value,
    priorYearTotal = sum(rows, "previousYear"),
    normalTotal = sum(rows, "normal"),
    difference = cents(total - priorYearTotal);
  const totals: Totals = {
    start: rows[0].date,
    end: last.date,
    total,
    priorYearTotal,
    normalTotal,
    [`differenceFrom${prior}`]: difference,
    differenceFromNormal: cents(total - normalTotal),
    monthlySource: release.source.url,
  };
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const metric: HubPrecipitationMetric = {
    ...base,
    // The compiled date holds until the source publishes again.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(nextCheck) > release.releasedOn
        ? { nextCheck, nextReleaseLabel }
        : {}),
    title: `Precipitation in ${year}`,
    value: total,
    display: inches(total),
    period: `${range} ${year} (${rows.length === 12 ? "full year" : "year to date"})`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `New Jersey statewide precipitation ${several ? `from January through ${now}` : "in January"} ${year}, including rain and water-equivalent snowfall, from one statewide monthly series.`,
    insight: several
      ? `Through ${now}, ${year} was ${beside(difference, priorYearTotal)} the same ${same} of ${prior} and ${besideNormal(totals)} the 1991–2020 normal for those months.`
      : `January ${year} was ${beside(difference, priorYearTotal)} January ${prior} and ${besideNormal(totals)} the 1991–2020 normal for the month.`,
    keywords: (base.keywords as string[]).map((word) => (word === "2026" ? String(year) : word)),
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    history: rows.map(({ date, value }) => ({ date, value, sourceUrl })),
    historyBaseline: normalTotal,
    historyBaselineLabel: `${range} 1991–2020 normal`,
    chartTitle: `New Jersey monthly precipitation departure from normal, ${range} ${year}`,
    methodNote: release.methodNote,
    historyChartNote: `${release.chartText} ${release.methodNote}`,
    monthlyReference: rows,
    ytd: totals,
    comparisonsPublic: [
      {
        label: `${short} 1991–2020 normal`,
        value: inches(normalTotal),
        detail: `Same calendar ${several ? "months" : "month"}, from the same table`,
        period: range,
        kind: "normal",
        sourceUrl,
      },
      {
        label: `${range} ${prior}`,
        value: inches(priorYearTotal),
        detail: `${year} is ${beside(difference, priorYearTotal)} the same ${several ? "months" : "month"} of ${prior}`,
        period: `${range} ${prior}`,
        kind: "historical",
        sourceUrl,
      },
      {
        label: `${now} ${year} precipitation`,
        value: inches(last.value),
        detail: `${now} ${prior}: ${inches(last.previousYear)}; ${now} 1991–2020 normal: ${inches(last.normal)}`,
        period: `${now} ${year}`,
        kind: "historical",
        sourceUrl,
      },
    ],
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  // The release's own next date comes first. Its report covers the month after this one.
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string; date: string }) => {
    if (row.dataset !== "precipitation") return [row];
    if (!release.nextReleaseOn) return row.date > release.releasedOn ? [row] : [];
    const next = `${monthName(shiftMonth(last.date, 1))} statewide precipitation`;
    return [{ ...row, date: release.nextReleaseOn, label: next, type: "confirmed", publicLabel: next }];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${metric.title}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Precipitation in \d{4}<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { secondary: string; grid: string; data: string; highlight: string };
/** The built embed already holds the resolved design tokens. Its zero line has the color of a wet month. */
function builtPalette(shell: string): Palette {
  return {
    secondary: /<text [^>]*fill="([^"]+)"/.exec(shell)![1],
    grid: /<line [^>]*stroke="([^"]+)" stroke-width="1"/.exec(shell)![1],
    data: /<rect [^>]*fill="([^"]+)"/.exec(shell)![1],
    highlight: /<line [^>]*stroke="([^"]+)" stroke-width="2"/.exec(shell)![1],
  };
}
const f = (value: number) => value.toFixed(1);
/** Say which months were wet and dry. The reader has the same text. */
function reading(rows: Month[], totals: Totals): string {
  const { range } = span(rows),
    gap = totals.differenceFromNormal;
  const names = (test: (departure: number) => boolean) =>
    rows
      .filter((row) => test(row.departure))
      .map((row) => monthName(row.date, "long", false))
      .join(", ");
  const groups = [
    ["Wetter than normal", names((departure) => departure > 0)],
    ["Drier than normal", names((departure) => departure < 0)],
    ["Equal to normal", names((departure) => departure === 0)],
  ].flatMap(([label, list]) => (list ? [`${label}: ${list}.`] : []));
  return `${groups.join(" ")} The ${range} total was ${gap === 0 ? "equal to" : `${Math.abs(gap).toFixed(2)} inches ${gap < 0 ? "below" : "above"}`} normal. Monthly values can be revised.`;
}
/** Same drawing as the reader's precipitation chart; a test holds the two equal. */
function chart(rows: Month[], totals: Totals, compact: boolean, color: Palette): string {
  const W = compact ? 480 : 1000,
    H = compact ? 330 : 352,
    left = compact ? 67 : 90,
    right = compact ? 451 : 951,
    bottom = compact ? 267 : 274,
    zero = 160;
  const { year } = span(rows),
    highest = Math.max(...rows.map((row) => Math.abs(row.departure))),
    scale = [1, 2, 5, 10].find((size) => highest <= 3.2 * size)!,
    pixels = 100 / (3.2 * scale),
    step = (right - left) / rows.length,
    width = Math.min(compact ? 28 : 58, step * 0.66);
  const text = (x: number, y: number, value: string, size: number, weight: number, anchor: string) =>
    `<text x="${f(x)}" y="${f(y)}" fill="${color.secondary}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${value}</text>`;
  let marks = "";
  for (const tick of [-3, -2, -1, 0, 1, 2, 3]) {
    const y = zero - tick * scale * pixels;
    marks += `<line x1="${f(left)}" y1="${f(y)}" x2="${f(right)}" y2="${f(y)}" stroke="${tick === 0 ? color.highlight : color.grid}" stroke-width="${tick === 0 ? 2 : 1}" />`;
    if (tick % 2 === 0)
      marks += text(left - 11, y + 5, `${tick > 0 ? "+" : ""}${tick * scale} in.`, compact ? 15 : 17, 450, "end");
  }
  for (const [index, row] of rows.entries()) {
    const x = left + step * (index + 0.5),
      end = zero - row.departure * pixels;
    marks += `<g><title>${row.month} ${year}: ${row.value.toFixed(2)} inches; normal ${row.normal.toFixed(2)}; departure ${signed(row.departure)} inches.</title><rect x="${f(x - width / 2)}" y="${f(Math.min(zero, end))}" width="${f(width)}" height="${f(Math.abs(end - zero))}" fill="${row.departure > 0 ? color.highlight : color.data}" /></g>`;
    // A narrow chart has no room for more than ten names, so it names every second month.
    if (!compact || rows.length < 11 || (rows.length - index) % 2 === 1)
      marks += text(x, bottom + 32, row.month, compact ? 18 : 17, 400, "middle");
  }
  const id = `viz-precipitation-page-${compact ? "mobile" : "desktop"}`,
    heading = `${year} monthly departures from normal`;
  return `<svg class="history-svg--${compact ? "mobile" : "desktop"} v7-viz" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">${heading}</title><desc id="${id}-desc">${heading}. ${reading(rows, totals)}. ${rows.length} sourced points from ${rows[0].date} to ${rows.at(-1)!.date}.</desc>${marks}</svg>`;
}

/** Put one Hub record into the built embed document for the same view. */
export function hubPrecipitationEmbed(shell: string, metric: HubPrecipitationMetric, view: "chart" | "number"): string {
  const opens = '<span class="sr-only"> (opens in new tab)</span></a>',
    link = hubEscape(metric.sourceUrl),
    source = hubEscape(metric.source),
    { monthlyReference: rows, ytd } = metric;
  const { last, year, prior, now, several, range, short } = span(rows),
    difference = ytd[`differenceFrom${prior}`] as number;
  const chartBody = () => {
    const color = builtPalette(shell);
    return `<p class="context">${hubEscape(metric.insight)}</p><section class="history-block v7-history v9-precip-context" aria-label="${year} precipitation and comparison periods">
      <dl class="v9-numeric-deltas" aria-label="${range.replace("–", " through ")} comparison">
      <div><dt>Same ${several ? "months" : "month"} in ${prior} · ${inches(ytd.priorYearTotal)}</dt><dd class="v9-number">${signed(difference)} in.</dd><dd class="v9-explainer">${year} is ${beside(difference, ytd.priorYearTotal)} ${range} ${prior}.</dd></div>
      <div><dt>1991–2020 normal for ${short} · ${inches(ytd.normalTotal)}</dt><dd class="v9-number">${signed(ytd.differenceFromNormal)} in.</dd><dd class="v9-explainer">${year} is ${besideNormal(ytd)} the long-term ${range} normal.</dd></div>
    </dl>
      <div class="history-block__head"><p class="history-block__title">Which months were wetter or drier than normal?</p><p class="history-block__unit">${range} ${year} · monthly departure from 1991–2020 normal · inches</p></div>
      <div class="history-plot">${chart(rows, ytd, false, color)}${chart(rows, ytd, true, color)}</div>
      <p class="v7-reading">${reading(rows, ytd)}</p>
      <p class="v9-period-note">${now} ${year} received <strong>${last.value.toFixed(2)} inches</strong>, versus <strong>${last.previousYear.toFixed(2)} inches in ${now} ${prior}</strong> and a <strong>${last.normal.toFixed(2)}-inch ${now} normal</strong>. Values are preliminary; earlier months may be revised.</p>
      <details class="v9-precip-archive"><summary>View all monthly totals and the matching ${prior} figures</summary><div class="history-table-scroller"><table class="v9-history-table"><caption class="sr-only">Statewide monthly precipitation in inches: ${year}, ${prior}, and 1991–2020 normal</caption>
      <thead><tr><th scope="col">Month</th><th scope="col">${year}</th><th scope="col">${prior}</th><th scope="col">30-year normal</th><th scope="col">${year} minus normal</th></tr></thead>
      <tbody>${rows.map((row) => `<tr><th scope="row">${row.month}</th><td>${row.value.toFixed(2)}</td><td>${row.previousYear.toFixed(2)}</td><td>${row.normal.toFixed(2)}</td><td>${row.departure > 0 ? "+" : ""}${row.departure.toFixed(2)}</td></tr>`).join("")}</tbody>
      <tfoot><tr><th scope="row">${short}</th><td>${ytd.total.toFixed(2)}</td><td>${ytd.priorYearTotal.toFixed(2)}</td><td>${ytd.normalTotal.toFixed(2)}</td><td>${ytd.differenceFromNormal.toFixed(2)}</td></tr></tfoot></table></div></details>
      <details class="v7-source-notes"><summary>Method and revisions</summary><p>${hubEscape(metric.historyChartNote)}</p><p><a href="${link}" target="_blank" rel="noopener noreferrer">${source}${opens}</p></details>
    </section>`;
  };
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="value">${metric.display}</p><p class="period">${metric.period}</p>${view === "number" ? "" : chartBody()}
      <footer class="meta"><p><strong>Source:</strong> <a href="${link}" target="_blank" rel="noopener noreferrer">${source}${opens}</p><p><strong>Checked:</strong> ${hubDateLabel(metric.checked)}. Latest published figure.</p><p class="note">Published on NJ PBS${hubCredit(metric)}</p></footer>
    <footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · <a href="https://njpbs.org/data-hub/" target="_blank" rel="noopener noreferrer">NJ PBS Data Hub${opens}</p></footer></main>`;
  // The built document holds the compiled year in its title.
  return hubSwap(
    hubSwap(shell, /<title>Precipitation in \d{4}/, () => `<title>${hubEscape(metric.title)}`),
    /<main>[\s\S]*<\/main>/,
    () => main,
  );
}

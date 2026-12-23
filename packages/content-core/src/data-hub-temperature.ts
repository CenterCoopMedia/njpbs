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
import {
  departurePalette,
  HUB_NORMALS_TITLE,
  monthlyNormals,
  normalGroups,
  type DeparturePalette,
} from "./data-hub-normals.ts";
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

/** The temperature figure reads the monthly means of this year, the same month a year before and the 12 monthly normals. */
type TemperatureRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "adjustment" | "points" | "comparators" | "source" | "breakdowns"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The source gives its table no series identifier, so the Data Hub names it after the table's own codes. */
export const HUB_TEMPERATURE_SERIES = "RUTGERS-NCLIMDIV-AVGT-NJ00";
export const HUB_TEMPERATURE_SOURCE = "https://climate.rutgers.edu/";

interface Month {
  /** YYYY-MM */
  date: string;
  value: number;
  normal: number;
  departure: number;
  sourceUrl: string;
}
export interface HubTemperatureMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  insight: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  monthlyReference: Month[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubTemperature(release: TemperatureRelease): boolean {
  return (
    release.source.seriesId === HUB_TEMPERATURE_SERIES &&
    release.unit === "fahrenheit" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
const tenths = (value: number) => Math.round(value * 10) / 10;
const isMean = (value: number | null): value is number =>
  value !== null && value > 0 && value <= 100 && Math.abs(tenths(value) - value) < 1e-9;
/** The months of the newest year, and the mean of the same month a year before. */
function months(release: TemperatureRelease): { rows: Month[]; yearBefore: number } | string {
  const last = release.period.end.slice(0, 7),
    count = Number(last.slice(5));
  // A field path before the colon marks that field in Boardwalk.
  if (!isFullMonth(release.period, last))
    return "period: The Data Hub temperature figure needs a period of one full calendar month, the newest month.";
  if (release.adjustment !== "not_applicable")
    return "adjustment: The Data Hub temperature figure needs means without a seasonal adjustment. Choose Not applicable.";
  if (!release.source.url.startsWith(HUB_TEMPERATURE_SOURCE))
    return `source.url: The Data Hub temperature figure needs a page that starts with ${HUB_TEMPERATURE_SOURCE}.`;
  const points = release.points.slice(-13);
  if (
    !areMonthsInARow(release.points) ||
    points.length !== 13 ||
    points[12].period.slice(0, 7) !== last ||
    !points.every((point) => isMean(point.value))
  )
    return "points: The Data Hub temperature figure needs the mean of each month in a row, for 13 months or more, to the month of the period. Date each mean the first of its month. Each of the last 13 months needs a number above 0 and up to 100 with one decimal place at most.";
  const normals = monthlyNormals(release, isMean);
  if (!normals)
    return `breakdowns: The Data Hub temperature figure needs the monthly normals as one list of categories. Use the title “${HUB_NORMALS_TITLE}” and 12 categories from January to December, each in degrees Fahrenheit with one decimal place at most.`;
  if (points[12].value !== release.value)
    return "value: The temperature must equal the mean of the last month in the observations.";
  if (release.comparators.length)
    return "comparators: The Data Hub temperature figure compares the newest month with the year before, from the observations, and with the normal, from the categories. It shows no other comparison. Remove the comparisons.";
  const rows = points.slice(-count).map(({ period, value }, index) => ({
    date: period.slice(0, 7),
    value: value!,
    normal: normals[index],
    departure: tenths(value! - normals[index]),
    sourceUrl: release.source.url,
  }));
  return hubReuseProblem(release.reuse) ?? { rows, yearBefore: points[0].value! };
}
/** Staff message for a temperature release the Hub cannot show, or null. */
export function hubTemperatureProblem(release: TemperatureRelease): string | null {
  const result = isHubTemperature(release) ? months(release) : null;
  return typeof result === "string" ? result : null;
}

const degrees = (value: number) => `${value.toFixed(1)}°F`;
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${degrees(Math.abs(value))}`;
/** For example "1.9°F above". */
const besideNormal = (departure: number) =>
  departure === 0 ? "equal to" : `${degrees(Math.abs(departure))} ${departure < 0 ? "below" : "above"}`;
const span = (rows: Month[]) => ({ last: rows.at(-1)!, ...yearToDate(rows.at(-1)!.date) });

/** Replace the compiled temperature record and its row in the table for browsers without JavaScript. */
export function applyHubTemperature(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const result = months(release);
  if (typeof result === "string") throw new Error(result);
  const { rows, yearBefore } = result;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "temperature");
  const { nextCheck, nextReleaseLabel, ...base } = seed.metrics[index];
  const { last, year, prior, now, range } = span(rows);
  const change = tenths(last.value - yearBefore);
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const metric: HubTemperatureMetric = {
    ...base,
    // The compiled date holds until the source publishes again.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(nextCheck) > release.releasedOn
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: last.value,
    display: degrees(last.value),
    period: `${now} ${year} statewide monthly mean`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `New Jersey's statewide monthly mean temperature in ${now} ${year}, from one statewide monthly series.`,
    insight: `${now} ${year} averaged ${degrees(last.value)} statewide, ${besideNormal(last.departure)} the 1991–2020 ${now} normal of ${degrees(last.normal)}. Each ${year} month is compared with its own monthly normal.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    history: rows.map(({ date, value }) => ({ date, value, sourceUrl })),
    chartTitle: `Monthly New Jersey temperature departures from 1991–2020 normal, ${range} ${year}`,
    methodNote: `${release.chartText} ${release.methodNote}`,
    historyChartNote: `${release.chartText} ${release.methodNote}`,
    monthlyReference: rows,
    comparisonsPublic: [
      {
        label: `1991–2020 ${now} normal`,
        value: degrees(last.normal),
        detail: "Same statewide monthly series and month",
        period: now,
        kind: "normal",
        sourceUrl,
      },
      {
        label: `${now} ${year} ${last.departure === 0 ? "and" : last.departure < 0 ? "below" : "above"} normal`,
        value: signed(last.departure),
        detail: `${degrees(last.value)} minus ${degrees(last.normal)}; a Fahrenheit difference, not percent`,
        period: `${now} ${year}`,
        kind: "difference",
        sourceUrl,
      },
      {
        label: `${now} ${prior} monthly mean`,
        value: degrees(yearBefore),
        detail:
          change === 0
            ? `${now} ${year} was as warm as ${now} ${prior}`
            : `${now} ${year} was ${degrees(Math.abs(change))} ${change < 0 ? "colder" : "warmer"} than ${now} ${prior}`,
        period: `${now} ${prior}`,
        kind: "historical",
        sourceUrl,
      },
    ],
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  // The release's own next date comes first. Its report covers the month after this one.
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string; date: string }) => {
    if (row.dataset !== "temperature") return [row];
    if (!release.nextReleaseOn) return row.date > release.releasedOn ? [row] : [];
    const next = `${monthName(shiftMonth(last.date, 1))} statewide average temperature`;
    return [{ ...row, date: release.nextReleaseOn, label: next, type: "confirmed", publicLabel: next }];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${metric.title}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Statewide average temperature<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

const HEADING = "Which months were warmer or colder than normal?";
const f = (value: number) => value.toFixed(1);
const plus = (value: number) => `${value > 0 ? "+" : ""}${f(value)}`;
const scope = (rows: Month[]) => {
  const { range, year } = span(rows);
  return `${range} ${year} · temperature departure from the matching 1991–2020 normal · °F`;
};
/** Say which months were warm and cold. The reader has the same text. */
function reading(rows: Month[]): string {
  const { last, now } = span(rows);
  return `${normalGroups(rows, "Warmer than", "Colder than")} ${now} was ${besideNormal(last.departure)} normal. Monthly values can be revised.`;
}
/** Same drawing as the reader's temperature chart; a test holds the two equal. */
function chart(rows: Month[], compact: boolean, color: DeparturePalette): string {
  const W = compact ? 480 : 1000,
    H = compact ? 348 : 360,
    left = compact ? 67 : 90,
    right = compact ? 451 : 951,
    bottom = compact ? 267 : 274,
    zero = 162;
  const { year } = span(rows),
    highest = Math.max(...rows.map((row) => Math.abs(row.departure))),
    scale = [1, 2, 5, 10, 20].find((size) => highest <= 6 * size)!,
    pixels = 22 / scale,
    step = (right - left) / rows.length,
    width = Math.min(compact ? 25 : 57, step * 0.68);
  const text = (x: number, y: number, value: string, size: number, weight: number, anchor: string) =>
    `<text x="${f(x)}" y="${f(y)}" fill="${color.secondary}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${value}</text>`;
  let marks = "";
  for (const tick of [-6, -4, -2, 0, 2, 4, 6]) {
    const y = zero - tick * scale * pixels;
    marks += `<line x1="${f(left)}" y1="${f(y)}" x2="${f(right)}" y2="${f(y)}" stroke="${tick === 0 ? color.highlight : color.grid}" stroke-width="${tick === 0 ? 2 : 1}" />`;
    marks += text(left - 10, y + 5, `${tick > 0 ? "+" : ""}${tick * scale}°F`, compact ? 15 : 17, 500, "end");
  }
  for (const [index, row] of rows.entries()) {
    const x = left + step * (index + 0.5),
      end = zero - row.departure * pixels,
      name = monthName(row.date, "short", false);
    marks += `<g><title>${name} ${year}: ${degrees(row.value)}; normal ${degrees(row.normal)}; departure ${plus(row.departure)}°F</title><rect x="${f(x - width / 2)}" y="${f(Math.min(zero, end))}" width="${f(width)}" height="${f(Math.abs(end - zero))}" fill="${row.departure >= 0 ? color.highlight : color.data}" /></g>`;
    // A narrow chart has no room for more than ten names, so it names every second month.
    if (!compact || rows.length < 11 || (rows.length - index) % 2 === 1)
      marks += text(x, bottom + 43, name, compact ? 18 : 17, 400, "middle");
  }
  const id = `viz-temperature-page-${compact ? "mobile" : "desktop"}`;
  return `<svg class="history-svg--${compact ? "mobile" : "desktop"} v7-viz" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">Monthly temperature departure from normal</title><desc id="${id}-desc">${HEADING}. ${scope(rows)}. ${reading(rows)}.</desc>${marks}</svg>`;
}

/** Put one Hub record into the built embed document for the same view. */
export function hubTemperatureEmbed(shell: string, metric: HubTemperatureMetric, view: "chart" | "number"): string {
  const opens = '<span class="sr-only"> (opens in new tab)</span></a>',
    link = hubEscape(metric.sourceUrl),
    source = hubEscape(metric.source),
    rows = metric.monthlyReference;
  const chartBody = () => {
    const { last, year, now, all } = span(rows),
      color = departurePalette(shell),
      beside = last.departure === 0 ? "Equal to" : last.departure < 0 ? "Colder than" : "Warmer than";
    return `<p class="context">${hubEscape(metric.insight)}</p><section class="history-block v7-history v11-temperature" aria-label="New Jersey monthly average temperatures and departures">
    <dl class="v9-numeric-deltas">
      <div><dt>${now} ${year} statewide average</dt><dd class="v9-number">${degrees(last.value)}</dd><dd class="v9-explainer">From one statewide monthly series.</dd></div>
      <div><dt>Compared with ${now} normal · ${degrees(last.normal)}</dt><dd class="v9-number">${signed(last.departure)}</dd><dd class="v9-explainer">${beside} the matching 1991–2020 ${now} normal.</dd></div>
    </dl>
    <div class="history-block__head"><p class="history-block__title">${HEADING}</p><p class="history-block__unit">${scope(rows)}</p></div>
    <div class="history-plot">${chart(rows, false, color)}${chart(rows, true, color)}</div>
    <p class="v7-reading">${reading(rows)}</p>
    <p class="v9-period-note">The bars show monthly <strong>departures from normal</strong>, not the actual monthly temperatures. No average for ${year} as a whole is shown.</p>
    <details class="v9-precip-archive"><summary>View ${all} as a data table</summary><div class="history-table-scroller"><table class="v9-history-table">
      <caption>Monthly New Jersey temperatures in ${year} and their 1991–2020 normals</caption>
      <thead><tr><th scope="col">Month</th><th scope="col">Actual mean</th><th scope="col">Normal</th><th scope="col">Difference</th></tr></thead>
      <tbody>${rows.map((row) => `<tr><th scope="row">${monthName(row.date, "short", false)}</th><td>${degrees(row.value)}</td><td>${degrees(row.normal)}</td><td>${plus(row.departure)}°F</td></tr>`).join("")}</tbody></table></div></details>
    <details class="v7-source-notes"><summary>Method and revisions</summary><p>${hubEscape(metric.methodNote)}</p><p><a href="${link}" target="_blank" rel="noopener noreferrer">${source}${opens}</p></details>
  </section>`;
  };
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="value">${metric.display}</p><p class="period">${metric.period}</p>${view === "number" ? "" : chartBody()}
      <footer class="meta"><p><strong>Source:</strong> <a href="${link}" target="_blank" rel="noopener noreferrer">${source}${opens}</p><p><strong>Checked:</strong> ${hubDateLabel(metric.checked)}. Latest published figure.</p><p class="note">Published on NJ PBS${hubCredit(metric)}</p></footer>
    <footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · <a href="https://njpbs.org/data-hub/" target="_blank" rel="noopener noreferrer">NJ PBS Data Hub${opens}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

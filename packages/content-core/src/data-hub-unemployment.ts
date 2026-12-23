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
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

/** The unemployment figure reads five years of monthly rates and one U.S. rate from an approved dataset release. */
type UnemploymentRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "adjustment" | "points" | "comparators" | "source"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The dataset's Source series names the one series this figure describes: BLS LAUS, New Jersey, seasonally adjusted. */
export const HUB_UNEMPLOYMENT_SERIES = "LASST340000000000003";
/** The state labor department announces the rate each month. */
export const HUB_UNEMPLOYMENT_SOURCE = "https://www.nj.gov/labor/";
/** The U.S. rate comes from a different survey: BLS CPS, seasonally adjusted. */
export const HUB_UNEMPLOYMENT_US_SERIES = "LNS14000000";
export const HUB_UNEMPLOYMENT_US_SOURCE = "https://www.bls.gov/";
/** Five years and the month they are compared with. */
const MONTHS_SHOWN = 61;

interface Month {
  /** YYYY-MM */
  date: string;
  value: number | null;
}
interface Rates {
  shown: Month[];
  us: UnemploymentRelease["comparators"][number];
}
export interface HubUnemploymentMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  insight: string;
  checked: string;
  source: string;
  sourceUrl: string;
  chartTitle: string;
  historyChartNote: string;
  history: Month[];
  comparisons: { label: string; offsetMonths: number }[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

const shift = (date: string, months: number) =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + months, 1)).toISOString().slice(0, 7);
const lastDay = (date: string) =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10);
const fullMonth = (period: DatasetRelease["period"], date: string) =>
  period.start === `${date}-01` && period.end === lastDay(date);
/** Both surveys publish one decimal. The limit catches a rate typed without its decimal point. */
const isRate = (value: number) => value > 0 && value < 25 && Number(value.toFixed(1)) === value;

export function isHubUnemployment(release: UnemploymentRelease): boolean {
  return (
    release.source.seriesId === HUB_UNEMPLOYMENT_SERIES &&
    release.unit === "percent" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
function rates(release: UnemploymentRelease): Rates | string {
  const month = release.period.start.slice(0, 7);
  // A field path before the colon marks that field in Boardwalk.
  if (!/^\d{4}-\d{2}$/.test(month) || !fullMonth(release.period, month))
    return "period.start: The Data Hub unemployment rate needs a reporting period of one calendar month.";
  if (release.adjustment !== "seasonally_adjusted")
    return "adjustment: The Data Hub unemployment rate needs the seasonally adjusted series.";
  if (!release.source.url.startsWith(HUB_UNEMPLOYMENT_SOURCE))
    return `source.url: The Data Hub unemployment rate needs a page that starts with ${HUB_UNEMPLOYMENT_SOURCE}.`;
  const { points } = release;
  if (
    points.length < MONTHS_SHOWN ||
    // The reader draws a history of two rates or more.
    points.slice(-MONTHS_SHOWN).filter((point) => point.value !== null).length < 2 ||
    points.some(
      (point, index) =>
        !point.period.endsWith("-01") ||
        (index > 0 && point.period.slice(0, 7) !== shift(points[index - 1].period, 1)) ||
        (point.value !== null && !isRate(point.value)),
    )
  )
    return `points: The Data Hub unemployment rate needs ${MONTHS_SHOWN} months or more in a row, each dated the first of its month. Give a missing month no value and a reason. The newest ${MONTHS_SHOWN} months need two rates or more. Each rate is above 0, below 25 and has one decimal place at most.`;
  const latest = points.at(-1)!;
  if (latest.period.slice(0, 7) !== month || latest.value !== release.value)
    return "value: The unemployment rate must equal the newest observation, and that observation must be for the reporting month.";
  const us = release.comparators.filter(
    (item) =>
      item.geography.level === "nation" &&
      item.geography.code === "US" &&
      fullMonth(item.period, month) &&
      item.adjustment === "seasonally_adjusted" &&
      item.source.seriesId === HUB_UNEMPLOYMENT_US_SERIES &&
      item.source.url.startsWith(HUB_UNEMPLOYMENT_US_SOURCE) &&
      isRate(item.value),
  );
  if (us.length !== 1)
    return `comparators: The Data Hub unemployment rate needs one seasonally adjusted U.S. rate for the same month, with the source series ${HUB_UNEMPLOYMENT_US_SERIES} and a source address that starts with ${HUB_UNEMPLOYMENT_US_SOURCE}.`;
  return (
    hubReuseProblem(release.reuse) ?? {
      shown: points.slice(-MONTHS_SHOWN).map(({ period, value }) => ({ date: period.slice(0, 7), value })),
      us: us[0],
    }
  );
}
/** Staff message for an unemployment release the Hub cannot show, or null. */
export function hubUnemploymentProblem(release: UnemploymentRelease): string | null {
  const result = isHubUnemployment(release) ? rates(release) : null;
  return typeof result === "string" ? result : null;
}

const percent = (value: number) => `${value.toFixed(1)}%`;
/** Tables and chart labels drop a zero decimal, as on the page. */
const plainPercent = (value: number) => `${value}%`;
const named = (date: string, month: "long" | "short", year = true) =>
  new Intl.DateTimeFormat("en-US", { month, ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }).format(
    new Date(`${date}-01T00:00:00Z`),
  );
/** Rates have one decimal, so a difference is rounded to one too. */
const gap = (to: number, from: number) => Number((to - from).toFixed(1));
const size = (change: number) =>
  `${Math.abs(change).toFixed(1)} percentage ${Math.abs(change) <= 1 ? "point" : "points"}`;
const signedSize = (change: number) => `${change > 0 ? "+" : change < 0 ? "−" : ""}${size(change)}`;

function insight(now: number, date: string, before: number | null, year: number | null, us: number): string {
  const last = named(shift(date, -1), "long", false),
    lastYear = named(shift(date, -12), "long");
  const parts: string[] = [];
  if (before !== null) {
    const change = gap(now, before);
    parts.push(
      change === 0
        ? `unchanged from ${last}'s ${percent(before)}`
        : `${change > 0 ? "up" : "down"} ${size(change)} from ${last}'s ${percent(before)}`,
    );
  }
  if (year !== null) {
    const change = gap(now, year);
    parts.push(
      change === 0 ? `the same as in ${lastYear}` : `${size(change)} ${change > 0 ? "above" : "below"} ${lastYear}`,
    );
  }
  const change = gap(now, us);
  const national = `the U.S. ${named(date, "long", false)} unemployment rate of ${percent(us)}`;
  const text = [
    ...(parts.length ? [parts.join(" and ")] : []),
    change === 0 ? `the same as ${national}` : `${size(change)} ${change > 0 ? "above" : "below"} ${national}`,
  ].join("; ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

/** Replace the compiled unemployment record and its row in the table for browsers without JavaScript. */
export function applyHubUnemployment(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const read = rates(release);
  if (typeof read === "string") throw new Error(read);
  const { shown, us } = read;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "unemployment");
  const { nextCheck, nextReleaseLabel, ...base } = seed.metrics[index];
  // These describe the compiled series and its own check.
  for (const field of ["historyNote", "historyRetrieved", "historyVerificationUrl"]) delete base[field];
  const now = release.value,
    date = shown.at(-1)!.date,
    period = named(date, "long"),
    prior = shift(date, -1),
    yearAgo = shift(date, -12),
    at = (month: string) => shown.find((row) => row.date === month)!.value,
    before = at(prior),
    year = at(yearAgo);
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const national = gap(now, us.value);
  const past = (month: string, value: number, detail: string) => ({
    label: `${named(month, "long")} New Jersey rate`,
    value: percent(value),
    detail,
    period: named(month, "long"),
    kind: "historical",
    sourceUrl,
  });
  const since = (value: number) => {
    const change = gap(now, value);
    return change === 0 ? `No change by ${period}` : `${change > 0 ? "Up" : "Down"} ${size(change)} by ${period}`;
  };
  const metric: HubUnemploymentMetric = {
    ...base,
    // The compiled date holds until the source publishes again.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(nextCheck) > release.releasedOn
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: now,
    display: percent(now),
    period,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `Share of the New Jersey labor force unemployed in ${period}, seasonally adjusted.`,
    insight: insight(now, date, before, year, us.value),
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    historySeriesId: HUB_UNEMPLOYMENT_SERIES,
    chartTitle: `New Jersey unemployment · monthly, ${named(shown[0].date, "long")}–${period}`,
    points: [prior, date].flatMap((month) => {
      const value = at(month);
      return value === null ? [] : [{ label: named(month, "short"), value }];
    }),
    history: shown,
    methodNote: release.methodNote,
    historyChartNote: `${release.chartText} ${release.methodNote}`,
    comparisonsPublic: [
      {
        label: "U.S. unemployment rate",
        value: percent(us.value),
        detail: `${period}, seasonally adjusted, from a different survey`,
        period,
        kind: "national",
        sourceUrl: us.source.url,
      },
      ...(before === null ? [] : [past(prior, before, since(before))]),
      {
        label: "New Jersey vs. U.S.",
        value: national === 0 ? "The same" : signedSize(national),
        detail: `${period}; the state and U.S. rates come from different surveys`,
        period,
        kind: "difference",
        sourceUrl: null,
      },
      ...(year === null ? [] : [past(yearAgo, year, since(year))]),
    ],
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  // The release's own next date comes first. Its report covers the month after this one.
  const planned = seed.releaseCalendar.filter(
    (row: { dataset: string; date: string }) => row.dataset === "unemployment" && row.date > release.releasedOn,
  );
  const nextRow = { ...seed.releaseCalendar.findLast((row: { dataset: string }) => row.dataset === "unemployment") };
  const calendar = release.nextReleaseOn
    ? [
        {
          ...nextRow,
          date: release.nextReleaseOn,
          label: `NJ ${named(shift(date, 1), "long", false)} employment estimates`,
        },
      ]
    : planned;
  const first = seed.releaseCalendar.findIndex((row: { dataset: string }) => row.dataset === "unemployment");
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string }, place: number) =>
    row.dataset !== "unemployment" ? [row] : place === first ? calendar : [],
  );
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Unemployment rate<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { secondary: string; grid: string; data: string; highlight: string; bg: string };
/** The built embed already holds the resolved design tokens. */
function builtPalette(shell: string): Palette {
  const [, highlight, bg] = /<circle [^>]*fill="([^"]+)" stroke="([^"]+)"/.exec(shell)!;
  return {
    secondary: /<text [^>]*fill="([^"]+)"/.exec(shell)![1],
    grid: /<line [^>]*stroke="([^"]+)"/.exec(shell)![1],
    data: /<path [^>]*stroke="([^"]+)"/.exec(shell)![1],
    highlight,
    bg,
  };
}
const f = (value: number) => value.toFixed(1);
/** Say which months the line leaves out. The reader has the same text. */
function reading(rows: Month[]): string {
  const missing = rows.filter((row) => row.value === null).map((row) => named(row.date, "long"));
  if (!missing.length) return "Each point on the line is the rate for one month.";
  return missing.length === 1
    ? `The line breaks at an unavailable ${missing[0]} observation; the gap is not a zero.`
    : `The line breaks at unavailable observations for ${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}; the gaps are not zeros.`;
}
/** Same drawing as the reader's unemployment chart; a test holds the two equal. */
function chart(metric: HubUnemploymentMetric, compact: boolean, color: Palette): string {
  const W = compact ? 480 : 1000,
    H = compact ? 322 : 354,
    left = compact ? 67 : 90,
    right = compact ? 451 : 951,
    top = 35,
    bottom = compact ? 267 : 274;
  const rows = metric.history,
    end = rows.length - 1,
    highest = Math.max(...rows.map((row) => row.value ?? 0)),
    step = highest > 12 ? 4 : 2,
    maximum = Math.max(8, Math.ceil(highest / step) * step);
  const x = (index: number) => left + ((right - left) * index) / end,
    y = (value: number) => bottom - (value / maximum) * (bottom - top);
  const text = (
    px: number,
    py: number,
    value: string,
    fontSize: number,
    weight: number,
    anchor: string,
    fill: string,
  ) =>
    `<text x="${f(px)}" y="${f(py)}" fill="${fill}" text-anchor="${anchor}" font-size="${fontSize}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${hubEscape(value)}</text>`;
  let marks = "";
  for (let tick = 0; tick <= maximum; tick += step)
    marks +=
      `<line x1="${f(left)}" y1="${f(y(tick))}" x2="${f(right)}" y2="${f(y(tick))}" stroke="${color.grid}" stroke-width="1" />` +
      text(left - 11, y(tick) + 5, `${tick}%`, 17, 400, "end", color.secondary);
  let line: string[] = [];
  const draw = () => {
    // A month between two gaps has no line. Its round caps draw a dot.
    if (line.length === 1) line.push(line[0].replace("M", "L"));
    if (line.length)
      marks += `<path d="${line.join(" ")}" fill="none" stroke="${color.data}" stroke-width="3.7" stroke-linecap="round" stroke-linejoin="round"/>`;
    line = [];
  };
  for (const [index, row] of rows.entries())
    if (row.value === null) draw();
    else line.push(`${line.length ? "L" : "M"}${f(x(index))} ${f(y(row.value))}`);
  draw();
  for (const index of compact ? [0, 24, 48, end] : [0, 12, 24, 36, 48, end])
    marks += text(
      x(index),
      bottom + 35,
      rows[index].date.slice(0, 4),
      compact ? 18 : 17,
      400,
      index === 0 ? "start" : index === end ? "end" : "middle",
      color.secondary,
    );
  marks += `<circle cx="${f(x(end))}" cy="${f(y(metric.value))}" r="7" fill="${color.highlight}" stroke="${color.bg}" stroke-width="2"/>`;
  marks += text(
    right - 6,
    y(metric.value) - 21,
    plainPercent(metric.value),
    compact ? 21 : 24,
    750,
    "end",
    color.highlight,
  );
  const missing = rows.filter((row) => row.value === null).map((row) => row.date);
  const id = `viz-unemployment-page-${compact ? "mobile" : "desktop"}`;
  return `<svg class="history-svg--${compact ? "mobile" : "desktop"} v7-viz" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">Five-year monthly trend</title><desc id="${id}-desc">Five-year monthly trend. ${reading(rows)}. ${rows.length} sourced points from ${rows[0].date} to ${rows[end].date}.${missing.length ? ` Missing observations: ${missing.join(", ")}.` : ""}</desc>${marks}</svg>`;
}
function comparisonItem(metric: HubUnemploymentMetric, item: { label: string; offsetMonths: number }): string {
  const current = metric.history.at(-1)!.date,
    date = shift(current, -item.offsetMonths),
    value = metric.history.find((row) => row.date === date)?.value ?? null;
  const change = value === null ? 0 : gap(metric.value, value);
  const detail =
    value === null
      ? "Comparison unavailable"
      : change === 0
        ? "No change between the named reporting periods"
        : `${named(current, "short")} is ${Math.abs(change).toFixed(1)} percentage ${Math.abs(change) === 1 ? "point" : "points"} ${change > 0 ? "higher" : "lower"} than ${named(date, "short")}`;
  return `<div class="history-compare__item"><span class="history-compare__when">${hubEscape(item.label)}</span><strong class="history-compare__value">${value === null ? "Unavailable" : plainPercent(value)}</strong><span class="history-compare__date">${named(date, "short")}</span><span class="history-compare__change">${detail}</span></div>`;
}
/** Put one Hub record into the built embed document for the same view. */
export function hubUnemploymentEmbed(shell: string, metric: HubUnemploymentMetric, view: "chart" | "number"): string {
  const opens = '<span class="sr-only"> (opens in new tab)</span></a>',
    link = hubEscape(metric.sourceUrl),
    rows = metric.history;
  const color = view === "chart" ? builtPalette(shell) : undefined;
  const body =
    view === "number"
      ? ""
      : `<p class="context">${hubEscape(metric.insight)}</p><div class="history-block v7-history"><div class="history-compare " aria-label="Historical comparisons for ${hubEscape(metric.title)}">${metric.comparisons.map((item) => comparisonItem(metric, item)).join("")}</div><div class="history-block__head"><p class="history-block__title">Five years of monthly unemployment</p><p class="history-block__unit">Seasonally adjusted · percent of the labor force</p></div><div class="history-plot">${chart(metric, false, color!)}${chart(metric, true, color!)}</div><p class="v7-reading">${reading(rows)}</p><details class="v7-source-notes"><summary>Chart method and limitations</summary><p>${hubEscape(metric.historyChartNote)}</p><p><a href="${link}" target="_blank" rel="noopener noreferrer">Official historical source${opens}</p></details><details><summary>View ${rows.length} source values in a table</summary><div class="history-table-scroller"><table><caption class="sr-only">${hubEscape(metric.chartTitle)}</caption><thead><tr><th scope="col">Report month</th><th scope="col">Rate (%)</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${named(row.date, "short")}</th><td>${row.value === null ? "Not reported" : plainPercent(row.value)}</td></tr>`).join("")}</tbody></table></div></details></div>`;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="value">${metric.display}</p><p class="period">${metric.period}</p>${body}
      <footer class="meta"><p><strong>Source:</strong> <a href="${link}" target="_blank" rel="noopener noreferrer">${hubEscape(metric.source)}${opens}</p><p><strong>Checked:</strong> ${hubDateLabel(metric.checked)}. Latest published figure.</p><p class="note">Published on NJ PBS${hubCredit(metric)}</p></footer>
    <footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${metric.datasetRelease.approvedOn}">${hubDateLabel(metric.datasetRelease.approvedOn)}</time> · <a href="https://njpbs.org/data-hub/" target="_blank" rel="noopener noreferrer">NJ PBS Data Hub${opens}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

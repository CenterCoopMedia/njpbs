import type { DatasetPublicProjection } from "./data-figure.ts";
import type { DatasetRelease } from "./datasets.ts";
import type { HubScheduledChange } from "./data-hub-schedule.ts";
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

/** The minimum wage figure reads one approved dataset release with a rate for each January 1. */
type WageRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "points" | "source" | "releasedOn"
> & {
  reuse: Pick<DatasetRelease["reuse"], "exports" | "note">;
};
/** The dataset's Source series names the one series this figure describes. */
export const HUB_WAGE_SERIES = "NJDOL-MINIMUM-WAGE-MOST-WORKERS";
/** Every source page for this figure belongs to the state labor department. */
export const HUB_WAGE_SOURCE = "https://www.nj.gov/labor/";
/** The phone chart has room for this many year labels. */
const YEARS_SHOWN = 8;

interface Rate {
  year: number;
  value: number;
}
interface Comparison {
  label: string;
  offsetYears?: number;
  referenceValue?: number;
  period?: string;
  future?: true;
}
export interface HubWageMetric {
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
  history: { date: string; value: number }[];
  comparisons: Comparison[];
  datasetRelease: HubPublished;
  scheduled?: HubScheduledChange;
  [field: string]: unknown;
}

export function isHubWage(release: WageRelease): boolean {
  return (
    release.source.seriesId === HUB_WAGE_SERIES &&
    release.unit === "usd_hour" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
function rates(release: WageRelease): Rate[] | string {
  // A field path before the colon marks that field in Boardwalk.
  if (!release.source.url.startsWith(HUB_WAGE_SOURCE))
    return `source.url: The Data Hub minimum wage needs a page that starts with ${HUB_WAGE_SOURCE}.`;
  const list = release.points.map((point) => ({ year: Number(point.period.slice(0, 4)), value: point.value ?? 0 }));
  if (
    list.length < 3 ||
    release.points.some((point) => !point.period.endsWith("-01-01")) ||
    list.some(
      (rate, index) => rate.value <= 0 || rate.value >= 100 || (index > 0 && rate.year !== list[index - 1].year + 1),
    )
  )
    return "points: The Data Hub minimum wage needs a rate for January 1 of each year, with no gaps, for three years or more. Each rate is above $0 and below $100.";
  // The rate before the newest one is current when the release appears, so it must have started by then.
  if (list.at(-1)!.year > Number(release.releasedOn.slice(0, 4)) + 1)
    return "points: Include one announced rate at most. The newest rate can start no later than the January 1 after the source's release date.";
  const year = Number(release.period.start.slice(0, 4));
  if (release.period.start !== `${year}-01-01` || release.period.end !== `${year}-12-31` || year < list.at(-2)!.year)
    return "period: The Data Hub minimum wage needs one calendar year, either the year of the newest rate or the year before it.";
  if (list.find((rate) => rate.year === year)?.value !== release.value)
    return "value: The minimum wage must equal the rate for January 1 of its period.";
  return hubReuseProblem(release.reuse) ?? list;
}
/** Staff message for a minimum wage release the Hub cannot show, or null. */
export function hubWageProblem(release: WageRelease): string | null {
  const result = isHubWage(release) ? rates(release) : null;
  return typeof result === "string" ? result : null;
}

const dollars = (value: number) => `$${value.toFixed(2)}`;
const firstDay = (year: number) => `Jan. 1, ${year}`;
const move = (from: number, to: number) => (to > from ? "rises to" : to < from ? "falls to" : "stays at");
/** "56 cents" or "$1.02". */
const amount = (value: number) => {
  const cents = Math.round(Math.abs(value) * 100);
  return cents < 100 ? `${cents} cent${cents === 1 ? "" : "s"}` : dollars(cents / 100);
};
const versus = (now: Rate, before: Rate) =>
  now.value === before.value
    ? `the same as in ${before.year}`
    : `${now.value > before.value ? "up" : "down"} ${amount(now.value - before.value)} from ${dollars(before.value)} in ${before.year}`;

/** The fields that depend on which rate is in force. */
function inForce(all: Rate[], announced?: Rate) {
  const shown = all.slice(-YEARS_SHOWN),
    now = shown.at(-1)!,
    before = shown.at(-2)!;
  const change = now.value - before.value;
  return {
    value: now.value,
    display: dollars(now.value),
    period: `Effective Jan. 1–Dec. 31, ${now.year}`,
    insight: announced
      ? `The rate for most workers is ${dollars(now.value)} through Dec. 31, ${now.year}. It ${move(now.value, announced.value)} ${dollars(announced.value)} on ${firstDay(announced.year)}.`
      : `The rate for most workers is ${dollars(now.value)}, ${versus(now, before)}.`,
    chartTitle: `Minimum wage for most workers · January 1 rates, ${shown[0].year}–${now.year}`,
    points: [
      { label: String(before.year), value: before.value },
      { label: `${now.year} · current`, value: now.value },
    ],
    history: shown.map((rate) => ({ date: String(rate.year), value: rate.value })),
    comparisons: [
      { label: "1 year ago", offsetYears: 1 },
      ...(shown.length > 5 ? [{ label: "5 years ago", offsetYears: 5 }] : []),
      ...(announced
        ? [
            {
              label: `${firstDay(announced.year)} · announced`,
              referenceValue: announced.value,
              period: `Effective ${firstDay(announced.year)}`,
              future: true as const,
            },
          ]
        : []),
    ] satisfies Comparison[],
    comparisonsPublic: announced
      ? [
          {
            label: `Announced rate for ${announced.year}`,
            value: `${dollars(announced.value)}/hr`,
            detail: `Not in effect until January 1, ${announced.year}`,
            period: firstDay(announced.year),
            kind: "announced",
            sourceUrl: null,
          },
        ]
      : [
          {
            label: `Change from ${before.year}`,
            value: `${change > 0 ? "+" : change < 0 ? "−" : ""}${dollars(Math.abs(change))}/hr`,
            detail: `${dollars(before.value)} to ${dollars(now.value)} an hour`,
            period: `${before.year}–${now.year}`,
            kind: "historical",
            sourceUrl: null,
          },
        ],
  };
}

/** Replace the compiled minimum wage record and its two server-rendered copies.
 * The newest rate is always scheduled for its own January 1, so an early approval never shows it as current. */
export function applyHubWage(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const all = rates(release);
  if (typeof all === "string") throw new Error(all);
  const newest = all.at(-1)!,
    before = all.at(-2)!;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "minimumwage");
  const effectiveOn = `${newest.year}-01-01`;
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const metric: HubWageMetric = {
    ...seed.metrics[index],
    ...inForce(all.slice(0, -1), newest),
    // The compiled label describes the compiled rate.
    nextReleaseLabel: undefined,
    nextCheck: release.nextReleaseOn || effectiveOn,
    ...(release.nextReleaseOn ? { nextCheckLabel: "Next release" } : {}),
    checked: release.verifiedOn,
    released: release.releasedOn,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    methodNote: release.methodNote,
    historyChartNote: `${release.chartText} ${release.methodNote}`,
    datasetRelease: hubPublished(projection, downloadOrigin),
    scheduled: { effectiveOn, changes: { ...inForce(all), nextCheck: release.nextReleaseOn || null } },
  };
  seed.metrics[index] = metric;
  seed.releaseCalendar = seed.releaseCalendar.map((row: { dataset: string }) =>
    row.dataset === "minimumwage"
      ? {
          ...row,
          date: effectiveOn,
          label: `${dollars(newest.value)} minimum wage goes into effect (most employees)`,
        }
      : row,
  );
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  // No script updates these two parts, so they name both rates and stay true on either side of the change.
  const finding = `<li data-latest-metric="minimumwage"><time datetime="${release.releasedOn}">Source released ${hubDateLabel(release.releasedOn)}</time><h3><a href="#metric-minimumwage" data-go-figure="minimumwage">New Jersey’s minimum wage ${move(before.value, newest.value)} ${dollars(newest.value)} on ${firstDay(newest.year)}</a></h3><p>The ${newest.year} rate for most workers is ${versus(newest, before)}. Different rules apply to several groups.</p><p class="latest-findings__period">Data: ${before.year} rate and the rate from ${firstDay(newest.year)}</p></li>`;
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${dollars(before.value)} in ${before.year}; ${dollars(newest.value)} in ${newest.year}</td><td>Each rate starts on Jan. 1</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(
      hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
      /<li data-latest-metric="minimumwage">[\s\S]*?<\/li>/,
      () => finding,
    ),
    /<tr><th scope="row">Minimum hourly wage<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { ink: string; secondary: string; grid: string; data: string; highlight: string };
/** The built embed already holds the resolved design tokens. */
function builtPalette(shell: string): Palette {
  const bars = [...shell.matchAll(/<rect [^>]*fill="([^"]+)"/g)].map((match) => match[1]);
  return {
    ink: /<text [^>]*fill="([^"]+)"[^>]*font-weight="730"/.exec(shell)![1],
    secondary: /<text [^>]*fill="([^"]+)"/.exec(shell)![1],
    grid: /<line [^>]*stroke="([^"]+)"/.exec(shell)![1],
    data: bars[0],
    highlight: bars.at(-1)!,
  };
}
const f = (value: number) => value.toFixed(1);
/** Whole dollars have no cents beside the unit, as on the page. */
const hourly = (value: number) => `$${Number.isInteger(value) ? value : value.toFixed(2)}/hr`;
const announcedDay = (future: Comparison) => future.label.split(" · ")[0];
function reading(future?: Comparison): string {
  return `Each zero-based bar is an effective historical January 1 rate for most workers.${future ? ` The ${dollars(future.referenceValue!)} rate announced for ${announcedDay(future).replace("Jan.", "January")} is shown separately, not as an effective historical rate.` : ""}`;
}
/** Same drawing as the reader's wage chart; a test holds the two equal. */
function chart(metric: HubWageMetric, future: Comparison | undefined, compact: boolean, color: Palette): string {
  const W = compact ? 480 : 1000,
    H = future ? (compact ? 367 : 382) : compact ? 317 : 337,
    left = compact ? 67 : 90,
    right = compact ? 451 : 951,
    top = 35,
    bottom = compact ? 267 : 274;
  const rows = metric.history,
    step = (right - left) / rows.length,
    maximum = Math.max(20, Math.ceil(Math.max(...rows.map((row) => row.value)) / 5) * 5);
  const y = (value: number) => bottom - (value / maximum) * (bottom - top);
  const text = (x: number, at: number, value: string, size: number, weight: number, anchor: string, fill: string) =>
    `<text x="${f(x)}" y="${f(at)}" fill="${fill}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${hubEscape(value)}</text>`;
  let marks = "";
  for (let tick = 0; tick <= maximum; tick += 5)
    marks +=
      `<line x1="${f(left)}" y1="${f(y(tick))}" x2="${f(right)}" y2="${f(y(tick))}" stroke="${color.grid}" stroke-width="1" />` +
      text(left - 11, y(tick) + 5, `$${tick}`, 17, 400, "end", color.secondary);
  for (const [index, row] of rows.entries()) {
    const center = left + step * (index + 0.5),
      width = Math.min(compact ? 36 : 74, step * 0.67),
      last = index === rows.length - 1;
    marks += `<g><title>${row.date}: ${dollars(row.value)} hourly minimum wage effective January 1 for most workers</title><rect x="${f(center - width / 2)}" y="${f(y(row.value))}" width="${f(width)}" height="${f(bottom - y(row.value))}" fill="${last ? color.highlight : color.data}" /></g>`;
    marks += text(center, bottom + 30, row.date, compact ? 18 : 17, 400, "middle", color.secondary);
    if (index === 0 || last)
      marks += text(center, y(row.value) - 11, dollars(row.value), compact ? 15 : 19, 730, "middle", color.ink);
  }
  if (future) {
    const announcement = `Announced for ${announcedDay(future)}: ${dollars(future.referenceValue!)}/hr`;
    marks += compact
      ? text(left, bottom + 62, announcement, 14, 600, "start", color.secondary) +
        text(left, bottom + 85, "Not yet effective", 14, 600, "start", color.secondary)
      : text(left, bottom + 77, `${announcement} · not yet effective`, 19, 600, "start", color.secondary);
  }
  const id = `viz-minimumwage-page-${compact ? "mobile" : "desktop"}`;
  return `<svg class="history-svg--${compact ? "mobile" : "desktop"} v7-viz" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">Effective hourly wage</title><desc id="${id}-desc">Effective hourly wage. ${hubEscape(reading(future))}. ${rows.length} sourced points from ${rows[0].date} to ${rows.at(-1)!.date}.</desc>${marks}</svg>`;
}
function comparisonItem(metric: HubWageMetric, item: Comparison): string {
  const now = metric.history.at(-1)!;
  const year = String(Number(now.date) - (item.offsetYears ?? 0));
  const value = item.referenceValue ?? metric.history.find((row) => row.date === year)!.value;
  const change = Number((now.value - value).toFixed(2));
  const detail = item.future
    ? `${value > now.value ? "Increase of" : "Change of"} ${hourly(Math.abs(value - now.value))} when effective. Not current.`
    : change === 0
      ? "No change between the named reporting periods"
      : `${now.date} is ${dollars(Math.abs(change))}/hr ${change > 0 ? "higher" : "lower"} than ${year}`;
  return `<div class="history-compare__item"><span class="history-compare__when">${hubEscape(item.label)}</span><strong class="history-compare__value">${hourly(value)}</strong><span class="history-compare__date">${hubEscape(item.period ?? year)}</span><span class="history-compare__change">${detail}</span></div>`;
}
/** Put one Hub record into the built embed document for the same view. */
export function hubWageEmbed(shell: string, metric: HubWageMetric, view: "chart" | "number"): string {
  const opens = '<span class="sr-only"> (opens in new tab)</span></a>',
    link = hubEscape(metric.sourceUrl),
    rows = metric.history,
    future = metric.comparisons.find((item) => item.future);
  const color = view === "chart" ? builtPalette(shell) : undefined;
  const body =
    view === "number"
      ? ""
      : `<p class="context">${hubEscape(metric.insight)}</p><div class="history-block v7-history"><div class="history-compare ${metric.comparisons.length === 2 ? "history-compare--two" : ""}" aria-label="Historical comparisons for ${hubEscape(metric.title)}">${metric.comparisons.map((item) => comparisonItem(metric, item)).join("")}</div><div class="history-block__head"><p class="history-block__title">Minimum hourly wage for most NJ workers, ${rows[0].date}–${rows.at(-1)!.date}</p><p class="history-block__unit">Actual rate effective January 1 each year · dollars per hour</p></div><div class="history-plot">${chart(metric, future, false, color!)}${chart(metric, future, true, color!)}</div><p class="v7-reading">${hubEscape(reading(future))}</p><details class="v7-source-notes"><summary>Chart method and limitations</summary><p>${hubEscape(metric.historyChartNote)}</p><p><a href="${link}" target="_blank" rel="noopener noreferrer">Official historical source${opens}</p></details><details><summary>View ${rows.length} source values in a table</summary><div class="history-table-scroller"><table><caption class="sr-only">${hubEscape(metric.chartTitle)}</caption><thead><tr><th scope="col">Year</th><th scope="col">Dollars</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${row.date}</th><td>${hourly(row.value)}</td></tr>`).join("")}</tbody></table></div></details></div>`;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="value">${metric.display}</p><p class="period">${metric.period}</p>${body}
      <footer class="meta"><p><strong>Source:</strong> <a href="${link}" target="_blank" rel="noopener noreferrer">${hubEscape(metric.source)}${opens}</p><p><strong>Checked:</strong> ${hubDateLabel(metric.checked)}. Latest published figure.</p><p class="note">Published on NJ PBS${hubCredit(metric)}</p></footer>
    <footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${metric.datasetRelease.approvedOn}">${hubDateLabel(metric.datasetRelease.approvedOn)}</time> · <a href="https://njpbs.org/data-hub/" target="_blank" rel="noopener noreferrer">NJ PBS Data Hub${opens}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

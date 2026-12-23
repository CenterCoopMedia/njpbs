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

/** The SNAP figure reads two years of monthly participants from an approved release. */
type SnapRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "adjustment" | "points" | "comparators" | "source"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The state gives this series no identifier, so the Data Hub names it. */
export const HUB_SNAP_SERIES = "NJDFD-SNAP-PERSONS";
export const HUB_SNAP_SOURCE = "https://www.nj.gov/humanservices/";
/** A larger change in one year is more likely a wrong unit or a wrong month. */
const LARGEST_CHANGE = 50;

/** One month beside the same month a year before. */
interface Pair {
  /** YYYY-MM */
  date: string;
  before: number | null;
  now: number | null;
  difference: number | null;
  percentChange: number | null;
}
interface Policy {
  url: string;
  milestones: { date: string; label: string; description: string }[];
}
export interface HubSnapMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  snapYearOverYear: { rows: Record<string, unknown>[]; [field: string]: unknown };
  snapPolicyContext: Policy;
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubSnap(release: SnapRelease): boolean {
  return (
    release.source.seriesId === HUB_SNAP_SERIES &&
    release.unit === "people" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
function pairs(release: SnapRelease): Pair[] | string {
  const month = release.period.start.slice(0, 7);
  // A field path before the colon marks that field in Boardwalk.
  if (!isFullMonth(release.period, month))
    return "period.start: The Data Hub SNAP figure needs one calendar month: the month of the count.";
  if (release.adjustment !== "not_seasonally_adjusted")
    return "adjustment: The Data Hub SNAP figure needs counts that are not seasonally adjusted.";
  if (!release.source.url.startsWith(HUB_SNAP_SOURCE))
    return `source.url: The Data Hub SNAP figure needs a page that starts with ${HUB_SNAP_SOURCE}.`;
  const { points } = release;
  const year = Number(month.slice(0, 4)),
    january = `${year}-01`,
    count = Number(month.slice(5));
  if (
    !points.length ||
    !areMonthsInARow(points) ||
    points[0].period.slice(0, 7) > shiftMonth(january, -12) ||
    points.some((point) => point.value !== null && !(Number.isSafeInteger(point.value) && point.value > 0))
  )
    return `points: The Data Hub SNAP figure needs the number of people for each month in a row, from January ${year - 1} or earlier. Date each count the first of its month. Use whole people, not thousands. Give a missing month no value and a reason.`;
  if (points.at(-1)!.period.slice(0, 7) !== month || points.at(-1)!.value !== release.value)
    return "value: The number of people must equal the newest observation, and that observation must be for the reporting month.";
  const at = new Map(points.map((point) => [point.period.slice(0, 7), point.value]));
  const rows = Array.from({ length: count }, (_, index): Pair => {
    const date = shiftMonth(january, index),
      now = at.get(date) ?? null,
      before = at.get(shiftMonth(date, -12)) ?? null;
    if (now === null || before === null) return { date, before, now, difference: null, percentChange: null };
    return {
      date,
      before,
      now,
      difference: now - before,
      percentChange: Number(((100 * (now - before)) / before).toFixed(4)),
    };
  });
  if (rows.at(-1)!.difference === null)
    return "points: The Data Hub SNAP figure needs a count for the same month a year before the reporting month.";
  if (rows.some((row) => Math.abs(row.percentChange ?? 0) > LARGEST_CHANGE))
    return `points: A month differs from the same month a year before by more than ${LARGEST_CHANGE}%. Check the unit and the months.`;
  if (release.comparators.length)
    return "comparators: The Data Hub SNAP figure compares each month with the same month a year before, from the observations. It shows no other comparison. Remove the comparisons.";
  return hubReuseProblem(release.reuse) ?? rows;
}
/** Staff message for a SNAP release the Hub cannot show, or null. */
export function hubSnapProblem(release: SnapRelease): string | null {
  const result = isHubSnap(release) ? pairs(release) : null;
  return typeof result === "string" ? result : null;
}

const people = (value: number) => value.toLocaleString("en-US");
const signed = (value: number) => (value < 0 ? "−" : value > 0 ? "+" : "") + people(Math.abs(value));
const percent = (value: number | null) =>
  value === null ? "Not reported" : `${value.toFixed(1).replace(/^-0\.0$/, "0.0")}%`;
const signedPercent = (value: number) => {
  const text = percent(value);
  return text.startsWith("-") ? text.replace("-", "−") : text === "0.0%" ? text : `+${text}`;
};
const shortMonth = (date: string) => monthName(date, "short", false);
/** The words the figure uses for its months. */
function span(rows: Pair[]) {
  const last = rows.at(-1)!,
    year = Number(last.date.slice(0, 4)),
    now = monthName(last.date),
    several = rows.length > 1,
    missing = rows.filter((row) => row.difference === null).map((row) => monthName(row.date));
  return {
    last,
    year,
    prior: year - 1,
    now,
    before: monthName(shiftMonth(last.date, -12)),
    months: (several ? "January–" : "") + now,
    same: `the same ${year - 1} ${several ? "months" : "month"}`,
    missing: missing.length
      ? ` No comparison is available for ${missing.join(", ")}; a missing bar is not a zero.`
      : "",
  };
}

/** Replace the compiled SNAP record and its row in the table for browsers without JavaScript. */
export function applyHubSnap(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const rows = pairs(release);
  if (typeof rows === "string") throw new Error(rows);
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "snap");
  const { nextCheck, nextReleaseLabel, ...base } = seed.metrics[index];
  const { last, year, prior, now, before, months, same } = span(rows);
  const difference = last.difference!,
    change = signedPercent(last.percentChange!);
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const metric: HubSnapMetric = {
    ...base,
    // The compiled date holds until the source publishes again.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(nextCheck) > release.releasedOn
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: release.value,
    display: people(release.value),
    period: now,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `New Jersey residents who received SNAP benefits during ${now}, with ${months} compared with ${same} from one administrative issuance series.`,
    insight: `In ${now}, ${people(release.value)} people received NJ SNAP benefits, ${difference === 0 ? "the same number as" : `${people(Math.abs(difference))} ${difference < 0 ? "fewer" : "more"} (${change}) than`} in ${before}.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    chartTitle: `Year-over-year change in NJ SNAP participation, ${months}`,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    comparisonsPublic: [
      {
        label: `${before} participants`,
        value: `${people(last.before!)} people`,
        detail: "Same calendar month a year before",
        period: before,
        kind: "historical",
        sourceUrl,
      },
      {
        label: `${now} year-over-year change`,
        value: `${signed(difference)} people (${change})`,
        detail: "People who received SNAP issuances, not households",
        period: `${before}–${now}`,
        kind: "difference",
        sourceUrl,
      },
    ],
    snapYearOverYear: {
      ...base.snapYearOverYear,
      source,
      period: `${months} versus ${same}`,
      rows: rows.map((row) => ({
        month: shortMonth(row.date),
        date: row.date,
        [`persons${prior}`]: row.before,
        [`persons${year}`]: row.now,
        difference: row.difference,
        percentChange: row.percentChange,
      })),
    },
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  // The release's own next date comes first. Its report covers the month after this one.
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string; date: string }) => {
    if (row.dataset !== "snap") return [row];
    if (release.nextReleaseOn)
      return [
        {
          ...row,
          date: release.nextReleaseOn,
          label: `${monthName(shiftMonth(last.date, 1))} SNAP program statistics`,
          type: "confirmed",
          publicLabel: "New Jersey SNAP participation",
        },
      ];
    return row.date > release.releasedOn ? [row] : [];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${now}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">People receiving NJ SNAP<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { ink: string; secondary: string; grid: string; highlight: string; data: string };
/** The built embed already holds the resolved design tokens. Its last month has the highlight color. */
function builtPalette(shell: string): Palette {
  const wide = /<svg class="snap-yoy-svg"[\s\S]*?<\/svg>/.exec(shell)![0];
  const colors = (tag: string, name: string) =>
    [...wide.matchAll(new RegExp(`<${tag} [^>]*${name}="([^"]+)"`, "g"))].map((match) => match[1]);
  const text = colors("text", "fill"),
    bars = colors("rect", "fill"),
    lines = colors("line", "stroke");
  return { secondary: text[0], ink: text.at(-2)!, grid: lines[1], highlight: bars.at(-1)!, data: bars[0] };
}
const fixed = (value: number) => value.toFixed(1);
const text = (x: number, y: number, value: string, size: number, weight: number, anchor: string, fill: string) =>
  `<text x="${fixed(x)}" y="${fixed(y)}" fill="${fill}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${value}</text>`;
const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, width: number) =>
  `<line x1="${fixed(x1)}" y1="${fixed(y1)}" x2="${fixed(x2)}" y2="${fixed(y2)}" stroke="${stroke}" stroke-width="${width}" />`;
const bar = (x: number, y: number, width: number, height: number, fill: string) =>
  `<rect x="${fixed(x)}" y="${fixed(y)}" width="${fixed(width)}" height="${fixed(height)}" fill="${fill}" />`;
function scaleOf(rows: Pair[]) {
  const values = rows.flatMap((row) => (row.percentChange === null ? [] : [row.percentChange])),
    low = Math.min(0, ...values),
    high = Math.max(0, ...values);
  const step = [2, 4, 5, 10, 20].find(
    (size) => Math.ceil((high * 1.06) / size) + Math.ceil((-low * 1.06) / size) <= 6,
  )!;
  const top = Math.ceil((high * 1.06) / step) * step,
    bottom = Math.floor((low * 1.06) / step) * step || (top ? 0 : -step);
  return { top, bottom, ticks: Array.from({ length: (top - bottom) / step + 1 }, (_, index) => top - index * step) };
}
/** The wide and the phone drawing of snapChartSVG in the reader, side by side; a test holds them equal. */
function charts(rows: Pair[], source: string, color: Palette): string {
  const { last, year, prior, now, before, months, missing } = span(rows),
    scale = scaleOf(rows);
  const change = `${signed(last.difference!)} (${signedPercent(last.percentChange!)})`;
  const tip = (row: Pair) =>
    `${shortMonth(row.date)} ${year} vs. ${shortMonth(row.date)} ${prior}: ${row.difference === null ? "not reported" : `${percent(row.percentChange)}; ${people(row.now!)} vs. ${people(row.before!)} participants`}`;
  const lower = rows.length > 1 && rows.every((row) => row.difference !== null && row.difference < 0);
  const description = `${lower ? `NJ SNAP participants were lower than the same month in ${prior} in each month January through ${now}.` : `NJ SNAP participants compared with the same month in ${prior}, ${months}.`} Percent differences: ${rows.map((row) => `${shortMonth(row.date)}: ${row.difference === null ? "not reported" : percent(row.percentChange).replaceAll("%", " percent")}`).join(", ")}. ${now}: ${people(last.now!)} people; ${before}: ${people(last.before!)}; change ${change}. Zero means no change from the same month in ${prior}.${missing} All values come from ${source}.`;
  const svg = (className: string, id: string, width: number, height: number, marks: string) =>
    `<svg class="${className}" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">NJ SNAP participants: year-over-year percent change, ${months}</title><desc id="${id}-desc">${hubEscape(description)}</desc>${marks}</svg>`;
  const label = (row: Pair) => (row.difference === null ? "No data" : percent(row.percentChange));
  const fill = (row: Pair) => (row === last ? color.highlight : color.data);
  const axis = (tick: number): [string, number] => (tick === 0 ? [color.highlight, 2.5] : [color.grid, 1]);

  const y = (value: number) => 51 + ((scale.top - value) / (scale.top - scale.bottom)) * (325 - 51),
    slot = (899 - 105) / rows.length,
    width = Math.min(73, slot * 0.6);
  let wide = "";
  for (const tick of scale.ticks)
    wide +=
      line(105, y(tick), 899, y(tick), ...axis(tick)) +
      text(93, y(tick) + 6, `${tick}%`, 17, 500, "end", color.secondary);
  for (const [index, row] of rows.entries()) {
    const value = row.percentChange ?? 0,
      center = 105 + slot * (index + 0.5);
    wide +=
      `<g><title>${tip(row)}</title>${bar(center - width / 2, Math.min(y(0), y(value)), width, Math.abs(y(value) - y(0)), fill(row))}</g>` +
      text(center, value < 0 ? Math.min(y(value) + 23, 340) : y(value) - 9, label(row), 17, 750, "middle", color.ink) +
      text(center, 359, shortMonth(row.date), 19, 600, "middle", color.secondary);
  }

  const x = (value: number) => 46 + ((value - scale.bottom) / (scale.top - scale.bottom)) * (336 - 46),
    end = 8 + rows.length * 30;
  let phone = "";
  for (const tick of scale.ticks)
    phone +=
      line(x(tick), 8, x(tick), end, ...axis(tick)) +
      text(x(tick), end + 20, `${tick}%`, 16, 500, "middle", color.secondary);
  for (const [index, row] of rows.entries()) {
    const value = row.percentChange ?? 0,
      top = 8 + index * 30;
    phone +=
      `<g><title>${tip(row)}</title>${bar(Math.min(x(0), x(value)), top + 6, Math.abs(x(value) - x(0)), 18, fill(row))}</g>` +
      text(0, top + 21, shortMonth(row.date), 17, 600, "start", color.secondary) +
      text(400, top + 21, label(row), 16, 750, "end", color.ink);
  }
  return (
    svg("snap-yoy-svg", "snap-yoy-embed", 970, 405, wide) +
    svg("hub-phone-svg", "snap-yoy-embed-phone", 400, end + 28, phone)
  );
}
/** Put one Hub record into the built embed document for the same view. */
export function hubSnapEmbed(shell: string, metric: HubSnapMetric, view: "chart" | "number"): string {
  const { snapPolicyContext: policy, source, sourceUrl } = metric;
  const year = Number(metric.period.slice(-4));
  const rows = metric.snapYearOverYear.rows.map(
    (row) => ({ ...row, before: row[`persons${year - 1}`], now: row[`persons${year}`] }) as unknown as Pair,
  );
  const { last, prior, now, before, months, same, missing } = span(rows);
  const out = (url: string, label: string) =>
    `<a href="${hubEscape(url)}" target="_blank" rel="noopener noreferrer">${label}<span class="sr-only"> (opens in new tab)</span></a>`;
  const count = (value: number | null) => (value === null ? "Not reported" : people(value));
  const body =
    view === "number"
      ? `<p>${now}: ${people(metric.value)} participating people.</p>`
      : `<section class="history-block v7-history snap-yoy" data-snap-instance="embed">
     <div class="snap-yoy-heading"><strong class="snap-yoy-change">${signed(last.difference!)} people</strong><span>${now} compared with ${before} · ${signedPercent(last.percentChange!)}</span><p>${people(last.now!)} people in ${now}; ${people(last.before!)} in ${before}.</p></div>
     <div class="history-block__head"><p class="history-block__title">Year-over-year change in NJ SNAP participation</p><p class="history-block__unit">${months} compared with ${same} · percent change in people</p></div>
     <div class="snap-yoy-plot">${charts(rows, source, builtPalette(shell))}</div>
     <p class="v7-reading">Each bar shows the difference from the same calendar month a year earlier; zero indicates no change.${missing} Source for every month: ${hubEscape(source)}.</p>
     <details class="snap-yoy-details" open><summary>View exact monthly participant counts</summary><div class="snap-table-scroll"><table class="snap-yoy-table"><caption>People receiving NJ SNAP issuances · matched ${prior} and ${year} months</caption><thead><tr><th scope="col">Month</th><th scope="col">${prior}<span class="hub-wide-word"> participants</span></th><th scope="col">${year}<span class="hub-wide-word"> participants</span></th><th scope="col">Change in people</th><th scope="col">Change (%)</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${shortMonth(row.date)}</th><td>${count(row.before)}</td><td>${count(row.now)}</td><td>${row.difference === null ? "Not reported" : signed(row.difference)}</td><td>${percent(row.percentChange)}</td></tr>`).join("")}</tbody></table></div></details>
     <section class="snap-policy-context" aria-label="Federal SNAP policy context">
   <h5>Federal SNAP policy changes</h5>
   <p>The law was enacted in July 2025. Different provisions took effect on different dates in New Jersey.</p>
   <ol>${policy.milestones.map((item) => `<li><time datetime="${hubEscape(item.date)}">${hubDateLabel(item.date)}</time> · <strong>${hubEscape(item.label)}</strong><span>${hubEscape(item.description)}</span></li>`).join("")}</ol>
   <p>These dates are context, not evidence that any specific decline in participation was caused by a particular provision. The DFD monthly totals cannot establish individual causes. ${out(policy.url, "Official NJ DFD policy timeline")}.</p>
   </section>
     <details class="v7-source-notes"><summary>Reporting definition and limitations</summary><p>${hubEscape(metric.methodNote)}</p><p>${out(sourceUrl, hubEscape(source))}</p></details>
   </section>`;
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p>${metric.period}</p>${body}<footer><p>SNAP data source: <a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>.</p><p>Policy background: <a href="${hubEscape(policy.url)}">NJ DFD Federal Changes to SNAP</a>. Policy dates are not attributed as causes of a particular data point.</p><p>Source checked: ${metric.checked}. Published on NJ PBS${hubCredit(metric)}. Latest published figure.</p></footer><footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · ${out("https://njpbs.org/data-hub/", "NJ PBS Data Hub")}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

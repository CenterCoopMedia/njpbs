import type { DatasetPublicProjection } from "./data-figure.ts";
import type { DatasetRelease } from "./datasets.ts";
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
import { areMonthsInARow, isFullMonth, monthName, shiftMonth } from "./data-hub-months.ts";
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

/** The FamilyCare figure reads the monthly enrollment since a January and the newest month by eligibility. */
type FamilyCareRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "adjustment" | "points" | "comparators" | "source" | "breakdowns"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The state gives this series no identifier, so the Data Hub names it. */
export const HUB_FAMILYCARE_SERIES = "NJDMAHS-FAMILYCARE-ENROLLMENT";
export const HUB_FAMILYCARE_SOURCE = "https://www.nj.gov/humanservices/";
/** The state's own category names. The figure adds the first three together. */
export const HUB_FAMILYCARE_CATEGORIES = ["Aged", "Blind", "Disabled", "Non-ABD Children", "Non-ABD Adults"];
const LARGEST_ENROLLMENT = 4_000_000;
/** A larger change is more likely a wrong unit or a wrong month, and its label does not fit beside the chart. */
const LARGEST_CHANGE = 25;

interface Month {
  /** YYYY-MM */
  date: string;
  total: number;
  changeFromJanuary: number;
  sourceUrl: string;
}
export interface HubFamilyCareMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  description: string;
  source: string;
  sourceUrl: string;
  scheduleUrl: string;
  methodNote: string;
  monthlyEnrollment: Month[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubFamilyCare(release: FamilyCareRelease): boolean {
  return (
    release.source.seriesId === HUB_FAMILYCARE_SERIES &&
    release.unit === "people" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
/** The chart starts in January. In January and February it starts a year earlier, so that it has a line to draw. */
const firstMonth = (last: string) => `${Number(last.slice(0, 4)) - (Number(last.slice(5)) < 3 ? 1 : 0)}-01`;
const isCount = (value: number | null): value is number => Number.isSafeInteger(value) && value! > 0;
function months(release: FamilyCareRelease): Month[] | string {
  const last = release.period.end.slice(0, 7);
  // A field path before the colon marks that field in Boardwalk.
  if (!isFullMonth(release.period, last))
    return "period: The Data Hub FamilyCare figure needs a period of one full calendar month, the newest month.";
  if (release.adjustment !== "not_seasonally_adjusted")
    return "adjustment: The Data Hub FamilyCare figure needs counts that are not seasonally adjusted.";
  if (!release.source.url.startsWith(HUB_FAMILYCARE_SOURCE))
    return `source.url: The Data Hub FamilyCare figure needs a page that starts with ${HUB_FAMILYCARE_SOURCE}.`;
  const first = firstMonth(last),
    points = release.points.filter((point) => point.period.slice(0, 7) >= first);
  if (
    !areMonthsInARow(release.points) ||
    points[0]?.period.slice(0, 7) !== first ||
    points.at(-1)!.period.slice(0, 7) !== last ||
    !points.every((point) => isCount(point.value) && point.value <= LARGEST_ENROLLMENT)
  )
    return `points: The Data Hub FamilyCare figure needs the number of people for each month in a row, from ${monthName(first)} or earlier to the month of the period. Date each count the first of its month. Every month needs a whole number from 1 to ${people(LARGEST_ENROLLMENT)}.`;
  if (points.at(-1)!.value !== release.value)
    return "value: The enrollment must equal the count of the last month in the observations.";
  const start = points[0].value!;
  if (points.some((point) => Math.abs(point.value! - start) > (start * LARGEST_CHANGE) / 100))
    return `points: A month differs from ${monthName(first)} by more than ${LARGEST_CHANGE}%. Check the unit and the months.`;
  const rows = hubCategories(release)?.rows ?? [];
  if (
    rows.length !== HUB_FAMILYCARE_CATEGORIES.length ||
    !HUB_FAMILYCARE_CATEGORIES.every((label) => rows.some((row) => row.label === label && isCount(row.value)))
  )
    return `breakdowns: The Data Hub FamilyCare figure needs the people in each eligibility category of the newest month. Use these 5 categories: ${HUB_FAMILYCARE_CATEGORIES.join(", ")}.`;
  if (rows.reduce((total, row) => total + row.value, 0) !== release.value)
    return "breakdowns: The eligibility categories must add up to the enrollment of the newest month.";
  if (release.comparators.length)
    return "comparators: The Data Hub FamilyCare figure compares the newest month with earlier months, from the observations. It shows no other comparison. Remove the comparisons.";
  return (
    hubReuseProblem(release.reuse) ??
    points.map(({ period, value }) => ({
      date: period.slice(0, 7),
      total: value!,
      changeFromJanuary: value! - start,
      sourceUrl: release.source.url,
    }))
  );
}
/** Staff message for a FamilyCare release the Hub cannot show, or null. */
export function hubFamilyCareProblem(release: FamilyCareRelease): string | null {
  const result = isHubFamilyCare(release) ? months(release) : null;
  return typeof result === "string" ? result : null;
}

const people = (value: number) => value.toLocaleString("en-US");
const signed = (value: number) => (value > 0 ? "+" : value < 0 ? "−" : "") + people(Math.abs(value));
/** A small loss must not read as minus zero. */
const percent = (value: number, digits: number) => `${value.toFixed(digits).replace(/^-(0\.0+)$/, "$1")}%`;
const signedPercent = (value: number, digits: number) => {
  const text = percent(value, digits);
  return text.startsWith("-") ? text.replace("-", "−") : /^0\.0+%$/.test(text) ? text : `+${text}`;
};
const COUNTS = "three four five six seven eight nine ten eleven twelve thirteen fourteen".split(" ");
/** The words for the months from the January baseline to the newest month. The reader has the same words. */
function span(rows: Month[]) {
  const first = rows[0],
    last = rows.at(-1)!,
    before = rows.at(-2)!,
    year = last.date.slice(0, 4),
    baseYear = first.date.slice(0, 4),
    cross = year !== baseYear,
    now = monthName(last.date, "long", false);
  return {
    first,
    last,
    before,
    year,
    baseYear,
    cross,
    now,
    current: monthName(last.date),
    prior: monthName(before.date),
    base: cross ? monthName(first.date) : "January",
    nowShort: cross ? monthName(last.date) : now,
    range: cross ? `January ${baseYear}–${now} ${year}` : `January–${now} ${year}`,
    change: last.changeFromJanuary,
    month: last.total - before.total,
    count: COUNTS[rows.length - 3],
  };
}

/** Replace the compiled FamilyCare record and its row in the table for browsers without JavaScript. */
export function applyHubFamilyCare(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const rows = months(release);
  if (typeof rows === "string") throw new Error(rows);
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "familycare");
  const { nextCheck, nextReleaseLabel, ...built } = seed.metrics[index];
  const { first, last, before, baseYear, base, now, nowShort, current, prior, change, month, range } = span(rows);
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const moved = (value: number) => `${people(Math.abs(value))} ${value < 0 ? "lower" : "higher"} than`;
  const metric: HubFamilyCareMetric = {
    ...built,
    // The release names its categories and their source. The compiled ones belong to the compiled month.
    octoberEligibilityCategories: undefined,
    categorySourceUrl: undefined,
    // The compiled date holds until the source publishes again.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(nextCheck) > release.releasedOn
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: release.value,
    display: people(release.value),
    period: current,
    released: release.releasedOn,
    checked: release.verifiedOn,
    insight: `NJ FamilyCare enrollment ${change === 0 ? `was the same in ${current} as in January ${baseYear}` : `${change < 0 ? "declined" : "rose"} by ${people(Math.abs(change))} (${percent((100 * Math.abs(change)) / first.total, 1)}) from January ${baseYear} to ${current}`}; ${now} enrollment was ${month === 0 ? "the same as in" : moved(month)} ${monthName(before.date, "long", false)}.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    history: rows.map(({ date, total }) => ({ date, value: total, sourceUrl })),
    chartTitle: `Change in NJ FamilyCare enrollment since January ${baseYear}`,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    monthlyEnrollment: rows,
    eligibilityCategories: hubCategories(release)!.rows.map(({ label, value }) => ({ category: label, count: value })),
    comparisonsPublic: [
      {
        label: `January ${baseYear} enrollment`,
        value: `${people(first.total)} people`,
        detail: "Baseline for the monthly trend chart",
        period: `January ${baseYear}`,
        kind: "historical",
        sourceUrl,
      },
      {
        label: `Change since ${base}`,
        value: `${signed(change)} people (${signedPercent((100 * change) / first.total, 1)})`,
        detail: `${nowShort} minus ${base}; same monthly series`,
        period: range,
        kind: "difference",
        sourceUrl,
      },
      {
        label: `Change since ${monthName(before.date, "long", false)}`,
        value: `${signed(month)} people (${signedPercent((100 * month) / before.total, 2)})`,
        detail: `${now} minus ${monthName(before.date, "long", false)}; same monthly series`,
        period: `${prior}–${current}`,
        kind: "difference",
        sourceUrl,
      },
    ],
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  // The release's own next date comes first. Its report covers the month after this one.
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string; date: string }) => {
    if (row.dataset !== "familycare") return [row];
    if (!release.nextReleaseOn) return row.date > release.releasedOn ? [row] : [];
    const next = `${monthName(shiftMonth(last.date, 1))} NJ FamilyCare enrollment`;
    return [{ ...row, date: release.nextReleaseOn, label: next, type: "confirmed", publicLabel: next }];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${current}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">NJ FamilyCare enrollment<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { muted: string; grid: string; data: string; accent: string };
/** The built embed already holds the chart colors. Its last month has the accent color. */
function builtPalette(shell: string): Palette {
  const wide = /<svg class="familycare-svg"[\s\S]*?<\/svg>/.exec(shell)![0];
  return {
    muted: /<text [^>]*fill="([^"]+)"/.exec(wide)![1],
    grid: /<line [^>]*stroke="([^"]+)" stroke-width="1"/.exec(wide)![1],
    data: /<path [^>]*stroke="([^"]+)"/.exec(wide)![1],
    accent: /<circle [^>]*r="7" fill="([^"]+)"/.exec(wide)![1],
  };
}
function scaleOf(rows: Month[]) {
  const changes = rows.map((row) => row.changeFromJanuary),
    high = Math.max(...changes),
    low = Math.min(...changes);
  // Six tenths of a step below the lowest point leave room for the last value above the month names.
  const up = (step: number) => Math.ceil(high / step),
    down = (step: number) => Math.ceil(-low / step + 0.6);
  const step = [1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000].find(
    (size) => up(size) + down(size) <= 5,
  )!;
  return {
    high: (up(step) + 0.5) * step,
    low: -down(step) * step,
    ticks: Array.from({ length: up(step) + down(step) + 1 }, (_, index) => (index - down(step)) * step),
  };
}
const tickName = (tick: number) => (tick === 0 ? "0" : `${tick > 0 ? "+" : "−"}${Math.abs(tick / 1000)}k`);
/** The wide and the phone drawing of familyCareSVG in the reader; a test holds them equal. */
function chart(rows: Month[], phone: boolean, color: Palette): string {
  const W = phone ? 400 : 960,
    H = phone ? 310 : 370,
    right = phone ? 380 : 851,
    top = phone ? 20 : 42,
    bottom = phone ? 270 : 300;
  const { last, baseYear, base, nowShort, range, change, month, first } = span(rows),
    { high, low, ticks } = scaleOf(rows),
    // A phone chart starts further right when the axis has long names.
    left = phone ? 12 + 10 * Math.max(4, ...ticks.map((tick) => tickName(tick).length)) : 98;
  const y = (value: number) => top + ((high - value) / (high - low)) * (bottom - top),
    x = (index: number) => left + ((right - left) * index) / (rows.length - 1);
  const text = (tx: number, ty: number, value: string, size: number, weight: number, anchor: string, fill: string) =>
    `<text x="${tx}" y="${ty}" fill="${fill}" font-family="PBS Sans,Arial,sans-serif" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${value}</text>`;
  let marks = "";
  for (const tick of ticks) {
    const at = y(tick).toFixed(2);
    marks += `<line x1="${left}" y1="${at}" x2="${right}" y2="${at}" stroke="${tick === 0 ? color.accent : color.grid}" stroke-width="${tick === 0 ? 2.5 : 1}"/>`;
    marks += text(left - (phone ? 8 : 16), y(tick) + 6, tickName(tick), 17, 600, "end", color.muted);
  }
  const path = rows.map((row, index) => `${x(index).toFixed(2)} ${y(row.changeFromJanuary).toFixed(2)}`).join(" L");
  marks += `<path d="M${path}" stroke="${color.data}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
  for (const [index, row] of rows.entries()) {
    const from = (row.changeFromJanuary >= 0 ? "+" : "") + people(row.changeFromJanuary),
      name = monthName(row.date, "short", false);
    marks += `<circle cx="${x(index)}" cy="${y(row.changeFromJanuary)}" r="${row === last ? 7 : 4.5}" fill="${row === last ? color.accent : color.data}" stroke="white" stroke-width="2"><title>${name} ${row.date.slice(0, 4)}: ${people(row.total)} enrolled; ${from} vs. ${base}</title></circle>`;
    if (!phone || (rows.length - 1 - index) % 3 === 0)
      marks += text(x(index), bottom + (phone ? 28 : 32), name, 17, 520, "middle", color.muted);
  }
  // After a rise the line comes from below, so the phone label stands above the point.
  marks += phone
    ? text(right + 12, y(change) + (month > 0 ? -14 : 24), signed(change), 20, 800, "end", color.accent)
    : text(right + 10, y(change) + 8, signed(change), 23, 800, "start", color.accent);
  const id = `familycare-embed-trend${phone ? "-phone" : ""}`;
  const description = `${range} change in NJ FamilyCare enrolled people from the ${base} baseline, which was ${people(first.total)}. ${nowShort} is ${change === 0 ? "unchanged at" : `${change < 0 ? "down" : "up"} ${people(Math.abs(change))} to`} ${people(last.total)}. Baseline at zero change does not mean zero enrollment.`;
  return `<svg class="${phone ? "hub-phone-svg" : "familycare-svg"}" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">NJ FamilyCare net change since January ${baseYear}</title><desc id="${id}-desc">${description}</desc>${marks}</svg>`;
}

/** Put one Hub record into the built embed document for the same view. */
export function hubFamilyCareEmbed(shell: string, metric: HubFamilyCareMetric, view: "chart" | "number"): string {
  const rows = metric.monthlyEnrollment,
    source = hubEscape(metric.source);
  const out = (url: string, label: string) =>
    `<a href="${hubEscape(url)}" target="_blank" rel="noopener noreferrer">${label}<span class="sr-only"> (opens in new tab)</span></a>`;
  const trend = () => {
    const { first, before, year, baseYear, cross, now, prior, base, range, change, month, count } = span(rows),
      color = builtPalette(shell);
    return `<section class="history-block v7-history familycare-figure" data-familycare-instance="embed">
   <dl class="v9-numeric-deltas">
      <div><dt>Change since January ${baseYear}</dt><dd class="v9-number">${signed(change)}</dd><dd class="v9-explainer">${percent((100 * change) / first.total, 1)} from ${people(first.total)} people in ${base}.</dd></div>
      <div><dt>Change since ${prior}</dt><dd class="v9-number">${signed(month)}</dd><dd class="v9-explainer">${percent((100 * month) / before.total, 2)} from ${people(before.total)} people in ${monthName(before.date, "long", false)}.</dd></div>
   </dl>
   
   <div class="familycare-panel"><div class="familycare-chart"><p class="familycare-chart-title">How enrollment has changed ${cross ? `since January ${baseYear}` : `in ${year}`}</p><p class="familycare-chart-subtitle">${cross ? range : `January–${now}`} · net change from ${base}, people</p><div class="familycare-plot-scroll">${chart(rows, false, color)}${chart(rows, true, color)}</div><p class="familycare-interpretation">Each point measures the change in people enrolled since ${base}; zero is the ${base} baseline of ${people(first.total)}, not zero enrollment.</p><details class="familycare-values"><summary>View all ${count} monthly totals and changes</summary><div class="familycare-table-scroll"><table><caption>${cross ? "" : `${year} `}NJ FamilyCare monthly enrollment and change since ${base}</caption><thead><tr><th scope="col">Month</th><th scope="col">Enrolled</th><th scope="col">Change since ${base}</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${monthName(row.date, "short")}</th><td>${people(row.total)}</td><td>${signed(row.changeFromJanuary)}</td></tr>`).join("")}</tbody></table></div></details></div></div>
   <details class="v7-source-notes"><summary>Data source and limitations</summary><p>${hubEscape(metric.methodNote)}</p><p>${out(metric.sourceUrl, source)}</p><p>${out(metric.scheduleUrl, "All DMAHS monthly reports")}</p></details>
 </section>`;
  };
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="figure-value">${metric.display}</p><p>${metric.period}</p>${view === "chart" ? trend() : `<p>${hubEscape(metric.description)}</p>`}<footer><p>Source: ${out(metric.sourceUrl, source)}</p><p>${hubEscape(metric.methodNote)}</p><p>Data checked ${metric.checked}. Latest published figure.</p><p>Published on NJ PBS${hubCredit(metric)}.</p></footer><footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · ${out("https://njpbs.org/data-hub/", "NJ PBS Data Hub")}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

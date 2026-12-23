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

/** The jobs figure reads a year of monthly changes, one payroll level and the change in each industry
 * from an approved dataset release. */
type JobsRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "adjustment" | "points" | "comparators" | "source" | "breakdown"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** BLS has one series for the payroll level and none for its monthly change, so the change has its own name. */
export const HUB_JOBS_SERIES = "NJDOL-NONFARM-JOBS-MONTHLY-CHANGE";
/** BLS CES: all New Jersey nonfarm employees, seasonally adjusted. */
export const HUB_JOBS_LEVEL_SERIES = "SMS34000000000000001";
export const HUB_JOBS_SOURCE = "https://www.nj.gov/labor/";
const YEAR = 12;

interface Industry {
  sector: string;
  change: number;
}
interface Jobs {
  /** Newest last. */
  changes: (number | null)[];
  date: string;
  level: JobsRelease["comparators"][number];
  industries: Industry[];
}
interface Comparison {
  label: string;
  value: string;
  detail: string;
  period: string;
  kind: string;
  sourceUrl: string;
}
export interface HubJobsMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  comparisonsPublic: Comparison[];
  industryBreakdown: Industry[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

const shift = (date: string, months: number) =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + months, 1)).toISOString().slice(0, 7);
const lastDay = (date: string) =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10);
const fullMonth = (period: DatasetRelease["period"], date: string) =>
  period.start === `${date}-01` && period.end === lastDay(date);
/** The survey publishes whole hundreds. This also catches a source file that counts in thousands. */
const isCount = (value: number) => Number.isInteger(value / 100);

export function isHubJobs(release: JobsRelease): boolean {
  return (
    release.source.seriesId === HUB_JOBS_SERIES &&
    release.unit === "jobs" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
function jobs(release: JobsRelease): Jobs | string {
  const date = release.period.start.slice(0, 7);
  // A field path before the colon marks that field in Boardwalk.
  if (!/^\d{4}-\d{2}$/.test(date) || !fullMonth(release.period, date))
    return "period.start: The Data Hub jobs figure needs a reporting period of one calendar month.";
  if (release.adjustment !== "seasonally_adjusted")
    return "adjustment: The Data Hub jobs figure needs the seasonally adjusted series.";
  if (!release.source.url.startsWith(HUB_JOBS_SOURCE))
    return `source.url: The Data Hub jobs figure needs a page that starts with ${HUB_JOBS_SOURCE}.`;
  const { points } = release;
  if (
    points.length < YEAR ||
    points.some(
      (point, index) =>
        !point.period.endsWith("-01") ||
        (index > 0 && point.period.slice(0, 7) !== shift(points[index - 1].period, 1)) ||
        (point.value !== null && !isCount(point.value)),
    )
  )
    return `points: The Data Hub jobs figure needs the monthly change for ${YEAR} months or more in a row, each dated the first of its month. Give a missing month no value and a reason. Each change is a number of jobs in whole hundreds.`;
  const latest = points.at(-1)!;
  if (latest.period.slice(0, 7) !== date || latest.value !== release.value)
    return "value: The jobs change must equal the newest observation, and that observation must be for the reporting month.";
  const levels = release.comparators.filter(
    (item) =>
      item.geography.level === "state" &&
      item.geography.code === "NJ" &&
      fullMonth(item.period, date) &&
      item.adjustment === "seasonally_adjusted" &&
      item.source.seriesId === HUB_JOBS_LEVEL_SERIES &&
      item.source.url.startsWith(HUB_JOBS_SOURCE) &&
      isCount(item.value) &&
      // New Jersey has millions of payroll jobs. A smaller number is a level in thousands or a change.
      item.value >= 1_000_000,
  );
  if (levels.length !== 1)
    return `comparators: The Data Hub jobs figure needs one seasonally adjusted New Jersey payroll level for the same month, as a full number of jobs, with the source series ${HUB_JOBS_LEVEL_SERIES} and a source address that starts with ${HUB_JOBS_SOURCE}.`;
  const rows = release.breakdown?.rows ?? [];
  if (rows.length < 2 || rows.some((row) => !isCount(row.value)))
    return "breakdown: The Data Hub jobs figure needs the monthly change in each major industry as categories. Each change is a number of jobs in whole hundreds.";
  // Each number is rounded to a hundred, so an honest set can miss the statewide change by a little.
  const sum = rows.reduce((total, row) => total + row.value, 0),
    allowed = 50 * (rows.length + 1);
  if (Math.abs(sum - release.value) > allowed)
    return `breakdown: The industry changes add up to ${signedJobs(sum)}, and the statewide change is ${signedJobs(release.value)}. Rounding explains a difference of ${allowed} or less. Check for a missing industry or a wrong sign.`;
  return (
    hubReuseProblem(release.reuse) ?? {
      changes: points.map((point) => point.value),
      date,
      level: levels[0],
      industries: rows
        .map((row) => ({ sector: row.label.trim(), change: row.value }))
        .sort((a, b) => b.change - a.change),
    }
  );
}
/** Staff message for a jobs release the Hub cannot show, or null. */
export function hubJobsProblem(release: JobsRelease): string | null {
  const result = isHubJobs(release) ? jobs(release) : null;
  return typeof result === "string" ? result : null;
}

const count = (value: number) => Math.abs(value).toLocaleString("en-US");
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${count(value)}`;
const signedJobs = (value: number) => `${signed(value)} jobs`;
const named = (date: string, month: "long" | "short" = "long", year = true) =>
  new Intl.DateTimeFormat("en-US", { month, ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }).format(
    new Date(`${date}-01T00:00:00Z`),
  );

/** One sentence for the largest gain and one for the largest loss. Industries that tie are all named or counted. */
function leaders(industries: Industry[]): string {
  const sentence = (edge: number, kind: "gain" | "loss") => {
    const tied = industries.filter((row) => row.change === edge).map((row) => row.sector);
    const who = tied.length > 2 ? `${tied.length} industries` : tied.join(" and ");
    return `${who} had the largest ${kind}${tied.length > 1 ? "s" : ""}: ${count(edge)} jobs${tied.length > 1 ? " each" : ""}.`;
  };
  const highest = industries[0].change,
    lowest = industries.at(-1)!.change;
  return (
    [...(highest > 0 ? [sentence(highest, "gain")] : []), ...(lowest < 0 ? [sentence(lowest, "loss")] : [])].join(
      " ",
    ) || "No industry gained or lost jobs."
  );
}

/** Replace the compiled jobs record, the featured finding and the row in the table for browsers without JavaScript. */
export function applyHubJobs(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const read = jobs(release);
  if (typeof read === "string") throw new Error(read);
  const { changes, date, level, industries } = read;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "industryjobs");
  const { nextCheck, nextReleaseLabel, ...base } = seed.metrics[index];
  const now = release.value,
    month = named(date, "long", false),
    period = named(date),
    prior = shift(date, -1),
    yearAgo = shift(date, -YEAR),
    before = changes.at(-2)!,
    year = changes.slice(-YEAR);
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const moved = now === 0 ? "did not change" : `${now > 0 ? "rose" : "fell"} by ${count(now)} jobs`;
  const comparisons: Comparison[] = [
    ...(before === null
      ? []
      : [
          {
            label: `${named(prior, "long", false)} change`,
            value: signedJobs(before),
            detail: `${named(prior, "long", false)} level: ${count(level.value - now)} jobs`,
            period: named(prior),
            kind: "historical",
            sourceUrl,
          },
        ]),
    {
      label: `${month} payroll employment`,
      value: `${count(level.value)} jobs`,
      detail: "Seasonally adjusted total nonfarm jobs",
      period,
      kind: "context",
      sourceUrl: level.source.url,
    },
  ];
  // A missing month leaves the change over the year unknown.
  if (year.every((change) => change !== null)) {
    const change = year.reduce<number>((total, value) => total + value!, 0);
    comparisons.push({
      label: `Compared with ${named(yearAgo)}`,
      value: signedJobs(change),
      detail: `Matching seasonally adjusted ${month} payroll levels (${count(level.value - change)} in ${named(yearAgo)})`,
      period: `${named(yearAgo)} to ${period}`,
      kind: "historical",
      sourceUrl,
    });
  }
  const metric: HubJobsMetric = {
    ...base,
    // The compiled date holds until the source publishes again.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(nextCheck) > release.releasedOn
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: now,
    display: signedJobs(now),
    period: `${period} · seasonally adjusted monthly change`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `New Jersey nonfarm payroll employment ${moved} in ${month}. The table shows the change in ${industries.length} major industries.`,
    insight: `${leaders(industries)} Industry sectors are not occupations.`,
    source,
    sourceUrl,
    chartTitle: release.breakdown!.title,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    comparisonsPublic: comparisons,
    industryBreakdown: industries,
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const link = `<a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}`;
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${metric.period}</td><td>${link}${hubDownloads(metric)}</td></tr>`;
  // The industry with the largest change stands beside the statewide number.
  const largest = industries.reduce((a, b) => (Math.abs(b.change) > Math.abs(a.change) ? b : a));
  const number = (label: string, value: number) =>
    `<div><dt>${hubEscape(label)}</dt><dd>${signedJobs(value)}<span>${period} · seasonally adjusted</span></dd></div>`;
  const parts: [RegExp, string][] = [
    [
      /(<h2 id="featured-title">)[\s\S]*?(<\/h2>)/,
      `${month} payrolls ${now === 0 ? "did not change" : `${now > 0 ? "rose" : "declined"} by ${count(now)} jobs`}`,
    ],
    [
      /(<p class="featured-finding__lead">)[\s\S]*?(<\/p>)/,
      `New Jersey nonfarm payroll employment ${now === 0 ? `<strong>did not change in ${month}</strong>` : `${now > 0 ? "rose" : "fell"} by <strong>${count(now)} jobs in ${month}</strong>`}. ${hubEscape(leaders(industries))} These seasonally adjusted figures measure jobs by industry, not occupations. Later reports can revise them.`,
    ],
    [
      /(<dl class="featured-finding__numbers">)[\s\S]*?(<\/dl>)/,
      number("Statewide net change", now) + number(largest.sector, largest.change),
    ],
    [
      /(<article class="featured-finding"[\s\S]*?<p class="editorial-source">)[\s\S]*?(<\/p>)/,
      `<strong>Official data source:</strong> ${link}<br>Source released ${hubDateLabel(release.releasedOn)} · Figures checked ${hubDateLabel(release.verifiedOn)}.`,
    ],
  ];
  const page = hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Jobs gained and lost by industry<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
  return parts.reduce(
    (current, [pattern, text]) => hubSwap(current, pattern, (_all, open, close) => open + text + close),
    page,
  );
}

/** Same table as the reader's jobs figure; a test holds the two equal. */
function industryTable(metric: HubJobsMetric): string {
  const rows = metric.industryBreakdown,
    total = metric.value,
    adds = rows.reduce((sum, row) => sum + row.change, 0) === total,
    scale = Math.max(7200, ...rows.map((row) => Math.abs(row.change)));
  const body = rows
    .map(({ sector, change }) => {
      const bar = `<span style="width:${((Math.abs(change) / scale) * 100).toFixed(1)}%"></span>`;
      const tone = change > 0 ? " nj-industry-count--up" : change < 0 ? " nj-industry-count--down" : "";
      return `<tr><th scope="row">${hubEscape(sector)}</th><td class="nj-industry-count${tone}">${signed(change)}</td><td class="nj-industry-bar-cell"><div class="nj-job-axis" aria-hidden="true"><div class="nj-job-axis__half nj-job-axis__half--negative">${change < 0 ? bar : ""}</div><div class="nj-job-axis__half nj-job-axis__half--positive">${change > 0 ? bar : ""}</div></div></td></tr>`;
    })
    .join("");
  const [when] = metric.period.split(" · ");
  return `<p class="v10-table-note">${when} net change by <strong>industry</strong>, seasonally adjusted. This is an employer payroll survey, not an occupation-by-occupation breakdown.</p>
      <div class="v10-table-wrap"><table class="v10-reference-table nj-industry-table">
      <caption>${when.split(" ")[0]} jobs gained or lost by major industry (New Jersey)</caption>
      <thead><tr><th scope="col">Industry</th><th scope="col">Monthly jobs change</th><th scope="col" class="nj-industry-bar-heading">Direction &amp; relative size</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><th scope="row">Net change · all industries</th><td class="nj-industry-count">${signed(total)}</td><td>Across ${rows.length} reported sectors</td></tr></tfoot>
      </table></div><p class="v10-table-note">${adds ? "The sectors above sum to the official statewide net change." : "The sectors above are rounded separately, so they do not add up exactly to the official statewide net change."} Bars are proportional to each industry’s absolute month-to-month change, with zero at the center; counts are shown explicitly. The next monthly report may revise these preliminary values.</p>`;
}
/** Put one Hub record into the built embed document for the same view. */
export function hubJobsEmbed(shell: string, metric: HubJobsMetric, view: "chart" | "number"): string {
  const out = (url: string, label: string) =>
    `<a href="${hubEscape(url)}" target="_blank" rel="noopener noreferrer">${hubEscape(label)}<span class="sr-only"> (opens in new tab)</span></a>`;
  const summary =
    view === "number"
      ? ""
      : `<section class="v10-benchmarks" aria-label="${hubEscape(metric.title)} comparisons"><h4>Useful comparisons</h4><dl>${metric.comparisonsPublic
          .map(
            (row) =>
              `<div class="v10-benchmark"><dt>${out(row.sourceUrl, row.label)}</dt><dd>${row.value}</dd><dd class="v10-benchmark__detail">${row.detail} · ${row.period}</dd></div>`,
          )
          .join("")}</dl>${industryTable(metric)}</section>`;
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="value">${metric.display}</p><p class="period">${metric.period}</p>${summary}<footer><p><strong>Source:</strong> ${out(metric.sourceUrl, metric.source)}</p><p class="method">${hubEscape(metric.methodNote)}</p><p>Published on NJ PBS${hubCredit(metric)}. Latest published figure.</p></footer><footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · ${out("https://njpbs.org/data-hub/", "NJ PBS Data Hub")}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

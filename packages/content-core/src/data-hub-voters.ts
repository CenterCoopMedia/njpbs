import type { DatasetPublicProjection } from "./data-figure.ts";
import type { DatasetRelease } from "./datasets.ts";
import {
  connectedHubGuidance,
  HUB_SOURCE_DATA,
  hubCredit,
  hubDownloads,
  hubEscape,
  hubPublished,
  hubReuseProblem,
  hubSwap,
  type HubPublished,
} from "./data-hub-electricity.ts";
import { hubTextEmbed, type HubTextComparison } from "./data-hub-text-embed.ts";
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

/** The voter figure reads three dated reports, each with the 21 counties. */
type VoterRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "points" | "comparators" | "source" | "breakdowns"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The state gives this series no identifier, so the Data Hub names it. */
export const HUB_VOTERS_SERIES = "NJDOS-REGISTERED-VOTERS";
export const HUB_COUNTIES = [
  "Atlantic",
  "Bergen",
  "Burlington",
  "Camden",
  "Cape May",
  "Cumberland",
  "Essex",
  "Gloucester",
  "Hudson",
  "Hunterdon",
  "Mercer",
  "Middlesex",
  "Monmouth",
  "Morris",
  "Ocean",
  "Passaic",
  "Salem",
  "Somerset",
  "Sussex",
  "Union",
  "Warren",
];
const SOURCE = "https://www.nj.gov/state/elections/";
const LOWEST_TOTAL = 3_000_000;
const HIGHEST_TOTAL = 12_000_000;
/** The largest change of the state or of a county between two reports. */
const LARGEST_CHANGE = 0.25;

interface Report {
  /** The report month, such as 2026-12. The reader finds each report by this key. */
  key: string;
  date: string;
  value: number;
  url: string;
  counties: number[];
}
interface CountyData {
  metricId: string;
  periods: string[];
  periodLabels: Record<string, string>;
  statewideTotals: Record<string, number>;
  sources: Record<string, string>;
  rows: ({ county: string } & Record<string, number | string>)[];
  [field: string]: unknown;
}
export interface HubVotersMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  comparisonsPublic: HubTextComparison[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubVoters(release: VoterRelease): boolean {
  return (
    release.source.seriesId === HUB_VOTERS_SERIES &&
    release.unit === "people" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
const MONTHS = "January February March April May June July August September October November December".split(" ");
const SHORT_MONTHS = "Jan. Feb. March April May June July Aug. Sept. Oct. Nov. Dec.".split(" ");
const dated = (date: string, months: string[], withYear = true) => {
  const [year, month, day] = date.split("-").map(Number);
  return `${months[month - 1]} ${day}${withYear ? `, ${year}` : ""}`;
};
/** The title of the county list for one report. */
export const hubVoterListTitle = (date: string): string => dated(date, MONTHS);
const monthNumber = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
const isCount = (value: number) => Number.isSafeInteger(value) && value > 0;
const tooFar = (now: number, before: number) => Math.abs(now - before) > before * LARGEST_CHANGE;

/** The dates of the year before, the report before and this report, or the problem with them. */
function reportDates({ period, points }: VoterRelease): string[] | string {
  const now = period.end;
  // A field path before the colon marks that field in Boardwalk.
  if (period.start !== now)
    return "period: The Data Hub voter registration needs the date of one report as the start and the end of the period.";
  const dates = points.map((point) => point.period),
    [year, before, last] = dates.map(monthNumber);
  if (dates.length !== 3 || dates[2] !== now || last - year !== 12 || last - before < 1 || last - before > 3)
    return "points: The Data Hub voter registration needs three observations: the report of the same month a year before, the report before this one (1 to 3 months earlier), and this report. Date each one with the date of its report.";
  return dates;
}
function reports(release: VoterRelease): Report[] | string {
  const dates = reportDates(release);
  if (typeof dates === "string") return dates;
  const totals = release.points.map((point) => point.value ?? 0);
  if (totals.some((value) => !isCount(value) || value < LOWEST_TOTAL || value > HIGHEST_TOTAL))
    return "points: Each statewide total is a whole number of voters from 3 million to 12 million.";
  if (totals[2] !== release.value) return "value: The number of voters must equal the newest observation.";
  if (totals.some((value) => tooFar(release.value, value)))
    return "points: The statewide total changed by more than 25% between two reports. Check that all three reports count the same voters.";
  const earlier = dates
    .slice(0, 2)
    .map((date, index) =>
      release.comparators.find(
        ({ period, geography, value }) =>
          period.start === date &&
          period.end === date &&
          geography.level === "state" &&
          geography.code === "NJ" &&
          value === totals[index],
      ),
    );
  if (release.comparators.length !== 2 || !earlier[0] || !earlier[1])
    return "comparators: The Data Hub voter registration needs two comparisons, the two earlier reports for New Jersey. Each one has the date and the total of its observation, and the address of its report.";
  const urls = [earlier[0].source.url, earlier[1].source.url, release.source.url];
  if (!release.source.url.startsWith(SOURCE))
    return `source.url: The Data Hub voter registration needs a report that starts with ${SOURCE}.`;
  if (urls.some((url) => !url.startsWith(SOURCE)) || new Set(urls).size !== 3)
    return `comparators: Each earlier report needs its own address that starts with ${SOURCE}.`;
  const lists = dates.map((date) => release.breakdowns?.find((list) => list.title === hubVoterListTitle(date))?.rows);
  if (release.breakdowns?.length !== 3 || lists.some((rows) => !rows))
    return `breakdowns: The Data Hub voter registration needs three lists of counties. Use the date of each report as the title: ${dates.map(hubVoterListTitle).join("; ")}.`;
  const result: Report[] = [];
  for (const [index, date] of dates.entries()) {
    const rows = lists[index]!,
      title = hubVoterListTitle(date),
      counties = HUB_COUNTIES.map((county) => rows.find((row) => row.label === county)?.value ?? 0);
    if (rows.length !== HUB_COUNTIES.length || !counties.every(isCount))
      return `breakdowns: The list ${title} needs a whole number of voters above 0 for each of the ${HUB_COUNTIES.length} counties, with the county name only, such as Cape May.`;
    if (counties.reduce((sum, value) => sum + value, 0) !== totals[index])
      return `breakdowns: The counties of ${title} must add up to the statewide total of that report.`;
    result.push({ key: date.slice(0, 7), date, value: totals[index], url: urls[index], counties });
  }
  const moved = HUB_COUNTIES.find((_, county) =>
    result.some((report) => tooFar(result[2].counties[county], report.counties[county])),
  );
  if (moved)
    return `breakdowns: The number of voters in ${moved} changed by more than 25% between two reports. Check the county rows.`;
  return hubReuseProblem(release.reuse) ?? result;
}
/** Staff message for a voter release the Hub cannot show, or null. */
export function hubVotersProblem(release: VoterRelease): string | null {
  const result = isHubVoters(release) ? reports(release) : null;
  return typeof result === "string" ? result : null;
}

const count = (value: number) => value.toLocaleString("en-US");
const sign = (value: number) => (value > 0 ? "+" : value < 0 ? "−" : "");
/** v9Signed in the reader, as the change in percent of the earlier count. */
const change = (now: number, before: number) =>
  `${sign(now - before)}${Math.abs(((now - before) / before) * 100).toFixed(2)}%`;

/** Replace the compiled voter record, its county table and its row in the table for browsers without JavaScript. */
export function applyHubVoters(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const list = reports(release);
  if (typeof list === "string") throw new Error(list);
  const [year, before, now] = list;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "voterregistration");
  const { nextCheck, nextReleaseLabel, ...built } = seed.metrics[index];
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  // The compiled check is for the report after the compiled one.
  const planned = now.key === built.history.at(-1).date && nextCheck > release.releasedOn;
  const compared = (report: Report): HubTextComparison => {
    const difference = now.value - report.value;
    return {
      label: `Compared with ${dated(report.date, SHORT_MONTHS)}`,
      value: difference === 0 ? "No change" : change(now.value, report.value),
      detail:
        difference === 0
          ? "The same number of registered voters"
          : `${sign(difference)}${count(Math.abs(difference))} registered voter${Math.abs(difference) === 1 ? "" : "s"}`,
      period: `${dated(report.date, SHORT_MONTHS, report.date.slice(0, 4) !== now.date.slice(0, 4))}–${dated(now.date, SHORT_MONTHS)}`,
      kind: "historical",
      sourceUrl: null,
    };
  };
  const metric: HubVotersMetric = {
    ...built,
    coverage: { ...built.coverage, periods: list.map((report) => report.key) },
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : planned
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: now.value,
    display: count(now.value),
    period: `${hubVoterListTitle(now.date)} snapshot`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `Active registered voters statewide as of ${hubVoterListTitle(now.date)}, compared with ${hubVoterListTitle(year.date)} and the ${hubVoterListTitle(before.date)} report.`,
    insight: `Current registration counts are snapshots of the voter rolls—not votes cast or turnout. Exact changes since ${dated(year.date, SHORT_MONTHS)} and since the ${dated(before.date, SHORT_MONTHS)} report appear below.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    history: list.map((report) => ({ date: report.key, value: report.value, sourceUrl: report.url })),
    chartTitle: "Changes in voter registrations",
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    comparisonsPublic: [compared(year), compared(before)],
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  const byReport = <Value>(value: (report: Report) => Value) =>
    Object.fromEntries(list.map((report) => [report.key, value(report)]));
  seed.geographicDatasets = seed.geographicDatasets.map((data: CountyData): CountyData => {
    if (data.metricId !== "voterregistration") return data;
    return {
      ...data,
      checked: release.verifiedOn,
      periods: list.map((report) => report.key),
      periodLabels: byReport((report) => dated(report.date, SHORT_MONTHS)),
      statewideTotals: byReport((report) => report.value),
      sources: byReport((report) => report.url),
      // A release holds no party counts, and the compiled checks are about the compiled reports.
      partyLabels: undefined,
      partyTotals: undefined,
      validation: undefined,
      rows: HUB_COUNTIES.map((county, place) => ({
        county,
        ...byReport((report) => report.counties[place]),
        changeMonth: now.counties[place] - before.counties[place],
        changeYear: now.counties[place] - year.counties[place],
      })),
    };
  });
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string }) => {
    if (row.dataset !== "voterregistration") return [row];
    if (!release.nextReleaseOn) return planned ? [row] : [];
    const next = "Voter registration by county";
    return [{ ...row, date: release.nextReleaseOn, label: next, type: "confirmed", publicLabel: next }];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Registered voters<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

/** countyExplorerHTML in the reader; a test holds them equal. */
function countyTable({ periods, periodLabels, statewideTotals: totals, sources, rows }: CountyData): string {
  const [year, before, now] = periods,
    [yearLabel, beforeLabel, nowLabel] = periods.map((key) => periodLabels[key]);
  const cells = (values: Record<string, number | string>) =>
    `<td>${count(Number(values[now]))}</td><td>${change(Number(values[now]), Number(values[year]))}</td><td>${count(Number(values[year]))}</td><td>${count(Number(values[before]))}</td>`;
  const links = periods
    .map(
      (key) =>
        `<a href="${hubEscape(sources[key])}" target="_blank" rel="noopener noreferrer">${periodLabels[key]} report<span class="sr-only"> (opens in new tab)</span></a>`,
    )
    .join(" · ");
  return `<section class="county-explorer v10-county" aria-labelledby="county-voter-heading">
      <h4 id="county-voter-heading">All 21 New Jersey counties</h4>
      <p>County totals come from the official reports dated ${yearLabel}, ${beforeLabel} and ${nowLabel}. Every county is represented and each report's roster reconciles to the published statewide total. These are registrations, not voter turnout.</p>
      <div class="county-explorer__table-wrapper"><table class="county-explorer__table"><caption>Registered voters by county; ${nowLabel} versus ${yearLabel}</caption><thead><tr><th scope="col">County</th><th scope="col">${nowLabel}</th><th scope="col">Year-over-year</th><th scope="col">${yearLabel}</th><th scope="col">${beforeLabel}</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${row.county}</th>${cells(row)}</tr>`).join("")}</tbody><tfoot><tr><th scope="row">New Jersey total</th>${cells(totals)}</tr></tfoot></table></div>
      <p class="county-explorer__sources">Official source reports: ${links}. No unverified municipality-level figures are included.</p>
    </section>`;
}

/** Put one Hub record and its counties into the built embed document for the same view. */
export function hubVotersEmbed(shell: string, hub: string, metric: HubVotersMetric, view: "chart" | "number"): string {
  const counties: CountyData = JSON.parse(HUB_SOURCE_DATA.exec(hub)![2]).geographicDatasets.find(
    (data: CountyData) => data.metricId === "voterregistration",
  );
  return hubTextEmbed(shell, metric, view, { heading: "What changed", extra: countyTable(counties) });
}

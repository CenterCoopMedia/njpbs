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

/** The property tax figure reads the average bill for the newest year and for selected years before it. */
type PropertyTaxRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "points" | "comparators" | "source"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The state gives this series no identifier, so the Data Hub names it. */
export const HUB_PROPERTY_TAX_SERIES = "NJDCA-AVERAGE-RESIDENTIAL-TAX-BILL";
export const HUB_PROPERTY_TAX_SOURCE = "https://www.nj.gov/dca/";
const SMALLEST_BILL = 1_000;
const LARGEST_BILL = 100_000;
/** A larger change is more likely a wrong year or a different measure. */
const LARGEST_CHANGE = 25;

interface Bill {
  year: number;
  value: number;
}
export interface HubPropertyTaxMetric {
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

export function isHubPropertyTax(release: PropertyTaxRelease): boolean {
  return (
    release.source.seriesId === HUB_PROPERTY_TAX_SERIES &&
    release.unit === "usd" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
const dollars = (value: number) => `$${value.toLocaleString("en-US")}`;
function bills(release: PropertyTaxRelease): Bill[] | string {
  const year = Number(release.period.start.slice(0, 4));
  // A field path before the colon marks that field in Boardwalk.
  if (release.period.start !== `${year}-01-01` || release.period.end !== `${year}-12-31`)
    return "period: The Data Hub property tax bill needs a period of one full calendar year, the newest tax year.";
  if (!release.source.url.startsWith(HUB_PROPERTY_TAX_SOURCE))
    return `source.url: The Data Hub property tax bill needs a page that starts with ${HUB_PROPERTY_TAX_SOURCE}.`;
  const list = release.points.map((point) => ({ year: Number(point.period.slice(0, 4)), value: point.value ?? 0 }));
  if (
    release.points.some((point) => !point.period.endsWith("-01-01")) ||
    list.some(
      (bill, index) =>
        !Number.isInteger(bill.value) ||
        bill.value < SMALLEST_BILL ||
        bill.value > LARGEST_BILL ||
        (index > 0 && bill.year <= list[index - 1].year),
    ) ||
    list.at(-1)?.year !== year ||
    list.at(-2)?.year !== year - 1
  )
    return `points: The Data Hub property tax bill needs the average bill for the year of the period and for the year before it. It can also have earlier years. Leave out a year without a bill. Date each bill January 1 of its year, oldest first. Each bill is in whole dollars, from ${dollars(SMALLEST_BILL)} to ${dollars(LARGEST_BILL)}.`;
  const now = list.at(-1)!,
    before = list.at(-2)!;
  if (now.value !== release.value) return "value: The average bill must equal the bill for the year of the period.";
  if (Math.abs(now.value - before.value) * 100 > before.value * LARGEST_CHANGE)
    return `points: The bills for ${before.year} and ${now.year} differ by more than ${LARGEST_CHANGE}%. Check the years and the measure.`;
  if (release.comparators.length)
    return "comparators: The Data Hub property tax bill compares the newest year with the year before, from the observations. It shows no other comparison. Remove the comparisons.";
  return hubReuseProblem(release.reuse) ?? list;
}
/** Staff message for a property tax release the Hub cannot show, or null. */
export function hubPropertyTaxProblem(release: PropertyTaxRelease): string | null {
  const result = isHubPropertyTax(release) ? bills(release) : null;
  return typeof result === "string" ? result : null;
}

/** Replace the compiled property tax record and its row in the table for browsers without JavaScript. */
export function applyHubPropertyTax(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const list = bills(release);
  if (typeof list === "string") throw new Error(list);
  const now = list.at(-1)!,
    before = list.at(-2)!,
    change = now.value - before.value,
    share = (100 * Math.abs(change)) / before.value,
    // A small change must not read as zero percent.
    percent = share < 0.05 ? "less than 0.1%" : `${share.toFixed(1)}%`,
    sign = change > 0 ? "+" : "−",
    signedPercent = share < 0.05 ? percent : sign + percent;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "propertytax");
  const { nextCheck, nextReleaseLabel, ...built } = seed.metrics[index];
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const metric: HubPropertyTaxMetric = {
    ...built,
    // The limit fits the compiled bills only.
    historyYAxisMax: undefined,
    // The compiled date holds until the source publishes again.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(nextCheck) > release.releasedOn
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: now.value,
    display: dollars(now.value),
    period: `Calendar year ${now.year}`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    insight: `The ${now.year} average bill was ${change === 0 ? `the same as in ${before.year}` : `${dollars(Math.abs(change))} (${percent}) ${change > 0 ? "higher" : "lower"} than in ${before.year}`}. There is no directly matched national average in this state source.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    points: [before, now].map((bill) => ({ label: String(bill.year), value: bill.value })),
    history: list.map((bill) => ({ date: String(bill.year), value: bill.value, sourceUrl })),
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    comparisonsPublic: [
      {
        label: `Statewide average in ${before.year}`,
        value: dollars(before.value),
        detail:
          change === 0
            ? `${now.year} was the same`
            : `${now.year} ${change > 0 ? "increased" : "decreased"} by ${dollars(Math.abs(change))} (${signedPercent})`,
        period: String(before.year),
        kind: "historical",
        sourceUrl: null,
      },
      {
        label: "Change in the annual bill",
        value: change === 0 ? "No change" : `${sign}${dollars(Math.abs(change))} (${signedPercent})`,
        detail: "Nominal dollars; not inflation adjusted",
        period: `${before.year} to ${now.year}`,
        kind: "difference",
        sourceUrl: null,
      },
    ],
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  // The release's own next date comes first. Its tables cover the year after this one.
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string; date: string }) => {
    if (row.dataset !== "propertytax") return [row];
    if (!release.nextReleaseOn) return row.date > release.releasedOn ? [row] : [];
    const next = `${now.year + 1} average property tax bill`;
    return [{ ...row, date: release.nextReleaseOn, label: next, type: "confirmed", publicLabel: next }];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Average property tax bill<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

/** Put one Hub record into the built embed document for the same view. */
export const hubPropertyTaxEmbed = (shell: string, metric: HubPropertyTaxMetric, view: "chart" | "number"): string =>
  hubTextEmbed(shell, metric, view);

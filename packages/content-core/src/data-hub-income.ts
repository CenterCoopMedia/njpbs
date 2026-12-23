import type { DatasetPublicProjection } from "./data-figure.ts";
import {
  CENSUS_NY,
  CENSUS_PA,
  CENSUS_US,
  censusCalendar,
  censusDiffers,
  censusEstimates,
  censusMarginNote,
  isNewJersey,
  type CensusEstimate,
  type CensusRelease,
} from "./data-hub-census.ts";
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
import type { HubTextComparison } from "./data-hub-text-embed.ts";
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

/** The Census Bureau numbers its variables by table. The Data Hub adds the survey and the state. */
export const HUB_INCOME_SERIES = "ACS1-B19013_001E-NJ";
const LOWEST_INCOME = 40_000;
const HIGHEST_INCOME = 300_000;
/** A larger margin is more likely an error for a statewide median. */
const LARGEST_MARGIN = 0.1;
/** A larger change is more likely another measure or another year's dollars. */
const LARGEST_CHANGE = 25;

export interface HubIncomeMetric {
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
  history: { date: string; value: number; moe: number }[];
  incomeNote: string;
  incomeGeographies: CensusEstimate[];
  comparisonsPublic: HubTextComparison[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

const dollars = (value: number) => `$${value.toLocaleString("en-US")}`;
export function isHubIncome(release: CensusRelease): boolean {
  return release.source.seriesId === HUB_INCOME_SERIES && release.unit === "usd" && isNewJersey(release);
}
function estimates(release: CensusRelease) {
  const result = censusEstimates(release, {
    name: "household income",
    yearBefore: true,
    places: [CENSUS_US, CENSUS_NY, CENSUS_PA],
    isEstimate: ({ value, marginOfError }) =>
      value !== null &&
      Number.isInteger(value) &&
      value >= LOWEST_INCOME &&
      value <= HIGHEST_INCOME &&
      marginOfError !== undefined &&
      Number.isInteger(marginOfError) &&
      marginOfError > 0 &&
      marginOfError <= value * LARGEST_MARGIN,
    limits: `Each estimate is in whole dollars of the survey year, from ${dollars(LOWEST_INCOME)} to ${dollars(HIGHEST_INCOME)}. Each margin is in whole dollars above 0, and ${LARGEST_MARGIN * 100}% of its estimate at most.`,
  });
  if (typeof result === "string") return result;
  const { year, rows } = result,
    before = result.before!;
  if (Math.abs(rows[0].value - before.value) * 100 > before.value * LARGEST_CHANGE)
    return `points: The estimates for ${year - 1} and ${year} differ by more than ${LARGEST_CHANGE}%. Check that both are in dollars of ${year}.`;
  return hubReuseProblem(release.reuse) ?? { year, rows, before };
}
/** Staff message for a household income release the Hub cannot show, or null. */
export function hubIncomeProblem(release: CensusRelease): string | null {
  const result = isHubIncome(release) ? estimates(release) : null;
  return typeof result === "string" ? result : null;
}

/** The words for one estimate beside another. */
function compare(now: CensusEstimate, other: CensusEstimate) {
  const difference = now.value - other.value,
    share = (100 * Math.abs(difference)) / other.value,
    // A small change must not read as zero percent.
    percent = share < 0.05 ? "less than 0.1%" : `${share.toFixed(1)}%`,
    sign = difference < 0 ? "−" : "+";
  return {
    difference,
    amount: dollars(Math.abs(difference)),
    percent,
    signed: `${sign}${dollars(Math.abs(difference))} (${share < 0.05 ? percent : sign + percent})`,
  };
}

/** Replace the compiled income record and its row in the table for browsers without JavaScript. */
export function applyHubIncome(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const result = estimates(release);
  if (typeof result === "string") throw new Error(result);
  const { year, rows, before } = result,
    [nj, us, ny, pa] = rows,
    prior = year - 1;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "medianincome");
  const { nextCheck, nextReleaseLabel, ...built } = seed.metrics[index];
  const nation = compare(nj, us),
    change = compare(nj, before),
    tested = `was ${censusDiffers(nj, before) ? "" : "not "}statistically significant`,
    side = nation.difference > 0 ? "above" : "below",
    beside =
      nation.difference === 0
        ? "the same as the U.S. median"
        : `${nation.amount} (${nation.percent}) ${side} the U.S. median`,
    note = censusMarginNote(nj, us, "medians");
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const place = (row: CensusEstimate, label: string, kind: string, detail: string): HubTextComparison => ({
    label,
    value: dollars(row.value),
    detail,
    period: String(year),
    kind,
    sourceUrl,
  });
  const metric: HubIncomeMetric = {
    ...built,
    // The compiled check is for the survey after the compiled one.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(year) === built.history.at(-1).date
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: nj.value,
    display: dollars(nj.value),
    period: `${year} ACS 1-year estimate (${year} dollars)`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `Median income across New Jersey households, from the ${year} American Community Survey one-year estimate; half of households have more and half have less.`,
    insight: `New Jersey’s ${year} median was ${beside} from the same survey.${note} ${
      change.difference === 0
        ? `Its estimate was the same as in ${prior}, after inflation.`
        : `Its estimated real ${change.difference > 0 ? "increase" : "decrease"} from ${prior} (${change.percent}) ${tested}.`
    }`,
    incomeNote: `New Jersey’s median was ${beside} in ${year}.${note} New Jersey’s ${prior} estimate, restated in ${year} dollars, was ${
      change.difference === 0
        ? `also ${dollars(before.value)} ±${dollars(before.moe)}.`
        : `${dollars(before.value)} ±${dollars(before.moe)}; the estimated ${change.difference > 0 ? "increase" : "decrease"} to ${year} (${change.percent}) ${tested}.`
    }`,
    uncertaintyNote: `${year} ACS one-year 90% margins of error: New Jersey ±${dollars(nj.moe)}; U.S. ±${dollars(us.moe)}; New York ±${dollars(ny.moe)}; Pennsylvania ±${dollars(pa.moe)}.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    chartTitle: `Median household income · ${year} ACS one-year estimates`,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    history: [
      { date: String(prior), value: before.value, moe: before.moe },
      { date: String(year), value: nj.value, moe: nj.moe },
    ],
    comparisons: [{ label: `${prior} (both in ${year} dollars)`, offsetYears: 1 }],
    comparisonsPublic: [
      place(us, "U.S. median household income", "national", `Same ${year} ACS 1-year survey; ${year} dollars`),
      {
        label: nation.difference === 0 ? "NJ and U.S. estimates" : `NJ ${side} U.S.`,
        value: nation.difference === 0 ? "No difference" : nation.signed,
        detail: `Difference in survey medians; not an individual household comparison.${note}`,
        period: String(year),
        kind: "difference",
        sourceUrl,
      },
      place(ny, "New York median", "regional", "Same survey and year; regional comparison view"),
      place(pa, "Pennsylvania median", "regional", "Same survey and year; regional comparison view"),
      {
        label: `NJ in ${prior} (${year} dollars)`,
        value: dollars(before.value),
        detail:
          change.difference === 0
            ? `${year} estimate is the same`
            : `${year} estimate is ${change.percent} ${change.difference > 0 ? "higher" : "lower"}; the difference ${tested}`,
        period: String(prior),
        kind: "historical",
        sourceUrl,
      },
    ],
    incomeGeographies: [nj, ny, us, pa].map((row) => ({ ...row, id: row.id.toLowerCase() })),
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  seed.releaseCalendar = censusCalendar(seed.releaseCalendar, year, release.nextReleaseOn);
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Median household income<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { ink: string; secondary: string; grid: string; track: string; highlight: string; data: string };
/** The built embed already holds the chart colors, in drawing order. */
function builtPalette(shell: string): Palette {
  const all = (pattern: RegExp) => [...shell.matchAll(pattern)].map((match) => match[1]);
  const [ink, , secondary] = all(/<text [^>]*?fill="([^"]+)"/g),
    [track, highlight, , data] = all(/<rect [^>]*?fill="([^"]+)"/g);
  return { ink, secondary, track, highlight, data, grid: all(/<line [^>]*?stroke="([^"]+)"/g)[0] };
}
/** The national view of incomeChartSVG in the reader, wide or compact; a test holds them equal. */
function chart(all: CensusEstimate[], year: string, compact: boolean, color: Palette): string {
  const rows = all.filter((row) => row.id === "nj" || row.id === "us"),
    W = compact ? 480 : 1000,
    left = compact ? 28 : 44,
    right = W - (compact ? 30 : 58),
    width = right - left,
    step = compact ? 91 : 97,
    axis = 52 + rows.length * step + 2,
    H = axis + 55,
    max = Math.ceil(Math.max(...all.map((row) => row.value)) / 20_000) * 20_000;
  const f = (value: number) => value.toFixed(1);
  const text = (x: number, y: number, value: string, size: number, weight: number, anchor: string, fill: string) =>
    `<text x="${f(x)}" y="${f(y)}" fill="${fill}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${value}</text>`;
  const bar = (y: number, length: number, fill: string) =>
    `<rect x="${f(left)}" y="${f(y)}" width="${f(length)}" height="23.0" fill="${fill}" />`;
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${color.grid}" stroke-width="1" />`;
  let marks = "";
  for (const [index, row] of rows.entries()) {
    const y = 52 + index * step,
      home = row.id === "nj";
    marks +=
      text(left, y, row.label, compact ? 19 : 23, 650, "start", color.ink) +
      text(right, y, dollars(row.value), compact ? 19 : 24, 750, "end", home ? color.highlight : color.ink) +
      bar(y + 15, width, color.track) +
      bar(y + 15, (width * row.value) / max, home ? color.highlight : color.data) +
      text(left, y + 63, `90% margin of error: ±${dollars(row.moe)}`, compact ? 16 : 18, 450, "start", color.secondary);
  }
  marks += line(left, axis, right, axis);
  for (const tick of [0, max / 2, max]) {
    const x = left + (width * tick) / max;
    marks +=
      line(x, axis - 4, x, axis + 4) +
      text(
        x,
        axis + 31,
        tick === 0 ? "$0" : `$${tick / 1000}k`,
        compact ? 17 : 18,
        450,
        tick === 0 ? "start" : tick === max ? "end" : "middle",
        color.secondary,
      );
  }
  const id = `viz-medianincome-page-${compact ? "mobile" : "desktop"}`;
  const description = `${year} ACS one-year median household incomes in ${year} dollars, using a zero-based scale. ${rows.map((row) => `${row.label}: ${dollars(row.value)}; 90% margin of error ±${dollars(row.moe)}`).join(". ")}. These income figures are not adjusted for geographic differences in living costs.`;
  return `<svg class="history-svg--${compact ? "mobile" : "desktop"} v7-viz" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">New Jersey vs. U.S. median household income</title><desc id="${id}-desc">${description}</desc>${marks}</svg>`;
}

/** Put one Hub record into the built embed document for the same view. */
export function hubIncomeEmbed(shell: string, metric: HubIncomeMetric, view: "chart" | "number"): string {
  const link = hubEscape(metric.sourceUrl),
    source = hubEscape(metric.source),
    opens = '<span class="sr-only"> (opens in new tab)</span></a>',
    year = metric.history.at(-1)!.date;
  const figure = () => {
    const color = builtPalette(shell),
      rows = metric.incomeGeographies;
    return `<p class="context">${hubEscape(metric.insight)}</p><div class="history-block v7-history income-visual" data-income-instance="page"><p class="income-export-view">Showing New Jersey vs. United States · ${year} ACS</p><div class="history-block__head"><p class="history-block__title">New Jersey vs. United States</p><p class="history-block__unit">${year} ACS one-year estimates · ${year} inflation-adjusted dollars · zero-based scale</p></div><div class="history-plot">${chart(rows, year, false, color)}${chart(rows, year, true, color)}</div><p class="v7-reading">Both views use the same Census survey and reporting year. Medians are not adjusted for regional living costs; 90% sampling margins are shown for every estimate.</p><p class="income-history-note">${hubEscape(metric.incomeNote)}</p><details class="income-data-table"><summary>View source values and survey uncertainty</summary><div class="history-table-scroller"><table><caption>${year} median household income by geography, in ${year} dollars</caption><thead><tr><th scope="col">Geography</th><th scope="col">Median income</th><th scope="col">90% margin of error</th></tr></thead><tbody>${rows
      .filter((row) => row.id === "nj" || row.id === "us")
      .map(
        (row) =>
          `<tr><th scope="row">${row.label}</th><td>${dollars(row.value)}</td><td>±${dollars(row.moe)}</td></tr>`,
      )
      .join(
        "",
      )}</tbody></table></div></details><details class="v7-source-notes"><summary>Definition, method and limitations</summary><p>${hubEscape(metric.methodNote)}</p><p><a href="${link}" target="_blank" rel="noopener noreferrer">Census source and published margins${opens}</p></details></div>`;
  };
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p class="value">${metric.display}</p><p class="period">${metric.period}</p>${view === "number" ? "" : figure()}
      <footer class="meta"><p><strong>Source:</strong> <a href="${link}" target="_blank" rel="noopener noreferrer">${source}${opens}</p><p><strong>Checked:</strong> ${hubDateLabel(metric.checked)}. Latest published figure.</p><p class="note">Published on NJ PBS${hubCredit(metric)}</p></footer>
    <footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · <a href="https://njpbs.org/data-hub/" target="_blank" rel="noopener noreferrer">NJ PBS Data Hub${opens}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

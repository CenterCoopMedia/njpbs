import type { DatasetPublicProjection } from "./data-figure.ts";
import {
  CENSUS_NY,
  CENSUS_PA,
  CENSUS_US,
  censusCalendar,
  censusDiffers,
  censusEstimates,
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
export const HUB_RENT_SERIES = "ACS1-B25064_001E-NJ";
const TABLE = "B25064";
/** Below this the axis has no second label. */
const LOWEST_RENT = 1_000;
const HIGHEST_RENT = 4_000;
/** A larger margin is more likely an error for a statewide median. */
const LARGEST_MARGIN = 0.1;

export interface HubRentMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  description: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  grossRent: { year: number; table: string; moeLevel: number; comparison: string; geographies: CensusEstimate[] };
  comparisonsPublic: HubTextComparison[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

const dollars = (value: number) => `$${value.toLocaleString("en-US")}`;
export function isHubRent(release: CensusRelease): boolean {
  return release.source.seriesId === HUB_RENT_SERIES && release.unit === "usd_month" && isNewJersey(release);
}
function estimates(release: CensusRelease) {
  const result = censusEstimates(release, {
    name: "median rent",
    table: TABLE,
    places: [CENSUS_US, CENSUS_NY, CENSUS_PA],
    isEstimate: ({ value, marginOfError }) =>
      value !== null &&
      Number.isInteger(value) &&
      value >= LOWEST_RENT &&
      value <= HIGHEST_RENT &&
      marginOfError !== undefined &&
      Number.isInteger(marginOfError) &&
      marginOfError > 0 &&
      marginOfError <= value * LARGEST_MARGIN,
    limits: `Each estimate is in whole dollars, from ${dollars(LOWEST_RENT)} to ${dollars(HIGHEST_RENT)}. Each margin is in whole dollars above 0, and ${LARGEST_MARGIN * 100}% of its estimate at most.`,
  });
  return typeof result === "string" ? result : (hubReuseProblem(release.reuse) ?? result);
}
/** Staff message for a median rent release the Hub cannot show, or null. */
export function hubRentProblem(release: CensusRelease): string | null {
  const result = isHubRent(release) ? estimates(release) : null;
  return typeof result === "string" ? result : null;
}

/** Replace the compiled rent record and its row in the table for browsers without JavaScript. */
export function applyHubRent(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const result = estimates(release);
  if (typeof result === "string") throw new Error(result);
  const { year, rows } = result,
    [nj, us, ny, pa] = rows;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "medianrent");
  const { nextCheck, nextReleaseLabel, ...built } = seed.metrics[index];
  const difference = nj.value - us.value,
    amount = dollars(Math.abs(difference)),
    share = `${((100 * Math.abs(difference)) / us.value).toFixed(1)}%`,
    signedShare = `${difference < 0 ? "−" : "+"}${share}`,
    // A sampling margin can explain a small difference, or hide one.
    test =
      difference === 0
        ? " Each estimate has a margin of error, so the true medians can differ."
        : censusDiffers(nj, us)
          ? ""
          : " This difference is not statistically significant at the 90% confidence level.";
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const place = (row: CensusEstimate, label: string, kind: string, detail: string): HubTextComparison => ({
    label: `${label} median gross rent`,
    value: `${dollars(row.value)} ±$${row.moe} per month`,
    detail: `${year} ACS 1-year${detail}`,
    period: String(year),
    kind,
    sourceUrl,
  });
  const metric: HubRentMetric = {
    ...built,
    // The compiled estimates belong to the compiled survey year.
    acs2025GrossRent: undefined,
    // The compiled check is for the survey after the compiled one.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : year === built.acs2025GrossRent.year
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: nj.value,
    display: `${dollars(nj.value)}/mo`,
    period: `${year} ACS 1-year estimate`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `Median gross monthly rent of renter-occupied housing units paying cash rent in New Jersey, ${year} ACS 1-year survey; includes contract rent and certain utility costs.`,
    insight: `New Jersey's ${year} ACS median gross monthly rent was ${dollars(nj.value)}, ${difference === 0 ? "the same as" : `${amount} (${share}) ${difference > 0 ? "above" : "below"}`} the national ${dollars(us.value)} estimate for the same survey year and table.${test}`,
    uncertaintyNote: `${year} 90% margin of error: ±$${nj.moe}.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    chartTitle: `Median gross monthly rent, ${year} ACS 1-year`,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    comparisonMode: "median_gross_rent_national_regional",
    comparisonsPublic: [
      place(us, "U.S.", "national", ", same survey table and housing-unit universe"),
      {
        label: difference === 0 ? "NJ and U.S. estimates" : `NJ ${difference > 0 ? "above" : "below"} U.S. median`,
        value: difference === 0 ? "No difference" : `${amount} (${signedShare})`,
        detail: `Difference between rounded medians; not a matched-household rent premium.${test}`,
        period: String(year),
        kind: "difference",
        sourceUrl,
      },
      place(ny, ny.label, "regional", " regional context"),
      place(pa, pa.label, "regional", " regional context"),
    ],
    grossRent: {
      year,
      table: TABLE,
      moeLevel: 90,
      comparison: `${difference === 0 ? `The NJ and U.S. survey estimates are the same in ${year}.` : `The difference between the NJ and U.S. medians is ${amount} (${signedShare}) in ${year}.`}${test} This is not an individual renter's bill or an asking-rent comparison.`,
      geographies: rows,
    },
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  seed.releaseCalendar = censusCalendar(seed.releaseCalendar, year, release.nextReleaseOn);
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Median gross monthly rent<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = {
  ink: string;
  secondary: string;
  grid: string;
  bg: string;
  track: string;
  highlight: string;
  data: string;
};
/** The built embed already holds the chart colors, in drawing order. */
function builtPalette(shell: string): Palette {
  const wide = /<svg class="gross-rent-svg"[\s\S]*?<\/svg>/.exec(shell)![0],
    all = (pattern: RegExp) => [...wide.matchAll(pattern)].map((match) => match[1]);
  const text = all(/<text [^>]*fill="([^"]+)"/g),
    [track, highlight, , data] = all(/<rect [^>]*fill="([^"]+)"/g);
  return {
    ink: text[0],
    secondary: text.at(-1)!,
    grid: all(/<line [^>]*stroke="([^"]+)"/g)[0],
    bg: all(/<g stroke="([^"]+)"/g)[0],
    track,
    highlight,
    data,
  };
}
/** The national view of grossRentSVG in the reader, wide and phone; a test holds them equal. */
function chart({ year, geographies }: HubRentMetric["grossRent"], color: Palette): string {
  const rows = geographies.slice(0, 2),
    max = Math.ceil((Math.max(...geographies.map((row) => row.value + row.moe)) * 1.1) / 200) * 200,
    step = max > 4000 ? 2000 : 1000,
    ticks = Array.from({ length: Math.floor(max / step) + 1 }, (_, index) => index * step).filter(
      (tick) => tick === max || tick <= max * 0.92,
    ),
    anchor = (tick: number) => (tick === 0 ? "start" : tick === max ? "end" : "middle"),
    amount = (row: CensusEstimate) => `${dollars(row.value)} ±$${row.moe}`;
  const text = (x: number, y: number, value: string, size: number, weight: number, at: string, fill: string) =>
    `<text x="${x}" y="${y}" fill="${fill}" font-family="PBS Sans,Arial,sans-serif" font-size="${size}" font-weight="${weight}" text-anchor="${at}">${value}</text>`;
  const bar = (x: number, y: number, width: number, fill: string) =>
    `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${width.toFixed(1)}" height="30.0" fill="${fill}" />`;
  const left = 195,
    right = 814,
    width = right - left,
    scale = width / max;
  let wide = "";
  for (const [index, row] of rows.entries()) {
    const y = 48 + index * 94,
      end = left + row.value * scale,
      low = (end - row.moe * scale).toFixed(2),
      high = (end + row.moe * scale).toFixed(2);
    const whisker = (stroke: string, size: number) =>
      `<g stroke="${stroke}" stroke-width="${size}"><line x1="${low}" y1="${y + 15}" x2="${high}" y2="${y + 15}"/><line x1="${low}" y1="${y + 5}" x2="${low}" y2="${y + 25}"/><line x1="${high}" y1="${y + 5}" x2="${high}" y2="${y + 25}"/></g>`;
    wide +=
      text(12, y + 22, row.label, 20, 660, "start", color.ink) +
      bar(left, y, width, color.track) +
      bar(left, y, row.value * scale, index === 0 ? color.highlight : color.data) +
      `<g class="gross-rent-uncertainty">${whisker(color.bg, 7)}${whisker(color.ink, 3)}</g>` +
      text(975, y + 21, amount(row), 19, 700, "end", color.ink);
  }
  wide += `<line x1="${left}" y1="243" x2="${right}" y2="243" stroke="${color.grid}" stroke-width="1"/>`;
  for (const tick of ticks)
    wide += text(left + (width * tick) / max, 271, dollars(tick), 17, 500, anchor(tick), color.secondary);
  const label = (x: number, y: number, value: string, size: number, weight: number, at: string, fill: string) =>
    `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="${fill}" text-anchor="${at}" font-size="${size}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${value}</text>`;
  const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, size: number) =>
    `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${stroke}" stroke-width="${size}" />`;
  const at = (value: number) => (400 * value) / max;
  let phone = ticks.map((tick) => label(at(tick), 183, dollars(tick), 17, 500, anchor(tick), color.secondary)).join("");
  for (const [index, row] of rows.entries()) {
    const y = 22 + index * 78,
      low = at(row.value - row.moe),
      high = at(row.value + row.moe);
    const whisker = (stroke: string, size: number) =>
      line(low, y + 25, high, y + 25, stroke, size) +
      line(low, y + 16, low, y + 34, stroke, size) +
      line(high, y + 16, high, y + 34, stroke, size);
    phone +=
      bar(0, y + 10, 400, color.track) +
      bar(0, y + 10, at(row.value), index === 0 ? color.highlight : color.data) +
      whisker(color.bg, 6) +
      whisker(color.ink, 2.5) +
      label(0, y, row.label, 18, 650, "start", color.ink) +
      label(400, y, amount(row), 18, 750, "end", color.ink);
  }
  const description = `${rows.map((row) => `${row.label} $${row.value} per month, 90 percent margin of error plus or minus $${row.moe}`).join("; ")}. Survey ${year} ACS 1-year Table ${TABLE}; zero-based bars.`;
  const svg = (className: string, id: string, w: number, h: number, marks: string) =>
    `<svg class="${className}" xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">${year} median gross monthly rent: New Jersey versus United States</title><desc id="${id}-desc">${description}</desc>${marks}</svg>`;
  return (
    svg("gross-rent-svg", "gross-rent-embed-national", 990, 320, wide) +
    svg("hub-phone-svg", "gross-rent-embed-national-phone", 400, 192, phone)
  );
}

/** Put one Hub record into the built embed document for the same view. */
export function hubRentEmbed(shell: string, metric: HubRentMetric, view: "chart" | "number"): string {
  const { year, comparison, geographies } = metric.grossRent;
  const out = (url: string, label: string) =>
    `<a href="${hubEscape(url)}" target="_blank" rel="noopener noreferrer">${hubEscape(label)}<span class="sr-only"> (opens in new tab)</span></a>`;
  const figure = () => `<section class="history-block v7-history gross-rent-figure" data-gross-rent-instance="embed">
   
   <div class="gross-rent-view"><div class="gross-rent-panel"><h4>Median gross rent: NJ vs. U.S.</h4><p>Renter-occupied units paying cash rent · ${year} ACS 1-year</p><div class="gross-rent-chart-scroll">${chart(metric.grossRent, builtPalette(shell))}</div><p class="gross-rent-context">${hubEscape(comparison)}</p><div class="gross-rent-table-scroll"><table class="gross-rent-table"><caption>${year} gross rent estimate and 90% sampling margin</caption><thead><tr><th scope="col">Geography</th><th scope="col">Median per month</th><th scope="col">90% margin of error</th></tr></thead><tbody>${geographies
     .slice(0, 2)
     .map((row) => `<tr><th scope="row">${row.label}</th><td>${dollars(row.value)}</td><td>±$${row.moe}</td></tr>`)
     .join("")}</tbody></table></div></div></div>
   <p class="v7-reading">Gross rent includes rent and separately paid utilities; it differs from asking rents advertised by landlords. This is one ${year} ACS survey definition across all geographies.</p>
   <details class="v7-source-notes"><summary>Source and sampling uncertainty</summary><p>${hubEscape(metric.methodNote)}</p><p>${out(metric.sourceUrl, `${year} Census ACS Table ${TABLE}`)}</p></details>
   </section>`;
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p><strong>${metric.display}</strong> · ${metric.period}</p>${view === "chart" ? figure() : `<p>${hubEscape(metric.description)}</p>`}<p>${hubEscape(metric.methodNote)}</p><footer><p>Source: ${out(metric.sourceUrl, metric.source)} · Checked ${hubDateLabel(metric.checked)} · Published on NJ PBS${hubCredit(metric)}. Latest published figure.</p></footer><footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · ${out("https://njpbs.org/data-hub/", "NJ PBS Data Hub")}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

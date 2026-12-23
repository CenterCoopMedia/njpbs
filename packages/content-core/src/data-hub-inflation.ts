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

/** The inflation figure reads a year of 12-month rates for the metro area and one U.S. rate from an approved release. */
type InflationRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "adjustment" | "points" | "comparators" | "source"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** BLS CPI-U, all items, not seasonally adjusted: New York–Newark–Jersey City and the U.S. city average. */
export const HUB_INFLATION_SERIES = "CUURS12ASA0";
export const HUB_INFLATION_US_SERIES = "CUUR0000SA0";
/** The federal code for the New York–Newark–Jersey City metropolitan area. */
export const HUB_INFLATION_AREA = "35620";
export const HUB_INFLATION_SOURCE = "https://www.bls.gov/";
const MONTHS_SHOWN = 12;

interface Month {
  /** YYYY-MM */
  month: string;
  rate: number | null;
  sourceUrl: string;
}
interface MetroCpi {
  metroAnnualRate: number;
  usAnnualRate: number;
  monthlyMetro: Month[];
  sourceMetro: string;
  sourceUS: string;
  [field: string]: unknown;
}
export interface HubInflationMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  description: string;
  checked: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  metroCPI: MetroCpi;
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

/** BLS publishes one decimal. The bars start at zero, so the figure cannot show falling prices. */
const isRate = (value: number) => value >= 0 && value < 25 && Number(value.toFixed(1)) === value;

export function isHubInflation(release: InflationRelease): boolean {
  return (
    release.source.seriesId === HUB_INFLATION_SERIES &&
    release.unit === "percent_change" &&
    release.geography.level === "metro" &&
    release.geography.code === HUB_INFLATION_AREA
  );
}
function rates(release: InflationRelease): { shown: Month[]; us: InflationRelease["comparators"][number] } | string {
  const month = release.period.start.slice(0, 7);
  // A field path before the colon marks that field in Boardwalk.
  if (!isFullMonth(release.period, month))
    return "period.start: The Data Hub inflation rate needs one calendar month: the last of the 12 months it covers.";
  if (release.adjustment !== "not_seasonally_adjusted")
    return "adjustment: The Data Hub inflation rate needs the series that is not seasonally adjusted.";
  if (!release.source.url.startsWith(HUB_INFLATION_SOURCE))
    return `source.url: The Data Hub inflation rate needs a page that starts with ${HUB_INFLATION_SOURCE}.`;
  const { points } = release;
  if (
    points.length < MONTHS_SHOWN ||
    !areMonthsInARow(points) ||
    points.some((point) => point.value !== null && !isRate(point.value)) ||
    // A line needs two rates.
    points.slice(-MONTHS_SHOWN).filter((point) => point.value !== null).length < 2
  )
    return `points: The Data Hub inflation rate needs the 12-month rate for ${MONTHS_SHOWN} months or more in a row, each dated the first of its month. Give a missing month no value and a reason. The newest ${MONTHS_SHOWN} months need two rates or more. Each rate is 0 or more, below 25 and has one decimal place at most.`;
  const latest = points.at(-1)!;
  if (latest.period.slice(0, 7) !== month || latest.value !== release.value)
    return "value: The inflation rate must equal the newest observation, and that observation must be for the reporting month.";
  const us = release.comparators.filter(
    (item) =>
      item.geography.level === "nation" &&
      item.geography.code === "US" &&
      isFullMonth(item.period, month) &&
      item.adjustment === "not_seasonally_adjusted" &&
      item.source.seriesId === HUB_INFLATION_US_SERIES &&
      item.source.url.startsWith(HUB_INFLATION_SOURCE) &&
      isRate(item.value),
  );
  if (us.length !== 1)
    return `comparators: The Data Hub inflation rate needs one U.S. 12-month rate for the same month, not seasonally adjusted, with the source series ${HUB_INFLATION_US_SERIES} and a source address that starts with ${HUB_INFLATION_SOURCE}. The rate is 0 or more, below 25 and has one decimal place at most.`;
  return (
    hubReuseProblem(release.reuse) ?? {
      shown: points
        .slice(-MONTHS_SHOWN)
        .map(({ period, value }) => ({ month: period.slice(0, 7), rate: value, sourceUrl: release.source.url })),
      us: us[0],
    }
  );
}
/** Staff message for an inflation release the Hub cannot show, or null. */
export function hubInflationProblem(release: InflationRelease): string | null {
  const result = isHubInflation(release) ? rates(release) : null;
  return typeof result === "string" ? result : null;
}

const percent = (value: number) => `${value.toFixed(1)}%`;
/** Rates have one decimal, so a difference is rounded to one too. */
const difference = (metro: number, us: number) => Number((metro - us).toFixed(1));
const size = (gap: number) => `${Math.abs(gap).toFixed(1)} percentage ${Math.abs(gap) > 1 ? "points" : "point"}`;
const versus = (gap: number) => (gap === 0 ? "the same as" : `${size(gap)} ${gap > 0 ? "above" : "below"}`);

/** Replace the compiled inflation record, its finding and its row in the table for browsers without JavaScript. */
export function applyHubInflation(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const read = rates(release);
  if (typeof read === "string") throw new Error(read);
  const { shown, us } = read;
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "inflationmetro");
  const { nextCheck, nextReleaseLabel, ...base } = seed.metrics[index];
  const now = release.value,
    date = shown.at(-1)!.month,
    month = monthName(date),
    period = `12 months ending ${month}`,
    gap = difference(now, us.value);
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const rose = (rate: number) => (rate === 0 ? "did not change" : `rose ${percent(rate)}`);
  const compared = (label: string, value: string, detail: string, kind: string, url: string) => ({
    label,
    value,
    detail,
    period: month,
    kind,
    sourceUrl: url,
  });
  const metric: HubInflationMetric = {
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
    insight: `The NY–NJ–PA metro area's all-items CPI-U ${rose(now)} in the ${period}. The national CPI-U ${rose(us.value)}. The metro rate is ${versus(gap)} the national rate.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    chartTitle: `New York–Newark metro inflation versus U.S., ${month}`,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    comparisonsPublic: [
      compared(
        "U.S. annual inflation",
        percent(us.value),
        `Same ${month} BLS CPI-U all-items 12-month definition, national U.S. city average`,
        "national",
        us.source.url,
      ),
      compared(
        "Metro annual inflation",
        percent(now),
        "Multi-state NY–NJ–PA metro area; not an NJ-only measure",
        "regional",
        sourceUrl,
      ),
      compared(
        gap === 0 ? "Metro rate and U.S. rate" : `Metro rate ${gap > 0 ? "above" : "below"} U.S.`,
        gap === 0 ? "The same" : `${gap > 0 ? "+" : "−"}${size(gap)}`,
        "Difference of two matching 12-month rates, not a cost-of-living level",
        "difference",
        sourceUrl,
      ),
    ],
    metroCPI: {
      ...base.metroCPI,
      period: month,
      metroAnnualRate: now,
      usAnnualRate: us.value,
      monthlyMetro: shown,
      sourceMetro: sourceUrl,
      sourceUS: us.source.url,
    },
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  // The release's own next date comes first. Its report covers the month after this one.
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string; date: string }) => {
    if (row.dataset !== "inflationmetro") return [row];
    if (release.nextReleaseOn)
      return [
        {
          ...row,
          date: release.nextReleaseOn,
          label: `${monthName(shiftMonth(date, 1))} CPI national and metro index`,
        },
      ];
    return row.date > release.releasedOn ? [row] : [];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const finding = `<li data-latest-metric="inflationmetro"><time datetime="${release.releasedOn}">Source released ${hubDateLabel(release.releasedOn)}</time><h3><a href="#metric-inflationmetro" data-go-figure="inflationmetro">Metro prices ${rose(now)} over 12 months</a></h3><p>U.S. prices ${rose(us.value)} over the same period. This measure covers the NY–NJ–PA metro area.</p><p class="latest-findings__period">Data: ${period}</p></li>`;
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(
      hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
      /<li data-latest-metric="inflationmetro">[\s\S]*?<\/li>/,
      () => finding,
    ),
    /<tr><th scope="row">Inflation in the New York–Newark metro area<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { ink: string; secondary: string; track: string; highlight: string; data: string };
/** The built embed already holds the resolved design tokens, in drawing order. */
function builtPalette(shell: string): Palette {
  const fills = (tag: string) =>
    [...shell.matchAll(new RegExp(`<${tag} [^>]*fill="([^"]+)"`, "g"))].map((match) => match[1]);
  const text = fills("text"),
    [track, highlight, , data] = fills("rect");
  return { secondary: text[0], ink: text.at(-1)!, track, highlight, data };
}
/** The wide and the phone drawing of metroSVG in the reader, side by side; a test holds them equal. */
function chart(rows: { label: string; rate: number }[], month: string, color: Palette): string {
  const start = 230,
    end = 800,
    width = end - start,
    highest = Math.max(...rows.map((row) => row.rate)),
    step = highest > 12 ? 4 : 2,
    maximum = Math.max(6, Math.ceil(highest / step) * step);
  const text = (x: number, y: number, value: string, fontSize: number, weight: number, anchor: string, fill: string) =>
    `<text x="${x}" y="${y}" font-size="${fontSize}" font-family="PBS Sans,Arial,sans-serif" font-weight="${weight}" text-anchor="${anchor}" fill="${fill}">${value}</text>`;
  const bar = (y: number, length: number, fill: string) =>
    `<rect x="${start.toFixed(1)}" y="${y.toFixed(1)}" width="${length.toFixed(1)}" height="33.0" fill="${fill}" />`;
  let marks = "";
  for (let tick = 0; tick <= maximum; tick += step)
    marks += text(
      start + (width * tick) / maximum,
      318,
      `${tick}%`,
      18,
      520,
      tick === 0 ? "start" : tick === maximum ? "end" : "middle",
      color.secondary,
    );
  for (const [index, row] of rows.entries()) {
    const y = 55 + index * 115;
    marks +=
      text(12, y + 24, row.label, 23, 650, "start", color.ink) +
      bar(y, width, color.track) +
      bar(y, (width * row.rate) / maximum, index === 0 ? color.highlight : color.data) +
      text(953, y + 24, percent(row.rate), 25, 750, "end", color.ink);
  }
  const label = (x: number, y: number, value: string, fontSize: number, weight: number, anchor: string, fill: string) =>
    `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="${fill}" text-anchor="${anchor}" font-size="${fontSize}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${value}</text>`;
  const phoneBar = (y: number, length: number, fill: string) =>
    `<rect x="0.0" y="${y.toFixed(1)}" width="${length.toFixed(1)}" height="30.0" fill="${fill}" />`;
  let phone = "";
  for (let tick = 0; tick <= maximum; tick += step)
    phone += label(
      (400 * tick) / maximum,
      183,
      `${tick}%`,
      17,
      500,
      tick === 0 ? "start" : tick === maximum ? "end" : "middle",
      color.secondary,
    );
  for (const [index, row] of rows.entries()) {
    const y = 22 + index * 78;
    phone +=
      phoneBar(y + 10, 400, color.track) +
      phoneBar(y + 10, (400 * row.rate) / maximum, index === 0 ? color.highlight : color.data) +
      label(0, y, row.label, 18, 650, "start", color.ink) +
      label(400, y, percent(row.rate), 18, 750, "end", color.ink);
  }
  const id = "metro-embed-national",
    title = `${month} metro versus U.S. annual inflation`,
    description = `The multi-state NY–Newark metro area CPI-U all-items rose ${rows[0].rate.toFixed(1)} percent in the 12 months ending ${month}, versus ${rows[1].rate.toFixed(1)} percent for the United States, both BLS CPI-U not seasonally adjusted.`;
  const svg = (className: string, name: string, width: number, height: number, content: string) =>
    `<svg class="${className}" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="${name}-title ${name}-desc"><title id="${name}-title">${title}</title><desc id="${name}-desc">${description}</desc>${content}</svg>`;
  return svg("metro-cpi-svg", id, 980, 354, marks) + svg("hub-phone-svg", `${id}-phone`, 400, 192, phone);
}
/** Put one Hub record into the built embed document for the same view. */
export function hubInflationEmbed(shell: string, metric: HubInflationMetric, view: "chart" | "number"): string {
  const { metroAnnualRate, usAnnualRate, monthlyMetro, sourceMetro, sourceUS } = metric.metroCPI;
  const month = monthName(monthlyMetro.at(-1)!.month),
    rows = [
      { label: "NY–Newark metro", rate: metroAnnualRate },
      { label: "United States", rate: usAnnualRate },
    ];
  const out = (url: string, label: string) =>
    `<a href="${hubEscape(url)}" target="_blank" rel="noopener noreferrer">${label}<span class="sr-only"> (opens in new tab)</span></a>`;
  const body =
    view === "number"
      ? `<p>${hubEscape(metric.description)}</p>`
      : `<section class="history-block v7-history metro-cpi-figure" data-metro-instance="embed">
     
     <div class="metro-cpi-view"><div class="metro-cpi-panel"><h4>Is NY–Newark metro inflation higher than U.S. inflation?</h4><p>CPI-U all items · 12-month change, not seasonally adjusted · ${month}</p><div class="metro-cpi-plot">${chart(rows, month, builtPalette(shell))}</div><div class="metro-cpi-data"><table><caption>${month} annual CPI-U rates by geography</caption><thead><tr><th scope="col">Geography</th><th scope="col">12-month change</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${row.label}</th><td>${percent(row.rate)}</td></tr>`).join("")}</tbody></table></div><p>The metro rate is ${versus(difference(metroAnnualRate, usAnnualRate))} the national rate. Both are comparable BLS CPI-U figures, but the metro area extends across NJ, NY and PA.</p></div></div>
     <p class="v7-reading"><strong>Geographic scope:</strong> New York–Newark–Jersey City, NY–NJ–PA multi-state metro; this is not a New Jersey statewide inflation rate. The figures describe 12-month price changes, not the cost-of-living level.</p>
     <details class="v7-source-notes"><summary>Sources and reporting method</summary><p>${hubEscape(metric.methodNote)}</p><p>${out(sourceMetro, "BLS New York metro CPI-U source")} · ${out(sourceUS, "BLS U.S. CPI-U source")}</p></details>
   </section>`;
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p><strong>${metric.display}</strong> · ${metric.period}</p>${body}<footer><p>Source: <a href="${hubEscape(sourceMetro)}">BLS regional CPI-U</a> and <a href="${hubEscape(sourceUS)}">BLS U.S. CPI-U</a>.</p><p>Checked ${metric.checked} · Published on NJ PBS${hubCredit(metric)}. Latest published figure.</p></footer><footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · ${out("https://njpbs.org/data-hub/", "NJ PBS Data Hub")}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

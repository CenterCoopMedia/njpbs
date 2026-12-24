import {
  DATASET_ADJUSTMENTS,
  DATASET_GEOGRAPHIES,
  DATASET_UNITS,
  MAX_BREAKDOWN_LABEL,
  MAX_BREAKDOWN_ROWS,
  MAX_BREAKDOWNS,
  MAX_DATASET_BYTES,
  datasetReleaseDownloadable,
  validDatasetId,
  type DatasetBreakdown,
  type DatasetComparator,
  type DatasetGeography,
  type DatasetMargin,
  type DatasetPeriod,
  type DatasetPoint,
  type DatasetRelease,
  type DatasetSource,
  type DatasetUnit,
} from "./datasets.ts";
import {
  isDataFigureData,
  type DataFigureData,
  type DataFigureOptions,
  type DatasetPublicProjection,
} from "./data-figure.ts";
import { datasetDownloadHref } from "./dataset-downloads.ts";
import { pluginEmbedHref } from "./plugin-embed.ts";
import { isExactHttpsUrl } from "./exact-https-url.ts";
import { escapeHtml } from "./safe-href.ts";

type PublicDatasetRelease = DatasetPublicProjection["release"];

const FAILURE_MARKUP = '<p class="cms-data-figure__message">This data figure is unavailable.</p>';
const CHART_WIDTH = 1_000;
const CHART_HEIGHT = 320;
const CHART_LEFT = 56;
const CHART_RIGHT = 976;
const CHART_TOP = 24;
const CHART_BOTTOM = 276;

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyFields(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.keys(value).every((key) => fields.includes(key));
}

function isText(value: unknown, limit: number, required = true): value is string {
  return typeof value === "string" && value.length <= limit && (!required || Boolean(value.trim()));
}

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 40) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function fitsReleaseLimit(value: unknown): boolean {
  try {
    const json = JSON.stringify(value);
    return typeof json === "string" && new TextEncoder().encode(json).length <= MAX_DATASET_BYTES;
  } catch {
    return false;
  }
}

function isBoundedNumber(value: unknown, unit: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Math.abs(value) <= 1e15 &&
    (unit !== "percent" || (value >= 0 && value <= 100))
  );
}

function isMargin(value: unknown, unit: unknown): boolean {
  return value === undefined || (isBoundedNumber(value, unit) && value >= 0);
}

function isPeriod(value: unknown): value is DatasetPeriod {
  return (
    isObject(value) &&
    hasOnlyFields(value, ["start", "end", "label"]) &&
    isDate(value.start) &&
    isDate(value.end) &&
    value.start <= value.end &&
    isText(value.label, 120)
  );
}

function isGeography(value: unknown): value is DatasetGeography {
  if (
    !isObject(value) ||
    !hasOnlyFields(value, ["level", "code", "label"]) ||
    typeof value.level !== "string" ||
    !DATASET_GEOGRAPHIES.includes(value.level as DatasetGeography["level"]) ||
    !isText(value.code, 32) ||
    !isText(value.label, 240)
  )
    return false;
  const patterns: Record<DatasetGeography["level"], RegExp> = {
    nation: /^[A-Z]{2}$/,
    state: /^[A-Z]{2}$/,
    county: /^\d{5}$/,
    municipality: /^\d{10}$/,
    metro: /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/,
  };
  return patterns[value.level as DatasetGeography["level"]].test(value.code);
}

function isSource(value: unknown): value is DatasetSource {
  return (
    isObject(value) &&
    hasOnlyFields(value, ["publisher", "title", "url", "seriesId"]) &&
    isText(value.publisher, 300) &&
    isText(value.title, 300) &&
    isExactHttpsUrl(value.url, 2_000) &&
    (value.seriesId === undefined || isText(value.seriesId, 120, false))
  );
}

function isComparator(value: unknown, release: Record<string, unknown>): value is DatasetComparator {
  if (
    !isObject(value) ||
    !hasOnlyFields(value, [
      "label",
      "unit",
      "value",
      "marginOfError",
      "period",
      "geography",
      "adjustment",
      "source",
      "comparisonNote",
    ]) ||
    !isText(value.label, 300) ||
    value.unit !== release.unit ||
    !isBoundedNumber(value.value, value.unit) ||
    !isMargin(value.marginOfError, value.unit) ||
    !isPeriod(value.period) ||
    !isGeography(value.geography) ||
    !isSource(value.source) ||
    typeof value.adjustment !== "string" ||
    !DATASET_ADJUSTMENTS.includes(value.adjustment as DatasetComparator["adjustment"]) ||
    !isText(value.comparisonNote, 2_000, false)
  )
    return false;
  const primaryPeriod = release.period as DatasetPeriod;
  const primaryGeography = release.geography as DatasetGeography;
  const mismatch =
    value.adjustment !== release.adjustment ||
    value.geography.code !== primaryGeography.code ||
    value.geography.level !== primaryGeography.level ||
    value.period.start !== primaryPeriod.start ||
    value.period.end !== primaryPeriod.end;
  return !mismatch || Boolean(value.comparisonNote.trim());
}

function isPoint(value: unknown, unit: unknown, previousPeriod: string): value is DatasetPoint {
  if (
    !isObject(value) ||
    !hasOnlyFields(value, ["period", "value", "marginOfError", "missingReason"]) ||
    !isDate(value.period) ||
    value.period <= previousPeriod
  )
    return false;
  if (value.value === null) return isText(value.missingReason, 500) && value.marginOfError === undefined;
  return isBoundedNumber(value.value, unit) && isMargin(value.marginOfError, unit) && value.missingReason === undefined;
}

function isBreakdown(value: unknown, unit: unknown): value is DatasetBreakdown {
  return (
    isObject(value) &&
    hasOnlyFields(value, ["title", "rows"]) &&
    isText(value.title, 300) &&
    Array.isArray(value.rows) &&
    value.rows.length >= 1 &&
    value.rows.length <= MAX_BREAKDOWN_ROWS &&
    value.rows.every(
      (row) =>
        isObject(row) &&
        hasOnlyFields(row, ["label", "value", "marginOfError"]) &&
        isMargin(row.marginOfError, unit) &&
        isText(row.label, MAX_BREAKDOWN_LABEL) &&
        isBoundedNumber(row.value, unit),
    ) &&
    new Set(value.rows.map((row) => row.label.trim())).size === value.rows.length
  );
}

function isBreakdownList(value: unknown, unit: unknown): value is DatasetBreakdown[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_BREAKDOWNS &&
    value.every((item) => isBreakdown(item, unit)) &&
    new Set(value.map((item) => item.title.trim())).size === value.length
  );
}

function isPublicRelease(value: unknown): value is PublicDatasetRelease {
  if (
    !isObject(value) ||
    !hasOnlyFields(value, [
      "label",
      "unit",
      "value",
      "marginOfError",
      "period",
      "geography",
      "adjustment",
      "points",
      "breakdowns",
      "chartText",
      "methodNote",
      "comparators",
      "source",
      "releasedOn",
      "verifiedOn",
      "nextReleaseOn",
      "changeKind",
      "changeNote",
      "reuse",
    ]) ||
    !fitsReleaseLimit(value) ||
    !isText(value.label, 300) ||
    typeof value.unit !== "string" ||
    !DATASET_UNITS.includes(value.unit as DatasetUnit) ||
    !isBoundedNumber(value.value, value.unit) ||
    !isMargin(value.marginOfError, value.unit) ||
    !isPeriod(value.period) ||
    !isGeography(value.geography) ||
    typeof value.adjustment !== "string" ||
    !DATASET_ADJUSTMENTS.includes(value.adjustment as DatasetRelease["adjustment"]) ||
    !isSource(value.source) ||
    !isText(value.chartText, 2_000) ||
    !isText(value.methodNote, 4_000) ||
    !isDate(value.releasedOn) ||
    !isDate(value.verifiedOn) ||
    value.verifiedOn < value.releasedOn ||
    (value.nextReleaseOn !== undefined && (!isDate(value.nextReleaseOn) || value.nextReleaseOn <= value.releasedOn)) ||
    (value.changeKind !== "new_release" && value.changeKind !== "correction") ||
    !isText(value.changeNote, 2_000, value.changeKind === "correction") ||
    !Array.isArray(value.points) ||
    value.points.length < 1 ||
    value.points.length > 240 ||
    (value.breakdowns !== undefined && !isBreakdownList(value.breakdowns, value.unit)) ||
    !Array.isArray(value.comparators) ||
    value.comparators.length > 3 ||
    !isObject(value.reuse) ||
    !hasOnlyFields(value.reuse, ["display", "exports", "note", "license"]) ||
    (value.reuse.display !== "allowed" && value.reuse.display !== "unknown") ||
    typeof value.reuse.exports !== "string" ||
    !["unknown", "allowed", "denied"].includes(value.reuse.exports) ||
    !isText(value.reuse.note, 2_000, false) ||
    (value.reuse.license !== undefined && !isText(value.reuse.license, 300, false))
  )
    return false;

  let previousPeriod = "";
  for (const point of value.points) {
    if (!isPoint(point, value.unit, previousPeriod)) return false;
    previousPeriod = point.period;
  }
  return value.comparators.every((comparator) => isComparator(comparator, value));
}

export function isDatasetPublicProjection(value: unknown): value is DatasetPublicProjection {
  return (
    isObject(value) &&
    hasOnlyFields(value, ["datasetId", "releaseId", "revision", "digest", "approvedAt", "release"]) &&
    validDatasetId(value.datasetId) &&
    validDatasetId(value.releaseId) &&
    Number.isSafeInteger(value.revision) &&
    (value.revision as number) >= 1 &&
    typeof value.digest === "string" &&
    /^[a-f0-9]{64}$/.test(value.digest) &&
    isTimestamp(value.approvedAt) &&
    isPublicRelease(value.release)
  );
}

function matchesBlock(data: DataFigureData, projection: DatasetPublicProjection): boolean {
  return (
    data.datasetId === projection.datasetId &&
    (data.version.mode === "latestApproved" || data.version.releaseId === projection.releaseId)
  );
}

// One formatter for each format, not one for each value. A formatter holds its memory outside the JavaScript heap,
// where garbage collection does not count it: one read of all public Posts made 135,000 of them and used 200 MB (#2220).
const standardNumber = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 21, notation: "standard" });
const scientificNumber = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 21, notation: "scientific" });
const longDate = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const shortMonth = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", timeZone: "UTC" });

function formatNumber(value: number): string {
  return (value !== 0 && Math.abs(value) < 0.000001 ? scientificNumber : standardNumber).format(value);
}

export function formatDatasetValue(value: number, unit: DatasetUnit): string {
  const number = formatNumber(value);
  switch (unit) {
    case "percent":
      return `${number}%`;
    case "percent_change":
      return `${number}% change`;
    case "percentage_points":
      return `${number} percentage points`;
    case "jobs":
      return `${number} jobs`;
    case "people":
      return `${number} people`;
    case "usd":
      return `$${number}`;
    case "usd_month":
      return `$${number} per month`;
    case "usd_hour":
      return `$${number} per hour`;
    case "usd_billion":
      return `$${number} billion`;
    case "cents_kwh":
      return `${number} cents per kWh`;
    case "inches":
      return `${number} inches`;
    case "fahrenheit":
      return `${number}°F`;
    default:
      return number;
  }
}

/** The size of a margin of error. The margin of a percent counts percentage points. */
export function formatDatasetMargin(margin: number, unit: DatasetUnit): string {
  if (unit !== "percent" && unit !== "percent_change") return formatDatasetValue(margin, unit);
  return margin === 1 ? "1 percentage point" : formatDatasetValue(margin, "percentage_points");
}

const MARGIN_HEADING = "Margin of error (90% confidence)";

/** The column of a table where at least one row has a margin of error. */
function marginColumn(rows: DatasetMargin[], unit: DatasetUnit) {
  if (rows.every((row) => row.marginOfError === undefined)) return { header: "", cell: () => "" };
  return {
    header: `<th scope="col">${MARGIN_HEADING}</th>`,
    cell: ({ marginOfError }: DatasetMargin) =>
      `<td>${marginOfError === undefined ? "Not given" : `±${escapeHtml(formatDatasetMargin(marginOfError, unit))}`}</td>`,
  };
}

function adjustmentLabel(value: DatasetRelease["adjustment"]): string {
  if (value === "seasonally_adjusted") return "Seasonally adjusted";
  if (value === "not_seasonally_adjusted") return "Not seasonally adjusted";
  return "No adjustment";
}

export function formatDatasetDate(value: string): string {
  return longDate.format(new Date(value.length === 10 ? `${value}T00:00:00Z` : value));
}

export function formatDatasetCoverage({ start, end }: DatasetPeriod): string {
  const first = formatDatasetDate(start);
  return start === end ? first : `${first} through ${formatDatasetDate(end)}`;
}

function hasAnnualChartPeriods(release: PublicDatasetRelease): boolean {
  // A yearly reporting window distinguishes annual observations from monthly
  // snapshots compared across years. No cadence field is added to saved data.
  const annualEnd = new Date(`${release.period.start}T00:00:00Z`);
  annualEnd.setUTCFullYear(annualEnd.getUTCFullYear() + 1);
  annualEnd.setUTCDate(annualEnd.getUTCDate() - 1);
  if (annualEnd.toISOString().slice(0, 10) !== release.period.end) return false;
  const dates = release.points.map((point) => point.period);
  return (
    dates.every((date) => date.slice(5) === dates[0].slice(5)) &&
    new Set(dates.map((date) => date.slice(0, 4))).size === dates.length
  );
}

function formatChartPeriod(value: string, annual: boolean): string {
  if (annual) return value.slice(0, 4);
  return shortMonth.format(new Date(`${value}T00:00:00Z`));
}

function chartUnitLabel(unit: DatasetUnit): string {
  switch (unit) {
    case "percent":
      return "Percent";
    case "percent_change":
      return "Percent change";
    case "percentage_points":
      return "Percentage points";
    case "jobs":
      return "Jobs";
    case "people":
      return "People";
    case "usd":
      return "U.S. dollars";
    case "usd_month":
      return "U.S. dollars per month";
    case "usd_hour":
      return "U.S. dollars per hour";
    case "usd_billion":
      return "Billions of U.S. dollars";
    case "cents_kwh":
      return "Cents per kWh";
    case "inches":
      return "Inches";
    case "fahrenheit":
      return "Degrees Fahrenheit";
    default:
      return "Value";
  }
}

function chartCoordinate(value: number, min: number, max: number, low: number, high: number): number {
  const ratio = min === max ? 0.5 : (value - min) / (max - min);
  const coordinate = low + Math.max(0, Math.min(1, ratio)) * (high - low);
  return Number.isFinite(coordinate) ? Math.round(coordinate * 100) / 100 : (low + high) / 2;
}

function renderValueAxis(
  ids: FigureIds,
  min: number,
  max: number,
  hasValues: boolean,
  unit: DatasetUnit,
  baselineOnly = false,
): string {
  let labels: string;
  if (!hasValues) labels = '<span class="cms-data-figure__point-label">Missing</span>';
  else if (baselineOnly)
    labels = `<span class="cms-data-figure__point-label"><span class="cms-data-figure__sr-only">Scale baseline: </span>${escapeHtml(formatDatasetValue(0, unit))}</span>`;
  else if (min === max)
    labels = `<span class="cms-data-figure__point-label"><span class="cms-data-figure__sr-only">Value: </span>${escapeHtml(formatDatasetValue(min, unit))}</span>`;
  else
    labels = `<span><span class="cms-data-figure__sr-only">Scale top: </span>${escapeHtml(formatDatasetValue(max, unit))}</span> <span><span class="cms-data-figure__sr-only">Scale bottom: </span>${escapeHtml(formatDatasetValue(min, unit))}</span>`;
  return `<p class="cms-data-figure__value-axis${baselineOnly ? " cms-data-figure__value-axis--baseline" : min === max ? " cms-data-figure__value-axis--single" : ""}" id="${ids.chartRange}">${labels}</p>`;
}

function renderChart(ids: FigureIds, release: PublicDatasetRelease): string {
  const observed = release.points.filter((point): point is DatasetPoint & { value: number } => point.value !== null);
  const times = release.points.map((point) => new Date(`${point.period}T00:00:00Z`).getTime());
  const values = observed.map((point) => point.value);
  const minTime = Math.min(...times);
  const maxTime = Math.max(...times);
  // Absolute amounts use a zero-inclusive domain; signed observations still fit.
  const absolute = ["number", "jobs", "people", "usd", "usd_month", "usd_hour", "usd_billion", "cents_kwh"].includes(
    release.unit,
  );
  const domainValues = absolute ? [0, ...values] : values;
  const minValue = domainValues.length ? Math.min(...domainValues) : 0;
  const observedMax = domainValues.length ? Math.max(...domainValues) : 0;
  // A nonempty all-zero series still needs a domain: zero stays on the axis.
  const baselineOnly = absolute && values.length > 0 && minValue === 0 && observedMax === 0;
  const maxValue = baselineOnly ? 1 : observedMax;
  const coordinates = release.points.map((point, index) => ({
    point,
    x: chartCoordinate(times[index], minTime, maxTime, CHART_LEFT, CHART_RIGHT),
    y: point.value === null ? null : chartCoordinate(point.value, minValue, maxValue, CHART_BOTTOM, CHART_TOP),
  }));

  const paths: string[] = [];
  let segment: Array<{ x: number; y: number }> = [];
  const closeSegment = () => {
    if (segment.length > 1) {
      const d = segment.map(({ x, y }, index) => `${index === 0 ? "M" : "L"} ${x} ${y}`).join(" ");
      paths.push(`<path class="cms-data-figure__series" d="${d}" />`);
    }
    segment = [];
  };
  for (const coordinate of coordinates) {
    if (coordinate.y === null) closeSegment();
    else segment.push({ x: coordinate.x, y: coordinate.y });
  }
  closeSegment();

  const points = coordinates
    .flatMap(({ x, y }) => (y === null ? [] : [`<path class="cms-data-figure__point" d="M ${x} ${y} h 0" />`]))
    .join("");
  const valueAxis = renderValueAxis(ids, minValue, maxValue, values.length > 0, release.unit, baselineOnly);
  const firstPeriod = release.points[0].period;
  const lastPeriod = release.points[release.points.length - 1].period;
  const singlePeriod = firstPeriod === lastPeriod;
  const annual = hasAnnualChartPeriods(release);
  const axisLabels = `<p class="cms-data-figure__axis-labels${singlePeriod ? " cms-data-figure__axis-labels--single" : ""}" id="${ids.chartAxis}"><span class="cms-data-figure__axis-start">${escapeHtml(formatChartPeriod(firstPeriod, annual))}</span>${singlePeriod ? "" : `<span class="cms-data-figure__axis-end">${escapeHtml(formatChartPeriod(lastPeriod, annual))}</span>`}</p>`;

  return `<div class="cms-data-figure__chart"><p class="cms-data-figure__unit" id="${ids.chartUnit}">${escapeHtml(chartUnitLabel(release.unit))}</p><div class="cms-data-figure__plot">${valueAxis}<svg viewBox="0 0 ${CHART_WIDTH} ${CHART_HEIGHT}" preserveAspectRatio="none" role="img" aria-labelledby="${ids.chartTitle} ${ids.chartDescription}" aria-describedby="${ids.chartUnit} ${ids.chartRange} ${ids.chartAxis}"><title id="${ids.chartTitle}">${escapeHtml(release.label)} chart</title><desc id="${ids.chartDescription}">${escapeHtml(release.chartText)}</desc><path class="cms-data-figure__axis" d="M ${CHART_LEFT} ${CHART_TOP} V ${CHART_BOTTOM} H ${CHART_RIGHT}" />${paths.join("")}${points}</svg>${axisLabels}</div><p class="cms-data-figure__chart-text" id="${ids.chartText}">${escapeHtml(release.chartText)}</p></div>`;
}

/** A table with more than two columns keeps a readable width and scrolls on a phone. */
function valuesStart(wide: boolean): string {
  return wide
    ? '<div class="cms-data-figure__values cms-data-figure__values--with-notes"><p class="cms-data-figure__scroll-cue">Scroll sideways to see all columns.</p>'
    : '<div class="cms-data-figure__values">';
}

function renderTable(release: PublicDatasetRelease): string {
  const hasNotes = release.points.some((point) => point.value === null);
  const margin = marginColumn(release.points, release.unit);
  const rows = release.points
    .map((point) => {
      const value = point.value === null ? "Missing" : formatDatasetValue(point.value, release.unit);
      const note = hasNotes ? `<td>${escapeHtml(point.missingReason ?? "")}</td>` : "";
      return `<tr><th scope="row">${escapeHtml(formatDatasetDate(point.period))}</th><td>${escapeHtml(value)}</td>${margin.cell(point)}${note}</tr>`;
    })
    .join("");
  const noteHeader = hasNotes ? '<th scope="col">Note</th>' : "";
  const label = escapeHtml(release.label);
  return (
    valuesStart(hasNotes || Boolean(margin.header)) +
    `<div class="cms-data-figure__table-scroll" tabindex="0" role="region" aria-label="${label} source values">` +
    `<table><caption>Source values for ${label}</caption>` +
    `<thead><tr><th scope="col">Period</th><th scope="col">Value</th>${margin.header}${noteHeader}</tr></thead>` +
    `<tbody>${rows}</tbody></table></div></div>`
  );
}

function renderBreakdown(breakdown: DatasetBreakdown, unit: DatasetUnit): string {
  const title = escapeHtml(breakdown.title);
  const margin = marginColumn(breakdown.rows, unit);
  const rows = breakdown.rows
    .map(
      (row) =>
        `<tr><th scope="row">${escapeHtml(row.label)}</th><td>${escapeHtml(formatDatasetValue(row.value, unit))}</td>${margin.cell(row)}</tr>`,
    )
    .join("");
  return (
    valuesStart(Boolean(margin.header)) +
    `<div class="cms-data-figure__table-scroll" tabindex="0" role="region" aria-label="${title}">` +
    `<table><caption>${title}</caption><thead><tr><th scope="col">Category</th><th scope="col">Value</th>${margin.header}</tr></thead>` +
    `<tbody>${rows}</tbody></table></div></div>`
  );
}

function renderSource(source: DatasetSource): string {
  return `<a href="${escapeHtml(source.url)}">${escapeHtml(source.publisher)}, ${escapeHtml(source.title)}</a>`;
}

function renderComparators(release: PublicDatasetRelease): string {
  if (!release.comparators.length) return "";
  const comparators = release.comparators
    .map(
      (comparator) =>
        `<section class="cms-data-figure__comparison"><p class="cms-data-figure__subheading">${escapeHtml(comparator.label)}</p><dl><div><dt>Value</dt><dd>${escapeHtml(formatDatasetValue(comparator.value, comparator.unit))}</dd></div>${comparator.marginOfError === undefined ? "" : `<div><dt>${MARGIN_HEADING}</dt><dd>±${escapeHtml(formatDatasetMargin(comparator.marginOfError, comparator.unit))}</dd></div>`}<div><dt>Period</dt><dd>${escapeHtml(comparator.period.label)}</dd></div><div><dt>Geography</dt><dd>${escapeHtml(comparator.geography.label)}</dd></div><div><dt>Adjustment</dt><dd>${escapeHtml(adjustmentLabel(comparator.adjustment))}</dd></div></dl><p>${escapeHtml(comparator.comparisonNote)}</p><p><strong>Comparison source:</strong> ${renderSource(comparator.source)}</p></section>`,
    )
    .join("");
  return `<section class="cms-data-figure__comparisons" aria-label="Reviewed comparison context"><p class="cms-data-figure__subheading">Comparison context</p>${comparators}</section>`;
}

type FigureIds = {
  chartTitle: string;
  chartDescription: string;
  chartAxis: string;
  chartUnit: string;
  chartRange: string;
  chartText: string;
  disclosure: string;
};

function figureIds(blockId: string): FigureIds {
  const prefix = `data-figure-${blockId}`;
  return {
    chartTitle: `${prefix}-chart-title`,
    chartDescription: `${prefix}-chart-description`,
    chartAxis: `${prefix}-chart-axis`,
    chartUnit: `${prefix}-chart-unit`,
    chartRange: `${prefix}-chart-range`,
    chartText: `${prefix}-chart-text`,
    disclosure: `${prefix}-details`,
  };
}

function renderNotes(release: PublicDatasetRelease, options: DataFigureOptions): { html: string; summary: string } {
  const comparisons = options.comparisons === false ? "" : renderComparators(release);
  if (options.method === false)
    return {
      html: comparisons && `<div class="cms-data-figure__method">${comparisons}</div>`,
      summary: "View comparisons",
    };
  return {
    html: `<section class="cms-data-figure__method" aria-label="Method and source notes"><p class="cms-data-figure__subheading">Method and source notes</p><p>${escapeHtml(release.methodNote)}</p>${comparisons}</section>`,
    summary: "View method and source notes",
  };
}

/** The chart, the source values and the notes: all of them, or the one part that the options name with its notes. */
/**
 * A plugin embed in place of the chart. The box has its height before the frame loads, so the page does not move.
 * The chart text, source and table around it are Boardwalk's, so they stay when the frame does not load.
 */
function renderEmbed(ids: FigureIds, release: PublicDatasetRelease, data: DataFigureData, origin: string): string {
  const { plugin, id, size = "medium" } = data.embed!;
  return (
    `<div class="cms-data-figure__chart"><iframe class="cms-data-figure__embed cms-data-figure__embed--${size}" src="${escapeHtml(origin + pluginEmbedHref(plugin, id, data.datasetId))}" title="${escapeHtml(release.label)} chart" aria-describedby="${ids.chartText}" sandbox="" referrerpolicy="no-referrer" loading="lazy"></iframe>` +
    `<p class="cms-data-figure__chart-text" id="${ids.chartText}">${escapeHtml(release.chartText)}</p></div>`
  );
}

function renderDetails(ids: FigureIds, release: PublicDatasetRelease, data: DataFigureData, origin: string): string {
  const { display, options = {} } = data;
  const { only } = options;
  const chart =
    only && only !== "chart" ? "" : data.embed ? renderEmbed(ids, release, data, origin) : renderChart(ids, release);
  const categories = options.breakdowns === false ? [] : (release.breakdowns ?? []);
  const table =
    only && only !== "table"
      ? ""
      : renderTable(release) + categories.map((breakdown) => renderBreakdown(breakdown, release.unit)).join("");
  const notes = renderNotes(release, options);
  const noteDetails =
    notes.html &&
    `<details class="cms-data-figure__details"><summary>${notes.summary}</summary>${notes.html}</details>`;
  // One chosen part is always open, so the compact form has nothing left to fold.
  if (only) return chart + table + noteDetails;
  // A frame inside closed details would load only when a reader opens them, so an embed always shows.
  if (display === "compact" && !data.embed) {
    const parts = !notes.html
      ? "chart and source values"
      : options.method === false
        ? "chart, source values and comparisons"
        : "chart, source values and method";
    return `<details class="cms-data-figure__details" id="${ids.disclosure}"><summary>View ${parts}</summary>${chart}${table}${notes.html}</details>`;
  }
  return `${chart}<details class="cms-data-figure__details" id="${ids.disclosure}"><summary>View source values</summary>${table}</details>${noteDetails}`;
}

/** The chart of an approved release with its values and dates, for a page that Boardwalk draws in place of a plugin embed. */
export function renderDatasetChart(projection: DatasetPublicProjection): string {
  if (!isDatasetPublicProjection(projection)) return FAILURE_MARKUP;
  const { release, approvedAt, datasetId } = projection;
  const tables = [
    renderTable(release),
    ...(release.breakdowns ?? []).map((breakdown) => renderBreakdown(breakdown, release.unit)),
  ];
  return (
    renderChart(figureIds(datasetId), release) +
    `<details><summary>Values and dates</summary>` +
    `<p>${escapeHtml(release.period.label)}. Approved ${escapeHtml(formatDatasetDate(approvedAt))}.</p>${tables.join("")}</details>`
  );
}

/** Render one admitted public projection. Invalid or mismatched input emits no dataset fields. */
export function renderDataFigure(
  blockId: string,
  data: DataFigureData,
  projection: DatasetPublicProjection | null | undefined,
  headingLevel = 2,
  /** The public site origin, for HTML shown on another origin such as the Boardwalk preview. */
  downloadOrigin = "",
): string {
  if (
    !validDatasetId(blockId) ||
    !isDataFigureData(data, true) ||
    !isDatasetPublicProjection(projection) ||
    !matchesBlock(data, projection)
  )
    return FAILURE_MARKUP;

  const release = projection.release;
  const ids = figureIds(blockId);
  const heading = Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 2;
  const options = data.options ?? {};
  const ownHeading = options.heading?.trim();
  const introduction = options.introduction?.trim();
  const showNumber = !options.only || options.only === "number";
  const correction =
    release.changeKind === "correction"
      ? `<span>Corrected ${escapeHtml(formatDatasetDate(projection.approvedAt))}: ${escapeHtml(release.changeNote)}</span>`
      : "";
  const nextRelease = release.nextReleaseOn
    ? `<span>Next release expected ${escapeHtml(formatDatasetDate(release.nextReleaseOn))}</span>`
    : "";
  const margin =
    release.marginOfError === undefined || !showNumber
      ? ""
      : `<p class="cms-data-figure__context">Margin of error: plus or minus ${escapeHtml(formatDatasetMargin(release.marginOfError, release.unit))}, at the 90% confidence level.</p>`;
  const creditNote = release.reuse.note.trim();
  const creditLabel = /^credits?\b/i.test(creditNote) ? "" : "<strong>Credit:</strong> ";
  const credit = creditNote ? `<p class="cms-data-figure__credit">${creditLabel}${escapeHtml(creditNote)}</p>` : "";
  // The files of the revision this figure shows, so the download matches it byte for byte.
  const license = release.reuse.license?.trim();
  const downloads =
    options.downloads !== false && datasetReleaseDownloadable(release.reuse)
      ? `<p class="cms-data-figure__downloads"><strong>Download the data:</strong> ` +
        `<span class="cms-data-figure__download-links"><a href="${escapeHtml(downloadOrigin + datasetDownloadHref(projection, "csv"))}" download>CSV</a> ` +
        `<a href="${escapeHtml(downloadOrigin + datasetDownloadHref(projection, "json"))}" download>JSON</a></span>` +
        `${license ? ` <span>License: ${escapeHtml(license)}</span>` : ""}</p>`
      : "";

  return (
    `<figure class="cms-data-figure cms-data-figure--${data.display}" data-dataset-id="${escapeHtml(projection.datasetId)}" data-release-id="${escapeHtml(projection.releaseId)}">` +
    `<h${heading}>${escapeHtml(ownHeading || release.label)}</h${heading}>` +
    `${introduction ? `<p class="cms-data-figure__introduction">${escapeHtml(introduction)}</p>` : ""}` +
    `${showNumber ? `<p class="cms-data-figure__value">${escapeHtml(formatDatasetValue(release.value, release.unit))}</p>` : ""}${margin}` +
    // An own heading does not replace the name of the measure.
    `<p class="cms-data-figure__context">${ownHeading ? `<span>${escapeHtml(release.label)}</span>` : ""}<span>${escapeHtml(release.period.label)}</span><span>${escapeHtml(release.geography.label)}</span><span>${escapeHtml(adjustmentLabel(release.adjustment))}</span></p>` +
    `${renderDetails(ids, release, data, downloadOrigin)}` +
    `<figcaption><p class="cms-data-figure__source"><strong>Source:</strong> ${renderSource(release.source)}</p>` +
    `<p><strong>Headline coverage:</strong> ${escapeHtml(formatDatasetCoverage(release.period))}</p>` +
    `<p class="cms-data-figure__dates"><span>Released ${escapeHtml(formatDatasetDate(release.releasedOn))}</span>` +
    `<span>Verified ${escapeHtml(formatDatasetDate(release.verifiedOn))}</span><span>Revision ${projection.revision}</span>${nextRelease}${correction}</p>${credit}${downloads}</figcaption></figure>`
  );
}

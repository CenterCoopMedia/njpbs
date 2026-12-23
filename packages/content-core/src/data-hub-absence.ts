import type { DatasetPublicProjection } from "./data-figure.ts";
import type { DatasetRelease } from "./datasets.ts";
import {
  connectedHubGuidance,
  HUB_SOURCE_DATA,
  hubCategories,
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

/** The absence figure reads the statewide rate of a school year and the rate of each grade. */
type AbsenceRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "points" | "comparators" | "source" | "breakdowns"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The state gives this series no identifier, so the Data Hub names it. */
export const HUB_ABSENCE_SERIES = "NJDOE-CHRONIC-ABSENCE-K12-STATE";
const SOURCE = "https://www.nj.gov/education/";
/** Kindergarten and grades 1 to 12, in the order of the figure. */
export const HUB_ABSENCE_GRADES = ["Kindergarten", ...Array.from({ length: 12 }, (_, index) => `Grade ${index + 1}`)];
/** The state changed which students count in the school year that ends in this year. */
const FIRST_YEAR = 2025;
const LOWEST_RATE = 1;
const HIGHEST_RATE = 60;

interface Grade {
  grade: string;
  label: string;
  rate: number;
}
interface SchoolYear {
  year: number;
  rate: number;
}
export interface HubAbsenceMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  gradeYear: string;
  gradeRates: Grade[];
  gradeSource: { name: string; url: string; checked: string };
  comparisonsPublic: HubTextComparison[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubAbsence(release: AbsenceRelease): boolean {
  return (
    release.source.seriesId === HUB_ABSENCE_SERIES &&
    release.unit === "percent" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
/** The source publishes one decimal. The lower limit catches a share such as 0.144. */
const isRate = (value: number | null): value is number =>
  value !== null && value >= LOWEST_RATE && value <= HIGHEST_RATE && Number(value.toFixed(1)) === value;
const LIMITS = `Each rate is a percent from ${LOWEST_RATE} to ${HIGHEST_RATE} with one decimal at most.`;
const schoolYear = (end: number) => `${end - 1}–${String(end).slice(2)}`;
function rates(release: AbsenceRelease): { years: SchoolYear[]; grades: Grade[] } | string {
  const year = Number(release.period.end.slice(0, 4));
  // A field path before the colon marks that field in Boardwalk.
  if (release.period.start !== `${year - 1}-07-01` || release.period.end !== `${year}-06-30` || year < FIRST_YEAR)
    return `period: The Data Hub absence rate needs one school year, from July 1 to June 30. The first one is ${schoolYear(FIRST_YEAR)}, because the state changed which students count in that year.`;
  if (!release.source.url.startsWith(SOURCE))
    return `source.url: The Data Hub absence rate needs a page that starts with ${SOURCE}.`;
  const years = release.points.map((point) => ({ year: Number(point.period.slice(0, 4)), rate: point.value }));
  if (
    years.length < (year === FIRST_YEAR ? 1 : 2) ||
    release.points.some((point) => !point.period.endsWith("-06-30")) ||
    years[0].year < FIRST_YEAR ||
    years.some((row, index) => !isRate(row.rate) || (index > 0 && row.year !== years[index - 1].year + 1)) ||
    years.at(-1)!.year !== year
  )
    return `points: The Data Hub absence rate needs the statewide rate of the school year and of the year before, with no year missing and no year before ${schoolYear(FIRST_YEAR)}. Date each rate June 30 of its school year. ${LIMITS}`;
  if (years.at(-1)!.rate !== release.value)
    return "value: The absence rate must equal the rate of the newest school year.";
  const rows = hubCategories(release)?.rows ?? [],
    grades = HUB_ABSENCE_GRADES.map((label, index) => ({
      grade: index ? String(index) : "K",
      label,
      rate: rows.find((row) => row.label === label)?.value ?? null,
    }));
  if (rows.length !== grades.length || !grades.every((row) => isRate(row.rate)))
    return `breakdowns: The Data Hub absence rate needs the statewide rate of each grade in the school year. Use these ${grades.length} categories: ${HUB_ABSENCE_GRADES.join(", ")}. ${LIMITS}`;
  const byGrade = (grades as Grade[]).map((row) => row.rate);
  if (release.value < Math.min(...byGrade) || release.value > Math.max(...byGrade))
    return "breakdowns: The statewide rate must be between the lowest and the highest rate of the grades. Check that all rates are for the same school year.";
  if (release.comparators.length)
    return "comparators: The Data Hub absence rate compares the school year with the year before, from the observations. It shows no other comparison. Remove the comparisons.";
  return hubReuseProblem(release.reuse) ?? { years: years as SchoolYear[], grades: grades as Grade[] };
}
/** Staff message for an absence release the Hub cannot show, or null. */
export function hubAbsenceProblem(release: AbsenceRelease): string | null {
  const result = isHubAbsence(release) ? rates(release) : null;
  return typeof result === "string" ? result : null;
}

const percent = (value: number) => `${value.toFixed(1)}%`;

/** Replace the compiled absence record and its row in the table for browsers without JavaScript. */
export function applyHubAbsence(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const result = rates(release);
  if (typeof result === "string") throw new Error(result);
  const { years, grades } = result,
    now = years.at(-1)!,
    before = years.at(-2),
    span = schoolYear(now.year);
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "schoolabsence");
  const { nextCheck, nextReleaseLabel, ...built } = seed.metrics[index];
  const builtComparisons: HubTextComparison[] = built.comparisonsPublic;
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  // The compiled check is for the school year after the compiled one.
  const planned = now.year === FIRST_YEAR && nextCheck > release.releasedOn;
  const newer = (previous: SchoolYear): Partial<HubAbsenceMetric> => {
    const change = Number((now.rate - previous.rate).toFixed(1)),
      size = `${Math.abs(change).toFixed(1)} percentage point${Math.abs(change) > 1 ? "s" : ""}`,
      from = schoolYear(previous.year),
      changed = schoolYear(FIRST_YEAR);
    return {
      insight: `The statewide rate was ${percent(now.rate)} in ${span}, ${change === 0 ? `the same as in ${from}` : `${size} ${change > 0 ? "higher" : "lower"} than the ${percent(previous.rate)} in ${from}`}. The state changed which students count in ${changed}, so rates before that year are not directly comparable.`,
      exportNotes: [
        `From ${changed}, minimum membership changed from 45 to 90 days; qualifying inactive records are included. Rates before ${changed} are not directly comparable.`,
        built.exportNotes[1],
      ],
      comparisonsPublic: [
        {
          label: `${from} statewide rate`,
          value: percent(previous.rate),
          detail: `Same inclusion rules as ${span}`,
          period: from,
          kind: "historical",
          sourceUrl,
        },
        {
          label: `Change from ${from} to ${span}`,
          value: change === 0 ? "No change" : `${change > 0 ? "+" : "−"}${size}`,
          detail: `${percent(now.rate)} minus ${percent(previous.rate)}; not a relative percentage change`,
          period: `${from} to ${span}`,
          kind: "difference",
          sourceUrl,
        },
        ...builtComparisons
          .filter((row) => row.kind === "methodology")
          .map((row) => ({ ...row, label: `Rates before ${changed}`, period: `Before ${changed}` })),
      ],
    };
  };
  const metric: HubAbsenceMetric = {
    ...built,
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : planned
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: now.rate,
    display: percent(now.rate),
    period: `${span} school year`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    chartTitle: `Chronic absenteeism by grade, ${span}`,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    gradeYear: span,
    gradeRates: grades,
    gradeSource: { name: source, url: sourceUrl, checked: release.verifiedOn },
    ...(before ? newer(before) : {}),
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string }) => {
    if (row.dataset !== "schoolabsence") return [row];
    if (!release.nextReleaseOn) return planned ? [row] : [];
    const next = `${schoolYear(now.year + 1)} chronic absence rate`;
    return [{ ...row, date: release.nextReleaseOn, label: next, type: "confirmed", publicLabel: next }];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Students chronically absent<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { ink: string; secondary: string; grid: string; data: string; highlight: string };
/** The built embed already holds the chart colors, in drawing order. */
function builtPalette(shell: string): Palette {
  const svg = /<svg class="absence-grade-svg"[\s\S]*?<\/svg>/.exec(shell)![0],
    first = (pattern: RegExp) => pattern.exec(svg)![1];
  return {
    grid: first(/<line [^>]*?stroke="([^"]+)"/),
    secondary: first(/<text [^>]*?fill="([^"]+)"/),
    ink: first(/<text [^>]*?fill="([^"]+)" text-anchor="end"/),
    data: first(/<rect [^>]*?fill="([^"]+)"/),
    highlight: first(/<line [^>]*?stroke="([^"]+)"[^>]*stroke-dasharray/),
  };
}
/** absChartSVG in the reader; a test holds them equal. */
function chart({ gradeRates: rows, gradeYear, value }: HubAbsenceMetric, color: Palette): string {
  const left = 128,
    right = 394,
    top = 58,
    step = 31,
    width = 460,
    bottom = top + rows.length * step,
    high = Math.max(...rows.map((row) => row.rate)),
    tick = high > 30 ? 10 : 5,
    max = Math.ceil(high / tick) * tick,
    at = (rate: number) => left + ((right - left) * rate) / max,
    f = (number: number) => number.toFixed(1);
  const text = (x: number, y: number, label: string, size: number, weight: number, anchor: string, fill: string) =>
    `<text x="${f(x)}" y="${f(y)}" fill="${fill}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" font-family="PBS Sans,Avenir Next,Segoe UI,Arial,sans-serif">${label}</text>`;
  const line = (x: number, y1: number, y2: number, stroke: string, size: number, dashes = "") =>
    `<line x1="${f(x)}" y1="${f(y1)}" x2="${f(x)}" y2="${f(y2)}" stroke="${stroke}" stroke-width="${size}" ${dashes}/>`;
  let marks = "";
  for (let n = 0; n <= max; n += tick) {
    marks += line(at(n), top - 6, bottom, color.grid, 1);
    marks += text(at(n), bottom + 24, `${n}%`, 16, 500, n ? "middle" : "start", color.secondary);
  }
  for (const [index, row] of rows.entries()) {
    const y = top + index * step;
    marks += text(left - 10, y + 21, row.label, 17, 560, "end", color.ink);
    marks += `<rect x="${left}" y="${y + 5}" width="${f(at(row.rate) - left)}" height="20" fill="${color.data}"><title>${row.label}: ${percent(row.rate)} chronically absent in ${gradeYear}</title></rect>`;
    marks += text(width - 4, y + 21, percent(row.rate), 17, 700, "end", color.ink);
  }
  marks += line(at(value), top - 12, bottom + 4, color.highlight, 2.5, 'stroke-dasharray="6 4"');
  const place = Math.min(at(value), width - 110);
  marks += text(place, top - 20, `K–12 statewide rate: ${percent(value)}`, 15, 700, "middle", color.ink);
  const description = `${gradeYear} share of New Jersey public-school students chronically absent, by grade: ${rows.map((row) => `${row.label} ${f(row.rate)} percent`).join(", ")}. Dashed reference line: ${f(value)} percent for all students in grades K–12. Zero-based scale.`;
  return `<svg class="absence-grade-svg" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${bottom + 50}" viewBox="0 0 ${width} ${bottom + 50}" role="img" aria-labelledby="absence-grade-export-title absence-grade-export-desc"><title id="absence-grade-export-title">Chronic absenteeism by grade, ${gradeYear}, with the K–12 statewide rate</title><desc id="absence-grade-export-desc">${description}</desc>${marks}</svg>`;
}
/** absGradeHTML in the reader. */
function gradeSection(metric: HubAbsenceMetric, color: Palette): string {
  const { gradeRates: rows, gradeSource, gradeYear } = metric,
    rate = percent(metric.value),
    all = rows.map((row) => row.rate),
    high = Math.max(...all),
    low = Math.min(...all);
  const at = (wanted: number) =>
    rows
      .filter((row) => row.rate === wanted)
      .map((row) => row.label.toLowerCase())
      .join(", ")
      .replace(/, ([^,]*)$/, " and $1");
  return `<div class="absence-grade"><h4>Chronic absenteeism by grade, ${gradeYear}</h4><p class="v10-table-note">Each bar is the statewide share of students in that grade who were chronically absent. The dashed line is the ${rate} rate for all students in grades K–12, not a grade. Rates were highest in ${at(high)} (${percent(high)}) and lowest in ${at(low)} (${percent(low)}). Pre-kindergarten is not included.</p><div class="absence-grade-plot">${chart(metric, color)}</div><details class="absence-grade-details"><summary>Show grade rates as a table</summary><div class="v10-table-wrap"><table class="v10-reference-table absence-grade-table"><caption>Students chronically absent by grade, New Jersey, ${gradeYear}</caption><thead><tr><th scope="col">Grade</th><th scope="col">Chronically absent</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${row.label}</th><td>${percent(row.rate)}</td></tr>`).join("")}</tbody><tfoot><tr><th scope="row">All students, grades K–12</th><td>${rate}</td></tr></tfoot></table></div></details><p class="v10-table-note">Source: <a href="${hubEscape(gradeSource.url)}" target="_blank" rel="noopener noreferrer">${hubEscape(gradeSource.name)}<span class="sr-only"> (opens in new tab)</span></a>.</p></div>`;
}

/** Put one Hub record into the built embed document for the same view. */
export const hubAbsenceEmbed = (shell: string, metric: HubAbsenceMetric, view: "chart" | "number"): string =>
  hubTextEmbed(shell, metric, view, view === "chart" ? { lead: gradeSection(metric, builtPalette(shell)) } : {});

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
import type { HubTextComparison } from "./data-hub-text-embed.ts";
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

/** The graduation figure reads the rate of each class in a row and the newest class by student group. */
type GraduationRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "points" | "comparators" | "source" | "breakdowns"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The state gives this series no identifier, so the Data Hub names it. */
export const HUB_GRADUATION_SERIES = "NJDOE-GRADUATION-4YEAR-STATE";
export const HUB_GRADUATION_SOURCE = "https://www.nj.gov/education/";
/** The state's own group names. */
export const HUB_GRADUATION_GROUPS = ["Economically disadvantaged", "Students with disabilities"];
/** A phone has room for six years below the chart. */
const CLASSES_SHOWN = 6;
const FEWEST_CLASSES = 3;
/** A larger change is more likely another measure, and the axis has no room for its label. */
const LARGEST_CHANGE = 9.9;

interface Class {
  year: number;
  rate: number;
}
interface Group {
  label: string;
  rate: number;
}
export interface HubGraduationMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  cohortRates: Class[];
  cohortGroupRates: Group[];
  comparisonsPublic: HubTextComparison[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubGraduation(release: GraduationRelease): boolean {
  return (
    release.source.seriesId === HUB_GRADUATION_SERIES &&
    release.unit === "percent" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
/** The source publishes one decimal. The lower limit catches a share such as 0.918. */
const isRate = (value: number | null): value is number =>
  value !== null && value >= 10 && value <= 100 && Number(value.toFixed(1)) === value;
const since = (row: Class, base: Class) => Number((row.rate - base.rate).toFixed(1));
function classes(release: GraduationRelease): Class[] | string {
  const year = Number(release.period.end.slice(0, 4));
  // A field path before the colon marks that field in Boardwalk.
  if (release.period.start !== `${year - 1}-07-01` || release.period.end !== `${year}-06-30`)
    return "period: The Data Hub graduation rate needs a period from July 1 to June 30, the last school year of the newest class.";
  if (!release.source.url.startsWith(HUB_GRADUATION_SOURCE))
    return `source.url: The Data Hub graduation rate needs a page that starts with ${HUB_GRADUATION_SOURCE}.`;
  const all = release.points.map((point) => ({ year: Number(point.period.slice(0, 4)), rate: point.value }));
  if (
    all.length < FEWEST_CLASSES ||
    release.points.some((point) => !point.period.endsWith("-06-30")) ||
    all.some((row, index) => !isRate(row.rate) || (index > 0 && row.year !== all[index - 1].year + 1)) ||
    all.at(-1)!.year !== year
  )
    return `points: The Data Hub graduation rate needs the rate of each class in a row, for ${FEWEST_CLASSES} classes or more, to the class of the period. Date each rate June 30 of its class year. Each rate is a percent from 10 to 100 with one decimal at most.`;
  const shown = (all as Class[]).slice(-CLASSES_SHOWN);
  if (shown.at(-1)!.rate !== release.value)
    return "value: The graduation rate must equal the rate of the newest class.";
  if (shown.some((row) => Math.abs(since(row, shown[0])) > LARGEST_CHANGE))
    return `points: A class differs from the class of ${shown[0].year} by more than ${LARGEST_CHANGE} percentage points. Check that every class uses the state four-year rate.`;
  const rows = hubCategories(release)?.rows ?? [];
  if (
    rows.length !== HUB_GRADUATION_GROUPS.length ||
    !HUB_GRADUATION_GROUPS.every((label) => rows.some((row) => row.label === label && isRate(row.value)))
  )
    return `breakdowns: The Data Hub graduation rate needs the rate of each student group in the newest class. Use these ${HUB_GRADUATION_GROUPS.length} categories: ${HUB_GRADUATION_GROUPS.join(", ")}. Each rate is a percent from 10 to 100 with one decimal at most.`;
  if (release.comparators.length)
    return "comparators: The Data Hub graduation rate compares the newest class with earlier classes, from the observations. It shows no other comparison. Remove the comparisons.";
  return hubReuseProblem(release.reuse) ?? shown;
}
/** Staff message for a graduation release the Hub cannot show, or null. */
export function hubGraduationProblem(release: GraduationRelease): string | null {
  const result = isHubGraduation(release) ? classes(release) : null;
  return typeof result === "string" ? result : null;
}

const percent = (value: number) => `${value.toFixed(1)}%`;
const signed = (value: number) => (value > 0 ? "+" : value < 0 ? "−" : "") + Math.abs(value).toFixed(1);
const points = (value: number) => `percentage point${Math.abs(value) > 1 ? "s" : ""}`;
const moved = (value: number) => (value === 0 ? "no change" : `${signed(value)} ${points(value)}`);

/** Replace the compiled graduation record and its row in the table for browsers without JavaScript. */
export function applyHubGraduation(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const rows = classes(release);
  if (typeof rows === "string") throw new Error(rows);
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "graduation");
  const { nextCheck, nextReleaseLabel, ...built } = seed.metrics[index];
  const first = rows[0],
    last = rows.at(-1)!,
    change = since(last, first),
    groups = HUB_GRADUATION_GROUPS.map((label) => ({
      label,
      rate: hubCategories(release)!.rows.find((row) => row.label === label)!.value,
    }));
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  const metric: HubGraduationMetric = {
    ...built,
    // The compiled groups belong to the compiled class.
    cohortGroupRates2025: undefined,
    // The compiled date holds until the source publishes again.
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : String(nextCheck) > release.releasedOn
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: last.rate,
    display: percent(last.rate),
    period: `Class of ${last.year} · state four-year adjusted cohort`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `New Jersey state-calculated four-year adjusted cohort graduation rate for the class of ${last.year}, and comparable class-of-${first.year} through class-of-${last.year} results.`,
    insight: `The state four-year graduation rate was ${percent(last.rate)} for the class of ${last.year}, ${change === 0 ? "the same as" : `${Math.abs(change).toFixed(1)} ${points(change)} ${change > 0 ? "higher" : "lower"} than`}${change === 0 ? "" : ` the ${percent(first.rate)}`} for the class of ${first.year}. Rates reflect the same state calculation, not federal or five-year cohort rates.`,
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    chartTitle: `New Jersey four-year graduation-rate change since class of ${first.year}`,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    comparisonMode: "state_four_year_cohort_with_group_toggle",
    cohortRates: rows,
    cohortGroupRates: [{ label: "Statewide", rate: last.rate }, ...groups],
    cohortSources: { trend: sourceUrl, groups: sourceUrl },
    comparisonsPublic: [
      {
        label: `Class of ${first.year} · state four-year rate`,
        value: percent(first.rate),
        detail: "Same state-version calculation and four-year cohort duration",
        period: String(first.year),
        kind: "historical",
        sourceUrl,
      },
      {
        label: `Change from class of ${first.year} to ${last.year}`,
        value: change === 0 ? "No change" : moved(change),
        detail: `${percent(last.rate)} minus ${percent(first.rate)}; not a relative percentage change`,
        period: `Classes of ${first.year}–${last.year}`,
        kind: "difference",
        sourceUrl,
      },
      ...groups.map((group) => ({
        label: `${last.year} ${group.label[0].toLowerCase()}${group.label.slice(1)}${group.label.startsWith("Students") ? "" : " students"}`,
        value: percent(group.rate),
        detail: "State-version four-year cohort; students can appear in multiple group classifications",
        period: String(last.year),
        kind: "student_group",
        sourceUrl,
      })),
    ],
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${metric.display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">Four-year high school graduation rate<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

type Palette = { ink: string; muted: string; grid: string; data: string; accent: string };
/** The built embed already holds the chart colors. Its last class has the accent color. */
function builtPalette(shell: string): Palette {
  const wide = /<svg class="graduation-svg"[\s\S]*?<\/svg>/.exec(shell)![0],
    dots = [...wide.matchAll(/<circle [^>]*r="7" fill="([^"]+)"/g)].map((match) => match[1]);
  return {
    ink: /<text [^>]*font-weight="740"[^>]*fill="([^"]+)"/.exec(wide)![1],
    muted: /<text [^>]*fill="([^"]+)"/.exec(wide)![1],
    grid: /<line [^>]*stroke="([^"]+)"/.exec(wide)![1],
    data: dots[0],
    accent: dots.at(-1)!,
  };
}
type Point = [number, number];
/** gradScale in the reader. */
function scaleOf(rows: Class[]) {
  const tenths = rows.map((row) => Math.round(since(row, rows[0]) * 10)),
    high = Math.max(...tenths),
    low = Math.min(...tenths),
    fell = tenths.some((value, index) => index > 0 && value < tenths[index - 1]);
  const up = (size: number) => Math.ceil(high / size + 0.2),
    down = (size: number) => (fell ? Math.ceil(-low / size + 0.6) : 0);
  const step = [3, 5, 10, 20, 30, 50, 100].find((size) => up(size) + down(size) <= 5)!;
  return {
    max: (up(step) * step) / 10,
    low: (-down(step) * step) / 10,
    ticks: Array.from({ length: up(step) + down(step) + 1 }, (_, index) => ((index - down(step)) * step) / 10),
  };
}
/** gradLabelPlace in the reader. */
function labelPlace(coords: Point[], index: number, label: string, phone: boolean): [number, 1 | -1, string] {
  const [x, y] = coords[index],
    half = label.length * (phone ? 4.1 : 4.4),
    room = phone ? 11.5 : 17;
  const rise = (other?: Point) => (other ? ((y - other[1]) / Math.abs(other[0] - x)) * half : 0),
    left = rise(coords[index - 1]),
    right = rise(coords[index + 1]);
  if (left <= room && right <= room) return [x, -1, "middle"];
  if (right > room && 2 * left <= room) return [x + 4, -1, "end"];
  if (index < coords.length - 1 && 2 * right <= room) return [x - 4, -1, "start"];
  return [x, 1, "middle"];
}
/** The wide and the phone drawing of gradChartSVG in the reader; a test holds them equal. */
function chart(rows: Class[], phone: boolean, color: Palette): string {
  const left = phone ? 76 : 135,
    right = phone ? 368 : 880,
    top = phone ? 20 : 50,
    bottom = phone ? 270 : 310,
    { max, low, ticks } = scaleOf(rows);
  const y = (value: number) => bottom - ((value - low) / (max - low)) * (bottom - top);
  const text = (x: number, at: number, value: string, size: number, weight: number, anchor: string, fill: string) =>
    `<text x="${x}" y="${at}" font-family="PBS Sans,Arial,sans-serif" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" fill="${fill}">${value}</text>`;
  let marks = "";
  for (const tick of ticks) {
    const at = y(tick);
    marks += `<line x1="${left}" y1="${at.toFixed(1)}" x2="${right}" y2="${at.toFixed(1)}" stroke="${color.grid}" stroke-width="1"/>`;
    marks += text(left - (phone ? 10 : 15), at + 5, `${signed(tick)} pp`, phone ? 16 : 18, 550, "end", color.muted);
  }
  const coords = rows.map((row, index): Point => [
    left + ((right - left) * index) / (rows.length - 1),
    y(since(row, rows[0])),
  ]);
  marks += `<path d="${coords.map(([x, at], index) => `${index ? "L" : "M"}${x.toFixed(2)} ${at.toFixed(2)}`).join(" ")}" stroke="${color.data}" stroke-width="4.5" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`;
  for (const [index, row] of rows.entries()) {
    const [x, at] = coords[index],
      change = since(row, rows[0]);
    marks += `<circle cx="${x}" cy="${at}" r="7" fill="${index === rows.length - 1 ? color.accent : color.data}" stroke="white" stroke-width="2"><title>${row.year}: ${percent(row.rate)} state four-year graduation rate; ${change === 0 ? "+0.0" : signed(change)} percentage points since ${rows[0].year}</title></circle>`;
    marks += text(x, bottom + (phone ? 30 : 45), String(row.year), phone ? 18 : 20, 600, "middle", color.muted);
    if (phone && rows.length > 4 && (rows.length - 1 - index) % 2) continue;
    const label = `${signed(change)} pp`,
      [labelX, side, anchor] = labelPlace(coords, index, label, phone);
    const labelY = at + (side < 0 ? -(phone ? 16 : 21) : phone ? 28 : 33);
    marks += text(labelX, labelY, label, phone ? 17 : 18, 740, anchor, color.ink);
  }
  const id = `graduation-embed-trend${phone ? "-phone" : ""}`,
    W = phone ? 400 : 990,
    H = phone ? 312 : 400;
  const rates = rows
    .map(
      (row, index) =>
        `${row.year} ${index ? "" : "state four-year adjusted cohort graduation rate "}${row.rate.toFixed(1)} percent`,
    )
    .join(", ");
  return `<svg class="${phone ? "hub-phone-svg" : "graduation-svg"}" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-title ${id}-desc"><title id="${id}-title">State four-year graduation rates, cohort trend since ${rows[0].year}</title><desc id="${id}-desc">${rates}. The chart plots percentage-point change since the ${rows[0].year} cohort, not a zero-based absolute rate. Graduates all earn state-endorsed diplomas.</desc>${marks}</svg>`;
}

/** Put one Hub record into the built embed document for the same view. */
export function hubGraduationEmbed(shell: string, metric: HubGraduationMetric, view: "chart" | "number"): string {
  const rows = metric.cohortRates,
    first = rows[0],
    before = rows.at(-2)!,
    last = rows.at(-1)!;
  const out = (url: string, label: string) =>
    `<a href="${hubEscape(url)}" target="_blank" rel="noopener noreferrer">${hubEscape(label)}<span class="sr-only"> (opens in new tab)</span></a>`;
  const trend = () => {
    const color = builtPalette(shell);
    return `<section class="history-block v7-history graduation-figure" data-graduation-instance="embed"><p><strong>Class of ${last.year}: ${percent(last.rate)}</strong> · ${moved(since(last, before))} since the class of ${before.year} and ${moved(since(last, first))} since the class of ${first.year}.</p>
     
     <div class="graduation-panel"><div class="graduation-chart-panel"><h4>How have state four-year graduation rates changed?</h4><p class="graduation-chart-subtitle">Class of ${first.year} through ${last.year} · change in percentage points</p><div class="graduation-chart-scroll">${chart(rows, false, color)}${chart(rows, true, color)}</div><p>The zero reference is the class of ${first.year} rate (${percent(first.rate)}). This chart shows percentage-point change since that cohort, not a zero graduation rate.</p><div class="graduation-table-scroll"><table class="graduation-exact-table"><caption>NJ state-version four-year graduation rate by cohort</caption><thead><tr><th scope="col">Graduating class</th><th scope="col">State four-year rate</th><th scope="col">Change since ${first.year}</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${row.year}</th><td>${percent(row.rate)}</td><td>${signed(since(row, first))} pp</td></tr>`).join("")}</tbody></table></div><p>${out(metric.sourceUrl, "Official NJDOE source for this view")}</p></div></div>
     <details class="v7-source-notes"><summary>Definition and limitations</summary><p>${hubEscape(metric.methodNote)}</p></details>
   </section>`;
  };
  const { approvedOn } = metric.datasetRelease;
  const main = `<main><h1>${hubEscape(metric.title)}</h1><p><strong>${metric.display}</strong> · ${metric.period}</p>${view === "chart" ? trend() : `<p>Class of ${last.year} state four-year adjusted cohort rate: ${percent(last.rate)}.</p>`}<footer><p>${hubEscape(metric.methodNote)}</p><p>Source: ${out(metric.sourceUrl, metric.source)}.</p><p>Source checked ${hubDateLabel(metric.checked)} · Published on NJ PBS${hubCredit(metric)}. Latest published figure.</p></footer><footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · ${out("https://njpbs.org/data-hub/", "NJ PBS Data Hub")}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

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
import { hubTextEmbed, type HubTextComparison } from "./data-hub-text-embed.ts";
import { PUBLIC_SITE_ORIGIN } from "./public-pages.ts";

/** The budget figure reads one enacted budget, split in two ways. */
type BudgetRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "period" | "geography" | "points" | "comparators" | "source" | "breakdowns"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** The state gives this series no identifier, so the Data Hub names it. */
export const HUB_BUDGET_SERIES = "NJOLS-APPROPRIATIONS-ACT-STATE-FUNDS";
export const HUB_BUDGET_TYPES = [
  "State aid",
  "Grants-in-aid",
  "Direct state services",
  "Capital construction",
  "Debt service",
];
/** The titles tell the two lists apart. */
export const HUB_BUDGET_LISTS = ["Spending types", "Departments and accounts"];
const SOURCES = ["https://pub.njleg.state.nj.us/", "https://www.njleg.state.nj.us/", "https://www.nj.gov/treasury/"];
const FIRST_YEAR = 2027;
/** The limits catch a total in thousands or in cents. */
const LOWEST_TOTAL = 20e9;
const HIGHEST_TOTAL = 200e9;
/** The figure draws the 6 largest departments and joins the others in one group. */
const FEWEST_DEPARTMENTS = 8;
const GROUP = "Other departments and accounts";

interface Part {
  name: string;
  valueThousands: number;
}
interface Budget {
  year: number;
  types: Part[];
  departments: Part[];
}
export interface HubBudgetMetric {
  id: string;
  title: string;
  value: number;
  display: string;
  period: string;
  checked: string;
  source: string;
  sourceUrl: string;
  methodNote: string;
  budgetScorecard: {
    fiscalYear: number;
    sourceUnits: string;
    totalThousands: number;
    spendingTypes: Part[];
    departmentAccounts: Part[];
  };
  comparisonsPublic: HubTextComparison[];
  datasetRelease: HubPublished;
  [field: string]: unknown;
}

export function isHubBudget(release: BudgetRelease): boolean {
  return (
    release.source.seriesId === HUB_BUDGET_SERIES &&
    release.unit === "usd" &&
    release.geography.level === "state" &&
    release.geography.code === "NJ"
  );
}
const isAmount = (value: number) => Number.isSafeInteger(value) && value > 0 && value % 1000 === 0;
/** The two lists of the release in thousands of dollars, or the problem with them. */
function parts({ breakdowns, value }: BudgetRelease): Pick<Budget, "types" | "departments"> | string {
  const lists = HUB_BUDGET_LISTS.map((title) => breakdowns?.find((list) => list.title === title)?.rows);
  if (breakdowns?.length !== 2 || !lists[0] || !lists[1])
    return `breakdowns: The Data Hub state budget needs two lists of categories with the titles ${HUB_BUDGET_LISTS.join(" and ")}.`;
  const [types, departments] = lists as NonNullable<(typeof lists)[number]>[];
  if (
    types.length !== HUB_BUDGET_TYPES.length ||
    !HUB_BUDGET_TYPES.every((label) => types.some((row) => row.label === label))
  )
    return `breakdowns: The list ${HUB_BUDGET_LISTS[0]} needs these ${HUB_BUDGET_TYPES.length} categories: ${HUB_BUDGET_TYPES.join(", ")}.`;
  if (
    departments.length < FEWEST_DEPARTMENTS ||
    departments.some((row) => row.label === GROUP || !/^[A-Za-z][A-Za-z ,&'’.()–-]{1,59}$/.test(row.label))
  )
    return `breakdowns: The list ${HUB_BUDGET_LISTS[1]} needs every department and account of the source, ${FEWEST_DEPARTMENTS} or more. Each name has 2 to 60 letters, spaces or common punctuation. Do not send a group with the name ${GROUP}, because the Data Hub makes it.`;
  for (const [index, rows] of [types, departments].entries()) {
    if (rows.some((row) => !isAmount(row.value)))
      return `breakdowns: Each amount in the list ${HUB_BUDGET_LISTS[index]} is above 0, in dollars and in whole thousands of dollars.`;
    if (rows.reduce((sum, row) => sum + row.value, 0) !== value)
      return `breakdowns: The list ${HUB_BUDGET_LISTS[index]} must add up to the value of the release.`;
  }
  const part = ({ label, value: amount }: { label: string; value: number }): Part => ({
    name: label,
    valueThousands: amount / 1000,
  });
  return {
    types: HUB_BUDGET_TYPES.map((label) => part(types.find((row) => row.label === label)!)),
    departments: departments.map(part),
  };
}
function budget(release: BudgetRelease): Budget | string {
  const year = Number(release.period.end.slice(0, 4)),
    { value } = release;
  // A field path before the colon marks that field in Boardwalk.
  if (release.period.start !== `${year - 1}-07-01` || release.period.end !== `${year}-06-30` || year < FIRST_YEAR)
    return `period: The Data Hub state budget needs one fiscal year, from July 1 to June 30, fiscal year ${FIRST_YEAR} or later.`;
  if (!SOURCES.some((site) => release.source.url.startsWith(site)))
    return `source.url: The Data Hub state budget needs a page that starts with ${SOURCES.join(" or ")}.`;
  if (!isAmount(value) || value < LOWEST_TOTAL || value > HIGHEST_TOTAL)
    return "value: The Data Hub state budget needs the enacted total in dollars, from 20 billion to 200 billion, in whole thousands of dollars.";
  if (release.points.length !== 1 || release.points[0].period !== release.period.end)
    return `points: The Data Hub state budget needs one observation, dated ${release.period.end}.`;
  if (release.points[0].value !== value) return "value: The state budget must equal its observation.";
  const result = parts(release);
  if (typeof result === "string") return result;
  if (release.comparators.length)
    return "comparators: The Data Hub state budget shows no comparisons. Remove the comparisons.";
  return hubReuseProblem(release.reuse) ?? { year, ...result };
}
/** Staff message for a budget release the Hub cannot show, or null. */
export function hubBudgetProblem(release: BudgetRelease): string | null {
  const result = isHubBudget(release) ? budget(release) : null;
  return typeof result === "string" ? result : null;
}

const share = (part: number, total: number) => `${((100 * part) / total).toFixed(1)}%`;

/** Replace the compiled budget record and its row in the table for browsers without JavaScript. */
export function applyHubBudget(
  html: string,
  projection: DatasetPublicProjection,
  downloadOrigin: string = PUBLIC_SITE_ORIGIN,
): string {
  const { release } = projection;
  const result = budget(release);
  if (typeof result === "string") throw new Error(result);
  const { year, types, departments } = result,
    total = release.value / 1000,
    display = `$${(release.value / 1e9).toFixed(2)} billion`,
    [first, second] = [...types].sort((a, b) => b.valueThousands - a.valueThousands);
  const seed = JSON.parse(HUB_SOURCE_DATA.exec(html)![2]);
  const index = seed.metrics.findIndex((item: { id: string }) => item.id === "statebudget");
  const { nextCheck, nextReleaseLabel, ...built } = seed.metrics[index];
  const source = `${release.source.publisher}, ${release.source.title}`,
    sourceUrl = release.source.url;
  // The compiled check is for the budget after the compiled one.
  const planned = year === FIRST_YEAR && nextCheck > release.releasedOn;
  const metric: HubBudgetMetric = {
    ...built,
    ...(release.nextReleaseOn
      ? { nextCheck: release.nextReleaseOn, nextCheckLabel: "Next release" }
      : planned
        ? { nextCheck, nextReleaseLabel }
        : {}),
    value: release.value / 1e9,
    display,
    period: `Enacted FY${year} budget (July ${year - 1}–June ${year}) · state-funded appropriations`,
    released: release.releasedOn,
    checked: release.verifiedOn,
    description: `New Jersey's enacted FY${year} state-funded appropriations, distributed by spending type and by department/account; not actual expenditures or federally funded appropriations.`,
    insight: `Enacted state-funded appropriations total ${display}. ${first.name} and ${second.name[0].toLowerCase()}${second.name.slice(1)} are the largest spending types, at ${share(first.valueThousands, total)} and ${share(second.valueThousands, total)}.`,
    keywords: built.keywords.map((word: string) => (/^FY\d{4}$/.test(word) ? `FY${year}` : word)),
    source,
    sourceUrl,
    historySource: source,
    historySourceUrl: sourceUrl,
    chartTitle: `Where New Jersey's FY${year} state-funded budget goes`,
    methodNote: release.methodNote,
    historyChartNote: release.chartText,
    budgetScorecard: {
      fiscalYear: year,
      sourceUnits: built.budgetScorecard.sourceUnits,
      totalThousands: total,
      spendingTypes: types,
      departmentAccounts: departments,
    },
    datasetRelease: hubPublished(projection, downloadOrigin),
  };
  seed.metrics[index] = metric;
  seed.releaseCalendar = seed.releaseCalendar.flatMap((row: { dataset: string }) => {
    if (row.dataset !== "statebudget") return [row];
    if (!release.nextReleaseOn) return planned ? [row] : [];
    const next = `FY${year + 1} state budget`;
    return [{ ...row, date: release.nextReleaseOn, label: next, type: "confirmed", publicLabel: next }];
  });
  const payload = JSON.stringify(seed).replace(/</g, "\\u003c");
  const row = `<tr><th scope="row">${hubEscape(metric.title)}</th><td>${display}</td><td>${metric.period}</td><td><a href="${hubEscape(sourceUrl)}">${hubEscape(source)}</a>${hubCredit(metric)}${hubDownloads(metric)}</td></tr>`;
  return hubSwap(
    hubSwap(connectedHubGuidance(html), HUB_SOURCE_DATA, (_all, open, _json, close) => open + payload + close),
    /<tr><th scope="row">State government budget<\/th>[\s\S]*?<\/tr>/,
    () => row,
  );
}

const COLORS = ["#174d73", "#26738a", "#476aa0", "#6a6687", "#587c78"];
const dollars = (thousands: number) => `$${(thousands * 1000).toLocaleString("en-US")}`;
const billions = (thousands: number) => `$${(thousands / 1e6).toFixed(2)}B`;
interface Tile {
  row: Part;
  x: number;
  y: number;
  w: number;
  h: number;
}
/** The spending types in v11BudgetTiles of the reader. */
function tiles(rows: Part[]): Tile[] {
  const [a, b, c, d, e] = rows.map((row) => row.valueThousands),
    all = a + b + c + d + e;
  const x = (100 * a) / all,
    wide = 100 - x,
    upper = (100 * b) / (b + c + d + e),
    lower = 100 - upper;
  const mid = (wide * c) / (c + d + e),
    right = wide - mid,
    cap = (lower * d) / (d + e);
  return [
    { row: rows[0], x: 0, y: 0, w: x, h: 100 },
    { row: rows[1], x, y: 0, w: wide, h: upper },
    { row: rows[2], x, y: upper, w: mid, h: lower },
    { row: rows[3], x: x + mid, y: upper, w: right, h: cap },
    { row: rows[4], x: x + mid, y: upper + cap, w: right, h: lower - cap },
  ];
}
/** v7WrapText in the reader. */
function wrap(value: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of value.split(/\s+/).filter(Boolean)) {
    if (line && `${line} ${word}`.length > max) {
      lines.push(line);
      line = word;
    } else line = `${line} ${word}`.trim();
    while (line.length > max && !line.includes(" ")) {
      lines.push(line.slice(0, max));
      line = line.slice(max);
    }
  }
  return line ? [...lines, line] : lines;
}
/** v11BudgetSVG in the reader, for the spending types; a test holds them equal. */
function picture(metric: HubBudgetMetric): string {
  const { spendingTypes: rows, totalThousands, fiscalYear } = metric.budgetScorecard,
    { credit } = metric.datasetRelease;
  const text = (x: number | string, y: number | string, value: string, size: number, more = "") =>
    `<text x="${x}" y="${y}" font-size="${size}"${more}>${hubEscape(value)}</text>`;
  const notes = [
    ...wrap(`Source: ${metric.source}.`, 110),
    ...(credit ? wrap(credit, 65) : []),
    `Source checked ${hubDateLabel(metric.checked)}. Published on NJ PBS.`,
  ];
  const height = 1016 + notes.length * 28;
  const shapes = tiles(rows).map((tile, index) => {
    const x = 65 + tile.x * 10.7,
      y = 195 + tile.y * 4.5,
      w = tile.w * 10.7,
      h = tile.h * 4.5,
      { name, valueThousands } = tile.row;
    const label =
      w > Math.max(145, name.length * 11.5 + 26) && h > 80
        ? text((x + 13).toFixed(2), (y + 32).toFixed(2), name, 20, ' font-weight="700"') +
          text((x + 13).toFixed(2), (y + 65).toFixed(2), billions(valueThousands), 25, ' font-weight="800"')
        : "";
    return `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" fill="${COLORS[index]}" stroke="#fff" stroke-width="4"/><g font-family="PBS Sans,Arial,sans-serif" fill="#fff">${label}</g>`;
  });
  const lines = rows.map(({ name, valueThousands }, index) => {
    const y = 680 + index * 39;
    return `<rect x="72" y="${y - 17}" width="16" height="16" fill="${COLORS[index]}"/>${text(101, y, name, 21, ' fill="#182d3c"')}<text x="1120" y="${y}" text-anchor="end" font-size="21" font-weight="700" fill="#182d3c">${dollars(valueThousands)} · ${share(valueThousands, totalThousands)}</text>`;
  });
  const description = `FY${fiscalYear} enacted state-funded appropriations; spending types. ${rows.map((row) => `${row.name} ${dollars(row.valueThousands)}`).join("; ")}. Source: ${metric.source}.`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="${height}" viewBox="0 0 1200 ${height}" role="img" aria-labelledby="budget-svg-title budget-svg-desc"><title id="budget-svg-title">New Jersey FY${fiscalYear} state-funded budget: spending types</title><desc id="budget-svg-desc">${hubEscape(description)}</desc><rect width="1200" height="${height}" fill="#fff"/><g font-family="PBS Sans,Arial,sans-serif"><text x="70" y="82" fill="#182d3c" font-size="42" font-weight="760">New Jersey FY${fiscalYear} state budget</text><text x="70" y="155" fill="#182d3c" font-size="62" font-weight="800">${metric.display}</text>${shapes.join("")}${lines.join("")}${text(72, 991, "Enacted state-funded appropriations, not actual spending; federal funds excluded.", 18, ' fill="#496071"')}${notes.map((note, index) => text(72, 1020 + index * 28, note, 16, ' fill="#496071"')).join("")}</g></svg>`;
}
/** The spending types in v11BudgetDisplay of the reader. */
function breakdown(metric: HubBudgetMetric): string {
  const { spendingTypes: rows, totalThousands, fiscalYear } = metric.budgetScorecard,
    part = (row: Part) => share(row.valueThousands, totalThousands);
  const description = `Spending types: ${rows.map((row) => `${row.name}, ${dollars(row.valueThousands)} (${part(row)})`).join("; ")}`;
  const map = tiles(rows)
    .map(({ row, x, y, w, h }, index) => {
      const value = w > 18 && h > 24,
        long = value && (row.name.length > 14 || row.name.split(" ").some((word) => word.length > 9));
      return `<div class="budget-tile ${w < 15 || h < 20 ? "budget-tile--small" : ""}${long ? " budget-tile--long" : ""}" style="left:${x.toFixed(5)}%;top:${y.toFixed(5)}%;width:${w.toFixed(5)}%;height:${h.toFixed(5)}%;background:${COLORS[index]}" title="${row.name}: ${dollars(row.valueThousands)} (${part(row)})">${value ? `<span>${row.name}</span><strong>${billions(row.valueThousands)}</strong><small>${part(row)}</small>` : ""}</div>`;
    })
    .join("");
  const legend = rows
    .map(
      (row, index) =>
        `<div><span class="budget-key" style="background:${COLORS[index]}"></span><span>${row.name}</span><strong>${billions(row.valueThousands)} · ${part(row)}</strong></div>`,
    )
    .join("");
  return `<div class="budget-chart-surface"><p class="budget-chart-caption">Spending types · rectangle area represents share of the ${metric.display} total</p><div class="budget-treemap" role="img" aria-label="${description}">${map}</div><div class="budget-legend">${legend}</div><div class="budget-table-scroll"><table class="budget-table"><caption>Spending types · enacted FY${fiscalYear} state-funded appropriations</caption><thead><tr><th scope="col">Category / account</th><th scope="col">Exact appropriation</th><th scope="col">Share</th></tr></thead><tbody>${rows.map((row) => `<tr><th scope="row">${row.name}</th><td>${dollars(row.valueThousands)}</td><td>${part(row)}</td></tr>`).join("")}</tbody><tfoot><tr><th scope="row">State-funded total</th><td>${dollars(totalThousands)}</td><td>100%</td></tr></tfoot></table></div><p class="v7-reading">These figures are enacted state-funded appropriations, not actual spending. Each selection categorizes the same budget; do not add both views together. Amounts in the source are reported in thousands of dollars. Federal appropriations are excluded.</p></div>`;
}

/** Put one Hub record into the built embed document for the same view. */
export function hubBudgetEmbed(shell: string, metric: HubBudgetMetric, view: "chart" | "number"): string {
  if (view === "number") return hubTextEmbed(shell, metric, view);
  const out = (url: string, label: string) =>
    `<a href="${hubEscape(url)}" target="_blank" rel="noopener noreferrer">${hubEscape(label)}<span class="sr-only"> (opens in new tab)</span></a>`;
  const { approvedOn } = metric.datasetRelease;
  const main = `<main>${picture(metric)}<h2>Exact source values — spending types</h2>${breakdown(metric)}<p>Source: ${out(metric.sourceUrl, metric.source)}. Source amounts are in thousands of dollars; tables show dollars.</p><p>${hubEscape(metric.methodNote)}</p><p>Published on NJ PBS · source reviewed ${hubDateLabel(metric.checked)}${hubCredit(metric)}. Latest published figure.</p><footer class="njpbs-figure-credit"><p>Data snapshot: <time datetime="${approvedOn}">${hubDateLabel(approvedOn)}</time> · ${out("https://njpbs.org/data-hub/", "NJ PBS Data Hub")}</p></footer></main>`;
  return hubSwap(shell, /<main>[\s\S]*<\/main>/, () => main);
}

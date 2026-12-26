import { isDataFigureData, type DataFigureData } from "./data-figure.ts";
import { formatDatasetDate, formatDatasetValue } from "./data-figure-render.ts";
import { datasetDownloadHref } from "./dataset-downloads.ts";
import {
  datasetReleaseDownloadable,
  isPublicTableRelease,
  type DatasetUnit,
  type PublicTableRelease,
} from "./datasets.ts";
import { renderLookupSearch } from "./lookup-search-render.ts";
import { escapeHtml } from "./safe-href.ts";
import { shortTableValue } from "./table-lookup-value.ts";

/** The card has the first columns of the table. The full list has all of them. */
const CARD_COLUMNS = 5;

/** "Atlantic County" from the group "Atlantic" and the label "County". A longer label stands before the name. */
function groupName(group: string, label: string): string {
  if (!label || group.toLowerCase().endsWith(label.toLowerCase())) return group;
  return /\s/.test(label) ? `${label}: ${group}` : `${group} ${label}`;
}
/** The title of the column already says what a cell counts, so "people" and "jobs" stay out of it. */
function cellValue(value: number | null | undefined, unit: DatasetUnit): string {
  if (value === null || value === undefined) return "Not given";
  return formatDatasetValue(value, unit)
    .replace(/ (people|jobs)$/, "")
    .replace(/^\$-/, "-$");
}
/** "town" inside a sentence, but "LEA" stays as it is. */
const inSentence = (label: string) => (label === label.toUpperCase() ? label : label.toLowerCase());

/** A number that waits for a choice. An empty cell would look like a fault. */
const NO_CHOICE = "–";

/** The phone layout changes the display of the rows, and some browsers then drop the meaning of the table. The roles keep it. */
function renderCard(table: PublicTableRelease, row: string): string {
  const { columns, groups, total } = table;
  const heads = [table.rowLabel, ...(groups ? [table.groupLabel ?? ""] : []), ...(total ? [total.name] : [])];
  const cell = (text = "") => `<td role="cell">${escapeHtml(text)}</td>`;
  const rows = columns.slice(0, CARD_COLUMNS).map(({ label, unit }, index) => {
    const state = total ? cell(shortTableValue(cellValue(total.values[index], unit))) : "";
    return `<tr role="row"><th scope="row" role="rowheader">${escapeHtml(label)}</th>${cell(NO_CHOICE)}${groups ? cell(NO_CHOICE) : ""}${state}</tr>`;
  });
  const titles = heads.map((label) => `<th scope="col" role="columnheader">${escapeHtml(label)}</th>`).join("");
  return (
    `<table class="table-lookup__card" role="table"><caption>${escapeHtml(total ? `Your ${row} beside ${total.name}` : `Your ${row}`)}</caption>` +
    `<thead role="rowgroup"><tr role="row">${cell()}${titles}</tr></thead>` +
    `<tbody role="rowgroup">${rows.join("")}</tbody></table>`
  );
}

/** Every row and column, with the figures of each group and the total. The card reads its numbers from here. */
function renderList(table: PublicTableRelease): string {
  const { columns, groupLabel = "", total } = table;
  const cells = (values: (number | null)[]) =>
    values.map((value, index) => `<td>${escapeHtml(cellValue(value, columns[index].unit))}</td>`).join("");
  const groups = new Map(table.groups?.map(({ name, values }) => [name, values]));
  const sections = new Map<string, string>();
  for (const { group = "", slug, name, values } of table.rows)
    sections.set(
      group,
      `${sections.get(group) ?? ""}<tr data-row="${slug}"><th scope="row">${escapeHtml(name)}</th>${cells(values)}</tr>`,
    );
  // "Atlantic" and "Atlantic County" in one source would read the same, so then each keeps its own name.
  const names = new Set([...sections.keys()].map((group) => groupName(group, groupLabel).toLowerCase()));
  const nameLabel = names.size === sections.size ? groupLabel : "";
  const head = (group: string) => {
    if (!group) return "";
    const values = groups.get(group);
    const span = values ? "" : ` colspan="${columns.length + 1}"`;
    return `<tr class="table-lookup__group"><th scope="rowgroup"${span}>${escapeHtml(groupName(group, nameLabel))}</th>${values ? cells(values) : ""}</tr>`;
  };
  const label = escapeHtml(table.label);
  const order = groupLabel ? ` by ${escapeHtml(inSentence(groupLabel))}` : "";
  return (
    `<details class="cms-data-figure__details"><summary>Full list${order} (${table.rows.length.toLocaleString("en-US")})</summary>` +
    `<div class="cms-data-figure__table-scroll table-lookup__list" tabindex="0" role="region" aria-label="${label}, full list">` +
    `<table><caption>${label}, ${escapeHtml(table.period.label)}</caption>` +
    `<thead><tr>${[table.rowLabel, ...columns.map((column) => column.label)].map((text) => `<th scope="col">${escapeHtml(text)}</th>`).join("")}</tr></thead>` +
    `${total ? `<tbody><tr class="table-lookup__group"><th scope="row">${escapeHtml(total.name)}</th>${cells(total.values)}</tr></tbody>` : ""}` +
    `${[...sections].map(([group, rows]) => `<tbody>${head(group)}${rows}</tbody>`).join("")}</table></div></details>`
  );
}

/**
 * A table dataset as a lookup: a search, one card with the numbers of the chosen row beside its group and the total,
 * and the full list, closed. The page is the same for every row, and without JavaScript it has the full list.
 * `table-lookup-controls.ts` fills the card from the list, so each number is in the page only once.
 */
export function renderTableLookup(
  blockId: string,
  data: DataFigureData,
  table: PublicTableRelease,
  headingLevel = 2,
  /** The public site origin, for HTML shown on another origin such as the Boardwalk preview. */
  downloadOrigin = "",
): string {
  if (!isDataFigureData(data, true) || !isPublicTableRelease(table) || table.datasetId !== data.datasetId)
    return '<p class="cms-data-figure__message">This table is unavailable.</p>';
  const heading = Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 2;
  const options = data.options ?? {};
  const ownHeading = options.heading?.trim();
  const introduction = options.introduction?.trim();
  const row = inSentence(table.rowLabel);
  const search = renderLookupSearch(`table-lookup-${blockId}`, {
    name: table.label,
    label: `Find your ${row}`,
    button: "Show",
    help: `Type a name, then choose your ${row} from the list.`,
  });
  const notes =
    options.method === false
      ? ""
      : `<details class="cms-data-figure__details"><summary>View method and source notes</summary><p>${escapeHtml(table.methodNote)}</p></details>`;
  const credit = table.reuse.note.trim();
  const license = table.reuse.license?.trim();
  const downloads =
    options.downloads !== false && datasetReleaseDownloadable(table.reuse)
      ? `<p class="cms-data-figure__downloads"><strong>Download the data:</strong> ` +
        `<span class="cms-data-figure__download-links"><a href="${escapeHtml(downloadOrigin + datasetDownloadHref(table, "csv"))}" download>CSV</a> ` +
        `<a href="${escapeHtml(downloadOrigin + datasetDownloadHref(table, "json"))}" download>JSON</a></span>` +
        `${license ? ` <span>License: ${escapeHtml(license)}</span>` : ""}</p>`
      : "";
  const dates = [
    `Released ${formatDatasetDate(table.releasedOn)}`,
    `Verified ${formatDatasetDate(table.verifiedOn)}`,
    `Revision ${table.revision}`,
    ...(table.nextReleaseOn ? [`Next release expected ${formatDatasetDate(table.nextReleaseOn)}`] : []),
  ];
  const context = [...(ownHeading ? [table.label] : []), table.period.label, table.geography.label];
  const spans = (items: string[]) => items.map((item) => `<span>${escapeHtml(item)}</span>`).join("");
  return (
    `<figure class="cms-data-figure table-lookup" data-dataset-id="${escapeHtml(table.datasetId)}" data-release-id="${escapeHtml(table.releaseId)}">` +
    `<h${heading}>${escapeHtml(ownHeading || table.label)}</h${heading}>` +
    `${introduction ? `<p class="cms-data-figure__introduction">${escapeHtml(introduction)}</p>` : ""}` +
    `<p class="cms-data-figure__context">${spans(context)}</p>` +
    `<div class="table-lookup__find">${search}${renderCard(table, row)}</div>${renderList(table)}${notes}` +
    `<figcaption><p class="cms-data-figure__source"><strong>Source:</strong> <a href="${escapeHtml(table.source.url)}">${escapeHtml(table.source.publisher)}, ${escapeHtml(table.source.title)}</a></p>` +
    `<p class="cms-data-figure__dates">${spans(dates)}</p>` +
    `${credit ? `<p class="cms-data-figure__credit">${/^credits?\b/i.test(credit) ? "" : "<strong>Credit:</strong> "}${escapeHtml(credit)}</p>` : ""}${downloads}</figcaption></figure>`
  );
}

/**
 * Fills a table release from a CSV file that a person downloaded. The file is untrusted: only plain names and numbers
 * leave this module, and the server checks the finished table again (`validateDatasetTableRelease`).
 */
import { csvRows } from "./data-table.ts";
import {
  compareTableRows,
  MAX_TABLE_GROUPS,
  MAX_TABLE_ROWS,
  plainNameProblem,
  tableRowSlug,
  type DatasetTableFigures,
  type DatasetTableRelease,
  type DatasetTableRow,
} from "./datasets.ts";

/** A state sheet with 91 columns and 564 rows takes less than 1 MB. */
export const MAX_TABLE_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_TABLE_FILE_COLUMNS = 200;
/** Titles above the header, group rows and a total can come with the rows. */
const MAX_FILE_ROWS = MAX_TABLE_ROWS + 200;
const HEADER_SEARCH = 20;
const MAX_PROBLEMS = 10;

/** Every problem names its row in the file, so a person can find it. */
export class TableFileError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    const more = problems.length - MAX_PROBLEMS;
    super(problems[0]);
    this.problems = [...problems.slice(0, MAX_PROBLEMS), ...(more > 0 ? [`${more} more problems`] : [])];
  }
}
export interface TableFile {
  /** A repeated title gets a number, such as "County (2)", so each title names one column. An untitled column is empty. */
  titles: string[];
  rows: { line: number; cells: string[] }[];
}

export function readTableFile(csv: string): TableFile {
  if (new TextEncoder().encode(csv).length > MAX_TABLE_FILE_BYTES)
    throw new TableFileError(["The file is larger than 2 MB. Save only the sheet with the rows."]);
  let all: string[][];
  try {
    all = csvRows(csv.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"), false, {
      maxColumns: MAX_TABLE_FILE_COLUMNS,
      maxRows: MAX_FILE_ROWS,
    });
  } catch (error) {
    throw new TableFileError([error instanceof Error ? error.message : "The file is not a CSV file."]);
  }
  // The header is the first of the rows with the most text. A title above it fills one cell, and data rows hold numbers.
  // A header can have one text cell, such as County beside the years 2024 and 2025.
  const texts = all.slice(0, HEADER_SEARCH).map((row) => {
    const values = row.map(readTableNumber).filter((value) => value !== null);
    return values.length < 2 ? 0 : values.filter((value) => value === undefined).length;
  });
  const most = Math.max(0, ...texts);
  if (!most) throw new TableFileError(["No row with column titles was found in the first 20 rows."]);
  const header = texts.indexOf(most);
  const originals = all[header].map((cell) => cell.replace(/\s+/g, " ").slice(0, 280));
  const used = new Set<string>();
  const titles = originals.map((title) => {
    if (!title) return "";
    let name = title;
    for (let copy = 2; used.has(name) || (name !== title && originals.includes(name)); copy += 1)
      name = `${title} (${copy})`;
    used.add(name);
    return name;
  });
  const rows = all
    .map((cells, index) => ({ line: index + 1, cells }))
    .slice(header + 1)
    .filter(({ cells }) => cells.some(Boolean));
  const uneven = rows.filter(({ cells }) => cells.length > titles.length);
  if (uneven.length)
    throw new TableFileError(
      uneven.map(({ line }) => `Row ${line} has more cells than the row with the column titles.`),
    );
  return { titles, rows };
}

/** A number as a spreadsheet writes it, null for an empty cell, or undefined when the text is not clear. */
export function readTableNumber(cell: string): number | null | undefined {
  const text = cell.trim();
  if (!text || /^n\/?a$/i.test(text)) return null;
  const match = /^(\()?(-)?\$?(-)?(\d{1,3}(?:,\d{3})+|\d+)?(\.\d+)?%?(\))?$/.exec(text);
  if (!match || (!match[4] && !match[5]) || Boolean(match[1]) !== Boolean(match[6])) return undefined;
  const signs = [match[1], match[2], match[3]].filter(Boolean).length;
  if (signs > 1) return undefined;
  const value = Number(`${(match[4] ?? "0").replaceAll(",", "")}${match[5] ?? ""}`);
  return signs && value ? -value : value;
}

function columnsOf(file: TableFile, titles: string[]): number[] {
  const missing = titles.filter((title) => !file.titles.includes(title));
  if (missing.length)
    throw new TableFileError(missing.map((title) => `The file has no column “${title}”. Choose the columns again.`));
  return titles.map((title) => file.titles.indexOf(title));
}
function readValues(
  row: TableFile["rows"][number],
  at: number[],
  release: Pick<DatasetTableRelease, "columns">,
  problems: string[],
): (number | null)[] {
  return at.map((index, position) => {
    const cell = row.cells[index] ?? "";
    const value = readTableNumber(cell);
    const { label, unit } = release.columns[position];
    if (value === undefined)
      problems.push(
        `Row ${row.line}, ${label}: “${cell.slice(0, 40)}” is not a number. Leave the cell empty if there is none.`,
      );
    else if (value !== null && unit === "percent" && (value < 0 || value > 100))
      problems.push(`Row ${row.line}, ${label}: a percent must be between 0 and 100.`);
    return value ?? null;
  });
}
const same = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

/** The rows and the total for the columns that `release.upload` names. Throws a list of problems, or fills everything. */
export function fillTable(
  release: DatasetTableRelease,
  file: TableFile,
): Pick<DatasetTableRelease, "rows" | "total"> & { notes: string[] } {
  const { upload } = release;
  const [id, name, ...rest] = columnsOf(file, [
    upload.id,
    upload.name,
    ...(upload.group === undefined ? [] : [upload.group]),
    ...upload.values,
  ]);
  const group = upload.group === undefined ? undefined : rest.shift();
  const problems: string[] = [];
  const rows: (DatasetTableRow & { line: number })[] = [];
  let total: DatasetTableFigures | undefined;
  for (const row of file.rows) {
    const cell = (index: number) => row.cells[index] ?? "";
    if (upload.total && same(cell(name), upload.total)) {
      if (total) problems.push(`Row ${row.line}: a second row is named “${upload.total}”.`);
      total = { name: release.geography.label || upload.total, values: readValues(row, rest, release, problems) };
      continue;
    }
    if (!cell(id)) {
      problems.push(
        `Row ${row.line}${cell(name) ? ` (${cell(name).slice(0, 80)})` : ""} has no code. Is it the total?`,
      );
      continue;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(cell(id)))
      problems.push(`Row ${row.line}: “${cell(id).slice(0, 40)}” is not a code.`);
    for (const index of group === undefined ? [name] : [name, group]) {
      const problem = plainNameProblem(cell(index));
      if (problem) problems.push(`Row ${row.line}, ${file.titles[index]}: ${problem}`);
    }
    rows.push({
      line: row.line,
      id: cell(id),
      slug: "",
      name: cell(name),
      ...(group === undefined ? {} : { group: cell(group) }),
      values: readValues(row, rest, release, problems),
    });
  }
  if (upload.total && !total) problems.push(`No row is named “${upload.total}”.`);
  if (!rows.length) problems.push("The file has no rows below the column titles.");
  if (rows.length > MAX_TABLE_ROWS)
    problems.push(
      `The file has ${rows.length.toLocaleString("en-US")} rows. Use at most ${MAX_TABLE_ROWS.toLocaleString("en-US")}.`,
    );
  const notes: string[] = [];
  // Excel drops the zeros in front of a code: 0101 becomes 101.
  const longest = Math.max(...rows.map((row) => row.id.length));
  if (rows.every((row) => /^\d+$/.test(row.id)) && rows.some((row) => row.id.length < longest)) {
    for (const row of rows) row.id = row.id.padStart(longest, "0");
    notes.push(
      `Some codes were shorter than the others, so Boardwalk put zeros in front of them, such as ${rows[0].id}.`,
    );
  }
  const ids = new Map<string, number>();
  const slugs = new Map<string, number>();
  for (const row of rows) {
    row.slug = tableRowSlug(row.name, row.group);
    if (!row.slug) problems.push(`Row ${row.line}: the name has no letters or digits.`);
    if (ids.has(row.id)) problems.push(`Rows ${ids.get(row.id)} and ${row.line} have the same code, ${row.id}.`);
    else if (row.slug && slugs.has(row.slug))
      problems.push(
        `Rows ${slugs.get(row.slug)} and ${row.line} have the same name${row.group ? " and group" : ""}, ${row.name}.`,
      );
    ids.set(row.id, row.line);
    slugs.set(row.slug, row.line);
  }
  if (new Set(rows.map((row) => row.group)).size > MAX_TABLE_GROUPS)
    problems.push(`The table has more than ${MAX_TABLE_GROUPS} groups. Check the group column.`);
  if (problems.length) throw new TableFileError(problems);
  return {
    rows: rows.sort(compareTableRows).map(({ id, slug, name, group, values }) => ({
      id,
      slug,
      name,
      ...(group === undefined ? {} : { group }),
      values,
    })),
    ...(total ? { total } : {}),
    notes,
  };
}

/** The figures of each group, from a second file with the same column titles. */
export function fillTableGroups(release: DatasetTableRelease, file: TableFile): DatasetTableFigures[] {
  const at = columnsOf(file, release.upload.values);
  const names = [...new Set(release.rows.map((row) => row.group ?? ""))].filter(Boolean).sort();
  if (!names.length) throw new TableFileError(["Read the file with the rows first."]);
  // The group names can stand in any column, but one column must have each of them once.
  const found = file.titles.map((_title, index) => {
    const lines = new Map<string, TableFile["rows"]>();
    for (const row of file.rows) {
      const cell = row.cells[index] ?? "";
      if (names.includes(cell)) lines.set(cell, [...(lines.get(cell) ?? []), row]);
    }
    return lines;
  });
  const once = (lines: (typeof found)[number]) => [...lines.values()].filter((rows) => rows.length === 1).length;
  const best = found.reduce(
    (most, lines) => ((once(lines) - once(most) || lines.size - most.size) > 0 ? lines : most),
    new Map() as (typeof found)[number],
  );
  const problems = names.flatMap((name) => {
    const count = best.get(name)?.length ?? 0;
    return count === 1 ? [] : [count ? `${name} is in the file ${count} times.` : `${name} is not in the file.`];
  });
  const groups = names.map((name) => {
    const row = best.get(name)?.[0];
    return { name, values: row ? readValues(row, at, release, problems) : [] };
  });
  if (problems.length) throw new TableFileError(problems);
  return groups;
}

export interface TableNumberChange {
  id: string;
  name: string;
  column: string;
  unitBefore: DatasetTableRelease["columns"][number]["unit"];
  unit: DatasetTableRelease["columns"][number]["unit"];
  before: number | null;
  after: number | null;
  /** The change in percent, or null when one side has no number, the first is 0 or the units differ. */
  percent: number | null;
}
/** Every line of numbers by a key that is the same in both releases: the rows, the group figures and the total. */
function tableLines({ rows, groups, total }: DatasetTableRelease): Map<string, DatasetTableFigures> {
  return new Map<string, DatasetTableFigures>([
    ...rows.map((row) => [`row ${row.id}`, { ...row, name: tableRowName(row) }] as const),
    ...(groups ?? []).map(
      (group) => [`group ${group.name}`, { ...group, name: `${group.name}, group figure` }] as const,
    ),
    ...(total ? [["total", { ...total, name: `${total.name}, total` }] as const] : []),
  ]);
}
export const tableRowName = (row: Pick<DatasetTableRow, "name" | "group">) =>
  row.group ? `${row.name}, ${row.group}` : row.name;
/** The changed numbers that both releases have. A number that appears, disappears, leaves 0 or gets another unit comes first. */
export function tableNumberChanges(from: DatasetTableRelease, to: DatasetTableRelease): TableNumberChange[] {
  const before = tableLines(from);
  const columns = to.columns.map((column) => from.columns.findIndex((item) => item.key === column.key));
  const changes: TableNumberChange[] = [];
  for (const [id, line] of tableLines(to)) {
    const old = before.get(id);
    if (!old) continue;
    to.columns.forEach((column, index) => {
      if (columns[index] < 0) return;
      const [left, right] = [old.values[columns[index]], line.values[index]];
      if (left === right) return;
      const unitBefore = from.columns[columns[index]].unit;
      const percent =
        left === null || right === null || !left || unitBefore !== column.unit
          ? null
          : (100 * (right - left)) / Math.abs(left);
      changes.push({
        id,
        name: line.name,
        column: column.label,
        unitBefore,
        unit: column.unit,
        before: left,
        after: right,
        percent,
      });
    });
  }
  const size = (change: TableNumberChange) => (change.percent === null ? Infinity : Math.abs(change.percent));
  return changes.sort((a, b) => (size(a) === size(b) ? 0 : size(b) - size(a)));
}

/** Rows across the whole table, for a comparison by hand with the source. */
export function tableSampleRows(rows: DatasetTableRow[], count = 5): DatasetTableRow[] {
  if (rows.length <= count) return rows;
  return Array.from({ length: count }, (_, index) => rows[Math.round((index * (rows.length - 1)) / (count - 1))]);
}

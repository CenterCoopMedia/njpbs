import { describe, expect, it } from "vitest";
import {
  emptyDatasetTableRelease,
  isPublicTableRelease,
  MAX_TABLE_BYTES,
  MAX_TABLE_ROWS,
  publicTableRelease,
  tableRowSlug,
  tableStructureChanges,
  validateAnyDatasetRelease,
  validateDatasetRelease,
  validateDatasetTableRelease,
  type DatasetTableRelease,
} from "../packages/content-core/src/datasets";
import {
  fillTable,
  fillTableGroups,
  MAX_TABLE_FILE_BYTES,
  readTableFile,
  readTableNumber,
  tableNumberChanges,
  tableSampleRows,
  TableFileError,
} from "../packages/content-core/src/dataset-table-file";
import { datasetDownloadCsv, datasetDownloadJson } from "../packages/content-core/src/dataset-downloads";
import { parseDataTable } from "../packages/content-core/src/data-table";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetTable, TOWN_CSV } from "./fixtures/dataset-table.js";

const table = () => datasetTable() as DatasetTableRelease;
const empty = (): DatasetTableRelease => ({ ...table(), rows: [], groups: undefined, total: undefined });
const fill = (csv: string, release = empty()) => fillTable(release, readTableFile(csv));
function problems(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof TableFileError) return error.problems;
    throw error;
  }
  throw new Error("The file was accepted.");
}
const complete = (change: (release: ReturnType<typeof table>) => void) => {
  const release = structuredClone(table());
  change(release);
  return () => validateDatasetTableRelease(release, { complete: true });
};
const approved = (release = table()) =>
  publicTableRelease({ datasetId: "tax", releaseId: "y2025", revision: 1, digest: "a".repeat(64), approvedAt: "2026-02-03T00:00:00.000Z", release });

describe("table release", () => {
  it("accepts a complete table and an empty draft, and keeps a measure and a table apart", () => {
    expect(complete(() => {})).not.toThrow();
    expect(() => validateDatasetTableRelease(emptyDatasetTableRelease())).not.toThrow();
    expect(() => validateDatasetTableRelease(emptyDatasetTableRelease(), { complete: true })).toThrow();
    expect(() => validateAnyDatasetRelease(table(), { complete: true })).not.toThrow();
    // Figures, plugins and the Data Hub use this check.
    expect(() => validateDatasetRelease(table())).toThrow("Unknown field");
    expect(() => validateAnyDatasetRelease({ ...table(), kind: "chart" })).toThrow("kind: Use a table release");
  });
  it.each([
    ["markup in a name", (r) => { r.rows[0].name = "<b>Absecon</b>"; }, "rows.0.name: A name cannot contain < or >"],
    ["a formula in a name", (r) => { r.rows[0].name = '=HYPERLINK("https://example.test")'; }, "rows.0.name: A name cannot start with ="],
    ["a hidden character", (r) => { r.rows[0].name = "Absecon‮ City"; }, "rows.0.name: Remove the hidden characters"],
    ["markup in a group", (r) => { r.rows[0].group = "<i>"; }, "rows.0.group: A name cannot contain"],
    ["markup in the total", (r) => { r.total!.name = "<i>"; }, "total.name: A name cannot contain"],
    ["text as a number", (r) => { r.rows[0].values[0] = "6,047" as unknown as number; }, "rows.0.values.0: Use a finite number"],
    ["a missing value", (r) => { r.rows[0].values.pop(); }, "rows.0.values: Use one value for each column"],
    ["a repeated code", (r) => { r.rows[1].id = "0101"; }, "rows.1.id: The code 0101 is used twice"],
    ["another address", (r) => { r.rows[0].slug = "other"; }, "rows.0.slug"],
    ["an unknown field", (r) => { Object.assign(r.rows[0], { html: "x" }); }, "rows.0.html: Unknown field"],
    ["rows out of order", (r) => { r.rows.reverse(); }, "Sort the rows"],
    ["a group without figures", (r) => { r.groups!.pop(); }, "groups: Use one row of figures for each group"],
    ["no source column", (r) => { r.upload.values.pop(); }, "upload.values"],
    ["denied display rights", (r) => { r.reuse.display = "denied"; }, "reuse.display"],
  ] as [string, (release: DatasetTableRelease) => void, string][])("refuses %s", (_name, change, message) => {
    expect(complete(change)).toThrow(message);
  });
  it("limits the rows, the columns and the size", () => {
    const rows = Array.from({ length: MAX_TABLE_ROWS + 1 }, (_, index) => {
      const id = String(index).padStart(5, "0");
      return { id, slug: tableRowSlug(`Town ${id}`), name: `Town ${id}`, values: [1, 2] };
    });
    const large = (count: number) => ({ ...table(), groupLabel: undefined, groups: undefined, rows: rows.slice(0, count) });
    expect(() => validateDatasetTableRelease(large(MAX_TABLE_ROWS), { complete: true })).not.toThrow();
    expect(() => validateDatasetTableRelease(large(MAX_TABLE_ROWS + 1))).toThrow("Use 1 to 3,000 rows");
    expect(complete((r) => { r.columns = Array.from({ length: 11 }, (_, i) => ({ key: `c${i}`, label: "C", unit: "usd" })); })).toThrow("Use 1 to 10 number columns");
    const long = large(MAX_TABLE_ROWS).rows.map((row) => { const name = `${row.name} ${"x".repeat(140)}`; return { ...row, name, slug: tableRowSlug(name) }; });
    expect(() => validateDatasetTableRelease({ ...large(1), rows: long })).toThrow("The table exceeds 512 KiB");
  });
  it("opens the public copy of the largest table that approval accepts", () => {
    const privateFields = ["upload", "reuse", "changeKind", "changeNote"];
    const content = Object.fromEntries(Object.entries(table()).filter(([key]) => !privateFields.includes(key)));
    const at = (padding: number, note: number) => ({
      ...content, groupLabel: undefined, groups: undefined, methodNote: "x".repeat(note),
      rows: Array.from({ length: 2000 }, (_, index) => {
        const name = `Town ${String(index).padStart(4, "0")} ${"x".repeat(padding)}`;
        return { id: String(index).padStart(4, "0"), slug: name.toLowerCase().replaceAll(" ", "-"), name, values: [1, 2] };
      }),
    });
    // The padding stands in the name and in the slug of each row. The method note takes the rest, up to the last byte.
    const free = MAX_TABLE_BYTES - JSON.stringify(at(1, 0)).length;
    const padding = 1 + Math.floor(free / 4000);
    const note = MAX_TABLE_BYTES - JSON.stringify(at(padding, 0)).length;
    const release = (size: number) => ({ ...table(), ...at(padding, size) });
    expect(() => validateDatasetTableRelease(release(note), { complete: true })).not.toThrow();
    expect(() => validateDatasetTableRelease(release(note + 1), { complete: true })).toThrow("The table exceeds 512 KiB");
    expect(isPublicTableRelease(approved(release(note)))).toBe(true);
  });
  it("publishes only the named public fields", () => {
    const shown = approved({ ...table(), nextReviewOn: "2026-05-01" });
    expect(isPublicTableRelease(shown)).toBe(true);
    expect(isPublicTableRelease(JSON.parse(JSON.stringify(shown)))).toBe(true);
    for (const field of ["upload", "changeNote", "changeKind", "nextReviewOn"]) expect(shown).not.toHaveProperty(field);
    expect(shown.reuse).toEqual({ exports: "unknown", note: "Example agency" });
    expect(isPublicTableRelease({ ...shown, upload: table().upload })).toBe(false);
    expect(isPublicTableRelease({ ...shown, digest: "no" })).toBe(false);
    expect(isPublicTableRelease({ ...shown, rows: [{ ...shown.rows[0], name: "<script>" }] })).toBe(false);
  });
  it("writes CSV and JSON files that name the row type, the source and the license", () => {
    const lines = datasetDownloadCsv(approved()).trimEnd().split("\r\n");
    expect(lines).toHaveLength(7);
    expect(lines[0]).toContain('"row_type","code","Town","County","Average tax (usd)","Average value (usd)","period"');
    expect(lines[2]).toContain('"row","0122","Washington Township","Atlantic","5000","","2025"');
    expect(lines[4]).toContain('"group","","Atlantic","Atlantic","5500"');
    expect(lines[6]).toContain('"total","","New Jersey","","10569.58"');
    const noted = datasetDownloadCsv(approved({ ...table(), methodNote: "Two bills a year.", reuse: { ...table().reuse, note: "Credit the state." } }));
    const { publisher, title, url } = table().source;
    expect(lines[0]).toContain('"source_publisher","source_title","source_url","released_on","verified_on","license","method_note","credit"');
    const [first, ...others] = noted.trimEnd().split("\r\n").slice(1);
    expect(first).toMatch(/,"Two bills a year\.","Credit the state\."$/);
    for (const line of others) expect(line).toMatch(/,"",""$/);
    for (const line of [first, ...others])
      expect(line).toContain(`"${publisher}","${title}","${url}","${table().releasedOn}","${table().verifiedOn}",`);
    expect(datasetDownloadCsv(approved({ ...table(), columns: [{ ...table().columns[0], label: "=1+1" }, table().columns[1]] }))).toContain("\"'=1+1 (usd)\"");
    const json = JSON.parse(datasetDownloadJson(approved()));
    expect(json).toMatchObject({ schemaVersion: 1, license: null, kind: "table", rows: table().rows });
    expect(json).not.toHaveProperty("upload");
  });
});

describe("table file", () => {
  it("fills the rows and the total from a state file, sorted by group and name", () => {
    const { rows, total, notes } = fill(TOWN_CSV);
    expect(rows).toEqual(table().rows);
    expect(total).toEqual(table().total);
    expect(notes).toEqual([]);
  });
  it("puts back the zeros that a spreadsheet removed from a code", () => {
    const { rows, notes } = fill(TOWN_CSV.replace("0101", "101").replace("0122", "122"));
    expect(rows.map((row) => row.id)).toEqual(["0101", "0122", "2122"]);
    expect(notes[0]).toContain("zeros");
  });
  it.each([
    ["$10,168.73", 10168.73], ["(5.50)", -5.5], ["-3", -3], ["-$3", -3], [".5", 0.5], ["12%", 12], ["0", 0], ["", null], [" N/A ", null],
    ["-", undefined], ["1,23", undefined], ["1.38E+12", undefined], ["=1+1", undefined], ["#REF!", undefined], ["(-5)", undefined], ["(5", undefined], ["$", undefined],
  ])("reads %j as %j", (cell, value) => {
    expect(readTableNumber(cell)).toBe(value);
  });
  it.each([
    ["an unclear number", TOWN_CSV.replace("6047.98", "=1+1"), "Row 4, Average tax: “=1+1” is not a number. Leave the cell empty if there is none."],
    ["a formula as a name", TOWN_CSV.replace("Absecon City", "=cmd()"), "Row 4, Municipality: A name cannot start with"],
    ["markup", TOWN_CSV.replace("Absecon City", "<img src=x>"), "Row 4, Municipality: A name cannot contain < or >."],
    ["a repeated code", TOWN_CSV.replace("0122", "0101"), "Rows 4 and 5 have the same code, 0101."],
    ["a repeated town", TOWN_CSV.replace("Township,Warren", "Township,Atlantic"), "Rows 3 and 5 have the same name and group, Washington Township."],
    ["a missing total", TOWN_CSV.replace("STATE TOTAL", "Sum"), "Row 6 (Sum) has no code. Is it the total?"],
    ["a missing column", TOWN_CSV.replace("Average Value", "Mean value"), "The file has no column “Average Value”. Choose the columns again."],
    ["an extra cell", TOWN_CSV.replace("171986", "171986,9"), "Row 4 has more cells"],
    ["an open quotation mark", `${TOWN_CSV}"`, "Close the quotation marks"],
    ["a file without columns", "one\r\ntwo", "No row with column titles"],
    ["wrong letters", TOWN_CSV.replace("Absecon", "Absec�n"), "Save the file as CSV UTF-8"],
  ])("refuses %s and says where", (_name, csv, message) => {
    expect(problems(() => fill(csv)).join("\n")).toContain(message);
  });
  it("limits the size, the rows and the columns of the file, and the list of problems", () => {
    expect(problems(() => readTableFile("x".repeat(MAX_TABLE_FILE_BYTES + 1)))[0]).toContain("larger than 2 MB");
    expect(problems(() => readTableFile("a,b\n".repeat(3300)))[0]).toContain("data rows");
    expect(problems(() => readTableFile(",".repeat(300)))[0]).toContain("at most 200 columns");
    const rows = Array.from({ length: 30 }, (_, index) => `${1000 + index},Town ${index},Warren,x,1`);
    expect(problems(() => fill([TOWN_CSV.split("\r\n")[1], ...rows, ",STATE TOTAL,,1,1"].join("\n")))).toHaveLength(11);
    // The table block keeps its own limits.
    expect(() => parseDataTable(`a\n${"1\n".repeat(101)}`)).toThrow("Use at most 100 data rows.");
  });
  it("tells repeated column titles apart", () => {
    expect(readTableFile("Code,County,County\n1,A,B").titles).toEqual(["Code", "County", "County (2)"]);
    // A made title never repeats a title that the file already has.
    expect(readTableFile("Code,Name,Value,Value,Value (2)\n1,A,10,20,30").titles).toEqual(["Code", "Name", "Value", "Value (3)", "Value (2)"]);
  });
  it("finds the titles above a row of missing numbers", () => {
    expect(readTableFile("Code,Name,2024,2025\n01,Alpha,N/A,N/A")).toMatchObject({ titles: ["Code", "Name", "2024", "2025"], rows: [{ line: 2 }] });
    expect(readTableFile("Tax by county\nCounty,2024,2025\nAtlantic,5500,180000")).toMatchObject({ titles: ["County", "2024", "2025"], rows: [{ line: 3 }] });
  });
  it("reads the figures of each group from the column that names them all", () => {
    const csv = ["MuniCode,County,County,Average Total Taxes,Average Value", "0100,Atlantic County,Atlantic,5500,180000",
      "2100,Warren County,Warren,9000,260000", ",STATE TOTAL,,1,1"].join("\n");
    expect(fillTableGroups(table(), readTableFile(csv))).toEqual(table().groups);
    expect(problems(() => fillTableGroups(table(), readTableFile(csv.replace(",Warren,", ",Waren,"))))).toEqual(["Warren is not in the file."]);
    // An earlier column that repeats a group does not win over the column with each group once.
    const region = ["MuniCode,Region,County,Average Total Taxes,Average Value", "0100,Atlantic,Atlantic,5500,180000",
      "0101,Atlantic,,1,1", "2100,Warren,Warren,9000,260000"].join("\n");
    expect(fillTableGroups(table(), readTableFile(region))).toEqual(table().groups);
  });
});

describe("table comparison", () => {
  it("lists new, missing and renamed rows, columns and totals", () => {
    const next = structuredClone(table());
    expect(tableStructureChanges(table(), next)).toEqual([]);
    next.rows[0].name = "Absecon";
    next.rows[2] = { ...next.rows[2], id: "2199" };
    next.columns[0].label = "Median tax";
    next.columns[1].key = "other";
    next.total = undefined;
    expect(tableStructureChanges(table(), next)).toEqual([
      "Missing: Washington Township (Warren), code 2122",
      "Renamed: Absecon City (Atlantic), code 0101, now Absecon (Atlantic), code 0101",
      "New: Washington Township (Warren), code 2199",
      "Renamed column: Average tax, now Median tax",
      "Missing column: Average value",
      "New column: Average value",
      "Missing: the total",
    ]);
  });
  it("puts numbers that appear or disappear first, then the largest changes", () => {
    const next = structuredClone(table());
    next.rows[0].values = [6652.778, 171986];
    next.rows[1].values = [2500, 1];
    const changes = tableNumberChanges(table(), next);
    expect(changes.map(({ id, column }) => `${id} ${column}`)).toEqual(["row 0122 Average value", "row 0122 Average tax", "row 0101 Average tax"]);
    expect(changes[1].percent).toBe(-50);
    expect(changes[2].percent).toBeCloseTo(10);
    const figures = structuredClone(table());
    figures.groups![1].values[0] = 9900;
    figures.total!.values[0] = null;
    expect(tableNumberChanges(table(), figures).map(({ name, after }) => [name, after])).toEqual([["New Jersey, total", null], ["Warren, group figure", 9900]]);
  });
  it("keeps the unit of each release and gives no percent between two units", () => {
    const next = structuredClone(table());
    const column = next.columns.findIndex((item) => item.label === "Average tax");
    const before = next.columns[column].unit;
    next.columns[column].unit = "percent";
    next.rows[1].values[column] = 30;
    expect(tableNumberChanges(table(), next)).toMatchObject([{ unitBefore: before, unit: "percent", after: 30, percent: null }]);
    expect(before).not.toBe("percent");
  });
  it("samples rows from the whole table", () => {
    const rows = Array.from({ length: 564 }, (_, index) => ({ ...table().rows[0], id: String(index) }));
    expect(tableSampleRows(rows).map((row) => row.id)).toEqual(["0", "141", "282", "422", "563"]);
    expect(tableSampleRows(table().rows)).toHaveLength(3);
  });
});

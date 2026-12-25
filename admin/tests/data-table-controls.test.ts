import { expect, it } from "vitest";
import { installDataTableControls } from "../../packages/content-core/src/data-table-controls";
import { renderDataTable } from "../../packages/content-core/src/data-table-render";
const data = { title: "County totals", csv: "County,Total\nMercer,10\nEssex,2", source: "Sample data", sourceHref: "" };

function sortedRows(csv: string, selections = 1): string[] {
  const root = document.createElement("div");
  root.innerHTML = renderDataTable({ ...data, csv });
  const dispose = installDataTableControls(root);
  const heading = root.querySelectorAll<HTMLButtonElement>("[data-table-sort]")[1];
  for (let count = 0; count < selections; count += 1) heading.click();
  const rows = Array.from(root.querySelectorAll("tbody tr"), (row) => row.textContent ?? "");
  dispose();
  return rows;
}

it("keeps search and numeric sorting local to each table", () => {
    const root = document.createElement("div");
    root.innerHTML = renderDataTable(data) + renderDataTable({ ...data, title: "Second table" });
    const dispose = installDataTableControls(root);
    const tables = root.querySelectorAll(".cms-data-table");
    const first = tables[0];
    const search = first.querySelector("input")!;
    search.value = "MERCER";
    search.dispatchEvent(new Event("input"));
    expect(first.querySelector('[role="status"]')?.textContent).toBe("1 of 2 rows");
    expect(tables[1].querySelector('[role="status"]')?.textContent).toBe("2 of 2 rows");
    const sort = first.querySelectorAll<HTMLButtonElement>("[data-table-sort]")[1];
    sort.click();
    expect(first.querySelector("tbody tr")?.textContent).toBe("Essex2");
    expect(first.querySelector("tbody tr")?.hasAttribute("hidden")).toBe(true);
    expect(first.querySelector('th[aria-sort="ascending"]')?.textContent).toContain("Total");
    sort.click();
    expect(first.querySelector("tbody tr")?.textContent).toBe("Mercer10");
    expect(tables[1].querySelector("tbody tr")?.textContent).toBe("Mercer10");
    dispose();
});

it.each([
  ["grouped numbers", 'Name,Value\nLower,900\nHigher,"1,000"', ["Lower900", "Higher1,000"]],
  ["dollars", 'Name,Value\nLower,$900.50\nHigher,"$1,000.25"', ["Lower$900.50", "Higher$1,000.25"]],
  ["pounds", 'Name,Value\nLower,£900.50\nHigher,"£1,000.25"', ["Lower£900.50", "Higher£1,000.25"]],
  ["euros", 'Name,Value\nLower,€900.50\nHigher,"€1,000.25"', ["Lower€900.50", "Higher€1,000.25"]],
  ["percentages", "Name,Value\nLower,9.5%\nHigher,10%", ["Lower9.5%", "Higher10%"]],
  ["signed decimals", "Name,Value\nLower,-1.5\nHigher,+0.5", ["Lower-1.5", "Higher+0.5"]],
  ["numbers with an empty cell", "Name,Value\nNone,\nHigher,99.4\nLower,99.35", ["Lower99.35", "Higher99.4", "None"]],
])("sorts %s by normalized numeric value", (_label, csv, expected) => {
  expect(sortedRows(csv)).toEqual(expected);
});

it("leaves malformed English grouping on the text sort path", () => {
  expect(sortedRows('Name,Value\nText first,"10,00"\nText second,900')).toEqual([
    "Text first10,00",
    "Text second900",
  ]);
});

it("does not compare different currencies as one numeric unit", () => {
  expect(sortedRows("Name,Value\nDollar,$10\nEuro,€2")).toEqual([
    "Dollar$10",
    "Euro€2",
  ]);
});

it.each([
  [
    "one N/A",
    'Name,Value\nNone,N/A\nThird,"$1,234"\nFirst,$2\nFourth,"$12,000"\nSecond,$987',
    ["First$2", "Second$987", "Third$1,234", "Fourth$12,000"],
    ["NoneN/A"],
  ],
  [
    "one small count and an empty cell",
    'Name,Value\nEmpty,\nSmall,<10\nThird,"10,500"\nFirst,89\nSecond,"1,234"',
    ["First89", "Second1,234", "Third10,500"],
    ["Small<10", "Empty"],
  ],
  [
    "the same note in most cells",
    'Name,Value\nA,<10\nB,<10\nHigher,"1,234"\nC,<10\nLower,89',
    ["Lower89", "Higher1,234"],
    ["A<10", "B<10", "C<10"],
  ],
])("sorts numbers by value and keeps %s last in both directions", (_label, csv, numbers, last) => {
  expect(sortedRows(csv)).toEqual([...numbers, ...last]);
  expect(sortedRows(csv, 2)).toEqual([...[...numbers].reverse(), ...last]);
});

it("keeps a text column with a few numbers in text order", () => {
  const csv = "Name,Film\nA,Zodiac\nB,1917\nC,Arrival\nD,Memento\nE,300";
  expect(sortedRows(csv)).toEqual(["E300", "B1917", "CArrival", "DMemento", "AZodiac"]);
  expect(sortedRows(csv, 2)).toEqual(["AZodiac", "DMemento", "CArrival", "B1917", "E300"]);
});

it("keeps an open range in its place among the numbers", () => {
  const csv = "Name,People\nA,5+\nB,1\nC,3\nD,2";
  expect(sortedRows(csv)).toEqual(["B1", "D2", "C3", "A5+"]);
  expect(sortedRows(csv, 2)).toEqual(["A5+", "C3", "D2", "B1"]);
});

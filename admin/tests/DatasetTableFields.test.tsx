import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  emptyDatasetTableRelease,
  validateDatasetTableRelease,
  type DatasetTableRelease,
} from "../../packages/content-core/src/datasets";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetTable, TOWN_CSV } from "../../tests/fixtures/dataset-table.js";
import { DatasetTableFields } from "../src/components/DatasetTableFields";

let latest: DatasetTableRelease;
let reading: string[] = [];
function Form({ start }: { start: DatasetTableRelease }) {
  const [release, setRelease] = useState(start);
  latest = release;
  return <DatasetTableFields value={release} onChange={setRelease} onReading={(state) => reading.push(state)} />;
}
const choose = (label: string, text: string) => {
  const file = new File([text], "towns.csv", { type: "text/csv" });
  // jsdom has no File.text.
  Object.defineProperty(file, "text", { value: async () => text });
  fireEvent.change(screen.getByLabelText(label, { selector: "input" }), { target: { files: [file] } });
};
const pick = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

it("fills a new table after a person names the columns", async () => {
  render(<Form start={emptyDatasetTableRelease()} />);
  choose("Choose a CSV file", TOWN_CSV);
  await screen.findByLabelText("Column with the code");
  // The choices for a number column leave out the names.
  const numbers = within(screen.getByLabelText("Add a number column (0 of 10)")).getAllByRole("option").map((option) => option.textContent);
  expect(numbers).toEqual(["Choose a column", "MuniCode", "Average Total Taxes", "Average Value"]);
  pick("Column with the code", "MuniCode");
  pick("Column with the name", "Municipality");
  pick("Column with the group (optional)", "County");
  pick("Name of the total row in the file (optional)", "STATE TOTAL");
  pick(/^Add a number column/, "Average Total Taxes");
  pick("Column 1 unit", "usd");
  fireEvent.click(screen.getByRole("button", { name: "Read the rows" }));
  expect(screen.getByText("The table has 3 rows in 2 groups, and a total for New Jersey.")).toBeInTheDocument();
  expect(latest).toMatchObject({ rowLabel: "Municipality", groupLabel: "County", columns: [{ key: "average-total-taxes", unit: "usd" }] });
  expect(() => validateDatasetTableRelease(latest)).not.toThrow();
  expect(within(screen.getByRole("table", { name: "Compare these rows with the source" })).getByText("Absecon City, Atlantic")).toBeInTheDocument();
  // Other source columns make the present rows wrong, so they go.
  pick(/^Add a number column/, "Average Value");
  expect(latest.rows).toEqual([]);
  expect(() => validateDatasetTableRelease(latest)).not.toThrow();
});

it("fills the next year from the same columns, and a refused file changes nothing", async () => {
  const start = { ...datasetTable(), rows: [], groups: undefined, total: undefined };
  render(<Form start={start} />);
  choose("Choose a CSV file", TOWN_CSV.replace("Average Value", "Mean value"));
  expect(await screen.findByText(/The file has no column “Average Value”/)).toBeInTheDocument();
  expect(latest.rows).toEqual([]);
  choose("Choose a CSV file", TOWN_CSV);
  await waitFor(() => expect(latest.rows).toEqual(datasetTable().rows));
  expect(screen.queryByText(/The file has no column/)).not.toBeInTheDocument();
  choose("Choose a CSV file", TOWN_CSV.replace("6047.98", "=1+1"));
  expect(await screen.findByText(/Row 4, Average tax: “=1\+1” is not a number/)).toBeInTheDocument();
  expect(latest.rows).toEqual(datasetTable().rows);
});

it("refuses a large file before it reads it", async () => {
  render(<Form start={emptyDatasetTableRelease()} />);
  const file = new File(["x"], "large.csv");
  Object.defineProperty(file, "size", { value: 3 * 1024 * 1024 });
  Object.defineProperty(file, "text", { value: () => { throw new Error("The file was read."); } });
  fireEvent.change(screen.getByLabelText("Choose a CSV file", { selector: "input" }), { target: { files: [file] } });
  expect(await screen.findByText(/larger than 2 MB/)).toBeInTheDocument();
});

it("lists the rows that differ and the largest changes", () => {
  const next = datasetTable();
  next.rows[0].name = "Absecon";
  next.rows[1].values = [2500, null];
  render(<DatasetTableFields value={next} comparison={{ approved: datasetTable(), busy: false, onRetry: () => {} }} onChange={() => {}} onReading={() => {}} />);
  expect(screen.getByText("Renamed: Absecon City (Atlantic), code 0101, now Absecon (Atlantic), code 0101")).toBeInTheDocument();
  expect(screen.getByRole("row", { name: "Washington Township, Atlantic Average tax $5,000 $2,500 -50.0%" })).toBeInTheDocument();
});

it("keeps the focus in the comparison when the approved release arrives after a retry", () => {
  const view = (approved: DatasetTableRelease | null) => (
    <DatasetTableFields value={datasetTable()} comparison={{ approved, busy: false, onRetry: () => {} }} onChange={() => {}} onReading={() => {}} />
  );
  const { rerender } = render(view(null));
  const button = screen.getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  rerender(view(datasetTable()));
  expect(screen.getByRole("heading", { name: "Compared with the last approved release" })).toHaveFocus();
  expect(screen.getByText("The rows and columns are the same.")).toBeInTheDocument();
});

it("keeps what a person types while a file is read", async () => {
  render(<Form start={{ ...datasetTable(), rows: [], groups: undefined, total: undefined }} />);
  let finish: (text: string) => void = () => {};
  const file = new File([""], "towns.csv");
  Object.defineProperty(file, "text", { value: () => new Promise<string>((resolve) => (finish = resolve)) });
  fireEvent.change(screen.getByLabelText("Choose a CSV file", { selector: "input" }), { target: { files: [file] } });
  fireEvent.change(screen.getByLabelText("Table title"), { target: { value: "Typed during the read" } });
  await new Promise((resolve) => setTimeout(resolve));
  finish(TOWN_CSV);
  await waitFor(() => expect(latest.rows).toHaveLength(3));
  expect(latest.label).toBe("Typed during the read");
});

it("moves the focus to the next column when one is removed", () => {
  render(<Form start={datasetTable()} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove column 1" }));
  expect(screen.getByRole("button", { name: "Remove column 1" })).toHaveFocus();
  expect(latest.columns.map((column) => column.key)).toEqual(["average-value"]);
  expect(latest.upload.values).toEqual(["Average Value"]);
  fireEvent.click(screen.getByRole("button", { name: "Remove column 1" }));
  expect(screen.getByRole("button", { name: "Choose a CSV file" })).toHaveFocus();
});

it("puts the figures for each group into the rows that were chosen just before them", async () => {
  render(<Form start={datasetTable()} />);
  reading = [];
  let finish: (text: string) => void = () => {};
  const rows = new File([""], "towns.csv");
  Object.defineProperty(rows, "text", { value: () => new Promise<string>((resolve) => (finish = resolve)) });
  fireEvent.change(screen.getByLabelText("Choose a CSV file", { selector: "input" }), { target: { files: [rows] } });
  const county = ["MuniCode,Municipality,County,Average Total Taxes,Average Value", "0100,Atlantic County,Atlantic,5600,180000",
    "2100,Warren County,Warren,8100,300000"].join("\n");
  choose("Choose a CSV file for each County", county);
  await new Promise((resolve) => setTimeout(resolve));
  finish(TOWN_CSV.replace("6047.98", "7777"));
  await waitFor(() => expect(reading).toEqual(["reading", "done"]));
  expect(latest.rows[0].values[0]).toBe(7777);
  expect(latest.groups?.map((group) => group.values[0])).toEqual([5600, 8100]);
});

it("offers a column whose values are all missing", async () => {
  render(<Form start={emptyDatasetTableRelease()} />);
  choose("Choose a CSV file", "Code,Name,Value\n1,Alpha,N/A\n2,Beta,");
  const list = await screen.findByLabelText("Add a number column (0 of 10)");
  expect(within(list).getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose a column", "Code", "Value"]);
});

it("still waits for a second file when a person reads the rows of the first one again", async () => {
  render(<Form start={datasetTable()} />);
  choose("Choose a CSV file", TOWN_CSV);
  const again = await screen.findByRole("button", { name: "Read the rows" });
  reading = [];
  let finish: (text: string) => void = () => {};
  const second = new File([""], "towns.csv");
  Object.defineProperty(second, "text", { value: () => new Promise<string>((resolve) => (finish = resolve)) });
  fireEvent.change(screen.getByLabelText("Choose a CSV file", { selector: "input" }), { target: { files: [second] } });
  fireEvent.click(again);
  expect(reading).toEqual(["reading"]);
  await new Promise((resolve) => setTimeout(resolve));
  finish(TOWN_CSV.replace("6047.98", "7777"));
  await waitFor(() => expect(reading).toEqual(["reading", "done"]));
  expect(latest.rows[0].values[0]).toBe(7777);
});

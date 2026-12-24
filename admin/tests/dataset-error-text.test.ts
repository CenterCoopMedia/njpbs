import { expect, it } from "vitest";
import { validateDatasetRelease } from "../../packages/content-core/src/datasets";
// @ts-expect-error The shared fixture is plain JavaScript.
import { datasetRelease } from "../../tests/fixtures/dataset-release.js";
import { datasetErrorText } from "../src/lib/dataset-error-text";

it.each([
  ["label: Fill in this field.", "Measure label: Fill in this field."],
  ["period.start: Enter a date.", "Period start: Enter a date."],
  ["points: Add 1 to 240 observations.", "Source values: Add 1 to 240 observations."],
  ["points.0.period: Enter a date.", "Observation 1 period: Enter a date."],
  ["points.2: Periods must be unique and in date order.", "Observation 3: Periods must be unique and in date order."],
  ["breakdowns.0.rows.1.label: Fill in this field.", "Category list 1, category 2 name: Fill in this field."],
  ["breakdowns.1.title: Give each list its own title.", "Category list 2, title: Give each list its own title."],
  ["breakdowns.0.rowLabel: Use 60 characters or fewer.", "Category list 1, column title: Use 60 characters or fewer."],
  ["comparators.0.source.url: Use an HTTPS address.", "Comparison 1, source HTTPS address: Use an HTTPS address."],
  ["comparators.1.comparisonNote: Fill in this field.", "Comparison 2, differences: Fill in this field."],
  ["release: The release exceeds 200 KiB.", "release: The release exceeds 200 KiB."],
  ["The dataset request failed. Try again.", "The dataset request failed. Try again."],
])("shows %s with the name on the form", (error, shown) => {
  expect(datasetErrorText(error)).toBe(shown);
});

it("names the field of a real check", () => {
  const release = { ...datasetRelease(), chartText: "" };
  let message = "";
  try {
    validateDatasetRelease(release, { complete: true });
  } catch (error) {
    message = datasetErrorText((error as Error).message);
  }
  expect(message).toBe("Chart text: Fill in this field.");
});

it("uses the names of the table form for a table", () => {
  expect(datasetErrorText("label: Fill in this field.", true)).toBe("Table title: Fill in this field.");
  expect(datasetErrorText("columns.1.label: Fill in this field.", true)).toBe("Column 2 title: Fill in this field.");
  expect(datasetErrorText("rows.4.name: The name is empty.", true)).toBe("Rows from a file: The name is empty.");
  expect(datasetErrorText("upload.id: Fill in this field.", true)).toBe("Column with the code: Fill in this field.");
  expect(datasetErrorText("methodNote: Fill in this field.", true)).toBe("Method: Fill in this field.");
});

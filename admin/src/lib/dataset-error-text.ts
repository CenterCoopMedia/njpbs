/** The form field for each path that the dataset check names in an error. */
export const DATASET_FIELD_PATHS: Record<string, string> = {
  "Measure label": "label",
  Unit: "unit",
  Value: "value",
  "Margin of error (optional)": "marginOfError",
  Adjustment: "adjustment",
  "Period start": "period.start",
  "Period end": "period.end",
  "Period label": "period.label",
  "Geography level": "geography.level",
  "Geography code": "geography.code",
  "Geography name": "geography.label",
  "Source publisher": "source.publisher",
  "Source title": "source.title",
  "Source HTTPS address": "source.url",
  "Source series (optional)": "source.seriesId",
  "Released on": "releasedOn",
  "Verified on": "verifiedOn",
  "Next review (optional)": "nextReviewOn",
  "Next release date (optional)": "nextReleaseOn",
  "Chart text": "chartText",
  Method: "methodNote",
  "Display rights": "reuse.display",
  "Export rights": "reuse.exports",
  "Private permission evidence": "reuse.evidence",
  "Public credit or reuse note": "reuse.note",
  "Public download license": "reuse.license",
  "Change note": "changeNote",
};
const LABELS = Object.fromEntries(Object.entries(DATASET_FIELD_PATHS).map(([name, path]) => [path, name]));
const LIST_LABELS: Record<string, string> = {
  points: "Source values",
  breakdowns: "Categories",
  comparators: "Reviewed comparisons",
  period: "Reporting period",
};
const POINT_LABELS: Record<string, string> = {
  period: "period",
  value: "value",
  missingReason: "missing-data reason",
  marginOfError: "margin of error",
};
/** The fields that only the form of a table has. */
const TABLE_LABELS: Record<string, string> = {
  label: "Table title",
  rowLabel: "What one row is",
  groupLabel: "What one group is",
  columns: "Number columns",
  rows: "Rows from a file",
  groups: "Figures for each group",
  total: "Total",
  "upload.id": "Column with the code",
  "upload.name": "Column with the name",
  "upload.group": "Column with the group",
  "upload.total": "Name of the total row in the file",
};
const CATEGORY_LIST_LABELS: Record<string, string> = {
  rowLabel: "column title",
  order: "order of the bars",
  markValue: "line on the chart",
};
const number = (index: string) => Number(index) + 1;

function fieldName(path: string): string | undefined {
  const point = /^points\.(\d+)(?:\.(\w+))?$/.exec(path);
  if (point) return ["Observation", number(point[1]), POINT_LABELS[point[2]]].filter(Boolean).join(" ");
  const category = /^breakdowns\.(\d+)(?:\.rows\.(\d+))?(?:\.(\w+))?$/.exec(path);
  if (category) {
    const [, list, row, field] = category;
    const inside = row
      ? `category ${number(row)} ${field === "label" ? "name" : (POINT_LABELS[field] ?? "")}`
      : (CATEGORY_LIST_LABELS[field] ?? field);
    return [`Category list ${number(list)}`, inside?.trim()].filter(Boolean).join(", ");
  }
  const comparison = /^comparators\.(\d+)(?:\.(.+))?$/.exec(path);
  if (comparison) {
    const [, index, field] = comparison;
    const inside =
      field === "label"
        ? "label"
        : field === "comparisonNote"
          ? "differences"
          : LABELS[field]?.replace(/^./, (letter) => letter.toLowerCase());
    return [`Comparison ${number(index)}`, inside].filter(Boolean).join(", ");
  }
  return LABELS[path] ?? LIST_LABELS[path];
}

function tableFieldName(path: string): string | undefined {
  const column = /^columns\.(\d+)\.(label|unit)$/.exec(path);
  if (column) return `Column ${number(column[1])} ${column[2] === "label" ? "title" : "unit"}`;
  return TABLE_LABELS[path] ?? TABLE_LABELS[/^(rows|groups|total)\./.exec(path)?.[1] ?? ""] ?? fieldName(path);
}

/** A dataset error with the name the form shows, in place of the stored field path. */
export function datasetErrorText(error: string, table = false): string {
  const [, path, message] = /^([A-Za-z0-9.]+): (.+)$/s.exec(error) ?? [];
  const name = path && (table ? tableFieldName(path) : fieldName(path));
  return name ? `${name}: ${message}` : error;
}

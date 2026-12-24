import { tableRowSlug } from "../../packages/content-core/src/datasets.ts";

// Synthetic towns with real problems: one name in two groups, a code that starts with 0. No production data.
const row = (id, name, group, values) => ({ id, slug: tableRowSlug(name, group), name, group, values });
export function datasetTable() {
  return {
    kind: "table",
    label: "Synthetic tax by town",
    period: { start: "2025-01-01", end: "2025-12-31", label: "2025" },
    geography: { level: "state", code: "NJ", label: "New Jersey" },
    methodNote: "Synthetic averages.",
    source: { publisher: "Example agency", title: "Synthetic tax table", url: "https://example.test/tax" },
    releasedOn: "2026-02-01",
    verifiedOn: "2026-02-02",
    changeKind: "new_release",
    changeNote: "",
    reuse: { display: "allowed", exports: "unknown", evidence: "Synthetic rights fixture", note: "Example agency" },
    rowLabel: "Town",
    groupLabel: "County",
    columns: [
      { key: "average-tax", label: "Average tax", unit: "usd" },
      { key: "average-value", label: "Average value", unit: "usd" },
    ],
    rows: [
      row("0101", "Absecon City", "Atlantic", [6047.98, 171986]),
      row("0122", "Washington Township", "Atlantic", [5000, null]),
      row("2122", "Washington Township", "Warren", [10168.73, 247444]),
    ],
    groups: [
      { name: "Atlantic", values: [5500, 180000] },
      { name: "Warren", values: [9000, 260000] },
    ],
    total: { name: "New Jersey", values: [10569.58, 405153] },
    upload: { id: "MuniCode", name: "Municipality", group: "County", values: ["Average Total Taxes", "Average Value"], total: "STATE TOTAL" },
  };
}
/** The file that fills `datasetTable()`, with a title row above the header as the state writes it. */
export const TOWN_CSV = [
  ",,,Averages,",
  "MuniCode,Municipality,County,Average Total Taxes,Average Value",
  "2122,Washington Township,Warren,\"$10,168.73\",247444",
  "0101,Absecon City,Atlantic,6047.98,171986",
  "0122,Washington Township,Atlantic,5000,",
  ",STATE TOTAL,,10569.58,405153",
  ",,,,",
].join("\r\n");

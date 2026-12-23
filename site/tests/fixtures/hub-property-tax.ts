import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import { HUB_PROPERTY_TAX_SERIES } from "../../../packages/content-core/src/data-hub-property-tax";

// Synthetic bills. No source data.
export const BILLS: [number, number][] = [
  [2016, 8000],
  [2021, 9000],
  [2026, 11000],
  [2027, 11440],
];
export function propertyTaxProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  bills = BILLS,
): DatasetPublicProjection {
  const [year, value] = bills.at(-1)!;
  return {
    datasetId: "property-tax",
    releaseId: "release-1",
    revision: 1,
    digest: "d".repeat(64),
    approvedAt: "2028-02-11T02:00:00.000Z",
    release: {
      label: "Average residential property tax bill",
      unit: "usd",
      value,
      period: { start: `${year}-01-01`, end: `${year}-12-31`, label: String(year) },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: bills.map(([billYear, bill]) => ({ period: `${billYear}-01-01`, value: bill })),
      comparators: [],
      chartText: "Selected years.",
      methodNote: "Statewide average <sample>.",
      source: {
        publisher: "Example state department",
        title: "Property tax tables",
        url: "https://www.nj.gov/dca/example.shtml",
        seriesId: HUB_PROPERTY_TAX_SERIES,
      },
      releasedOn: "2028-02-09",
      verifiedOn: "2028-02-10",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

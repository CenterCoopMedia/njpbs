import { HUB_WAGE_SERIES } from "../../../packages/content-core/src/data-hub-wage";
import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";

// Synthetic rates. No source data.
export const WAGE_RATES: [number, number][] = [
  [2020, 9],
  [2021, 10],
  [2022, 11],
  [2023, 12],
  [2024, 13.25],
  [2025, 14.5],
  [2026, 15],
  [2027, 16.25],
  [2028, 17.5],
];
export function wageProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { rates = WAGE_RATES, year = 2027 } = {},
): DatasetPublicProjection {
  return {
    datasetId: "minimum-wage",
    releaseId: "release-1",
    revision: 1,
    digest: "b".repeat(64),
    approvedAt: "2027-10-06T02:00:00.000Z",
    release: {
      label: "Minimum hourly wage",
      unit: "usd_hour",
      value: rates.find(([rateYear]) => rateYear === year)![1],
      period: { start: `${year}-01-01`, end: `${year}-12-31`, label: String(year) },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: rates.map(([rateYear, value]) => ({ period: `${rateYear}-01-01`, value })),
      comparators: [],
      chartText: "Rates on January 1.",
      methodNote: "State rate <for> most workers.",
      source: {
        publisher: "Example labor department",
        title: "Minimum wage",
        url: "https://www.nj.gov/labor/example.shtml",
        seriesId: HUB_WAGE_SERIES,
      },
      releasedOn: "2027-10-01",
      verifiedOn: "2027-10-02",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import { HUB_ABSENCE_GRADES, HUB_ABSENCE_SERIES } from "../../../packages/content-core/src/data-hub-absence";

// Synthetic rates. No source data.
export const RATES: [number, number][] = [
  [2030, 13],
  [2031, 12.2],
];
export const GRADES = [19.4, 13.5, 12.1, 11.9, 10.3, 10.7, 11.7, 12.8, 13.9, 14.6, 15.1, 16.8, 22.5];
export function absenceProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  rates = RATES,
  grades = GRADES,
): DatasetPublicProjection {
  const [year, value] = rates.at(-1)!;
  return {
    datasetId: "chronic-absence",
    releaseId: "release-1",
    revision: 1,
    digest: "e".repeat(64),
    approvedAt: "2032-04-11T02:00:00.000Z",
    release: {
      label: "Students chronically absent",
      unit: "percent",
      value,
      period: { start: `${year - 1}-07-01`, end: `${year}-06-30`, label: `${year - 1}–${year % 100}` },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: rates.map(([end, rate]) => ({ period: `${end}-06-30`, value: rate })),
      breakdowns: [
        {
          title: "Rate by grade",
          rows: grades.map((rate, index) => ({ label: HUB_ABSENCE_GRADES[index], value: rate })),
        },
      ],
      comparators: [],
      chartText: "Rates by grade.",
      methodNote: "Ten percent of days <sample>.",
      source: {
        publisher: "Example education department",
        title: "State detail file",
        url: "https://www.nj.gov/education/example.xlsx",
        seriesId: HUB_ABSENCE_SERIES,
      },
      releasedOn: "2032-04-09",
      verifiedOn: "2032-04-10",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

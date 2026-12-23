import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import { HUB_GRADUATION_SERIES } from "../../../packages/content-core/src/data-hub-graduation";

// Synthetic rates. No source data.
export const RATES = [80.1, 80.5, 80.2, 81.4, 81.9];
export function graduationProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { rates = RATES, year = 2031 } = {},
): DatasetPublicProjection {
  return {
    datasetId: "graduation",
    releaseId: "release-1",
    revision: 1,
    digest: "d".repeat(64),
    approvedAt: "2032-05-21T02:00:00.000Z",
    release: {
      label: "Four-year graduation rate",
      unit: "percent",
      value: rates.at(-1)!,
      period: { start: `${year - 1}-07-01`, end: `${year}-06-30`, label: `Class of ${year}` },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: rates.map((value, index) => ({ period: `${year - rates.length + 1 + index}-06-30`, value })),
      breakdowns: [
        {
          title: "Student groups",
          rows: [
            { label: "Students with disabilities", value: 70 },
            { label: "Economically disadvantaged", value: 75.5 },
          ],
        },
      ],
      comparators: [],
      chartText: "Rates by class.",
      methodNote: "State calculation <sample>.",
      source: {
        publisher: "Example education agency",
        title: "Cohort rates",
        url: "https://www.nj.gov/education/example.shtml",
        seriesId: HUB_GRADUATION_SERIES,
      },
      releasedOn: "2032-05-20",
      verifiedOn: "2032-05-20",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

import {
  HUB_UNEMPLOYMENT_SERIES,
  HUB_UNEMPLOYMENT_US_SERIES,
} from "../../../packages/content-core/src/data-hub-unemployment";
import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";

// Synthetic rates. No source data.
const monthAt = (index: number) => new Date(Date.UTC(2022, index, 1)).toISOString().slice(0, 7);
const month = (value: string) => ({
  start: `${value}-01`,
  end: new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5)), 0)).toISOString().slice(0, 10),
  label: value,
});
/** 64 months, January 2022 to April 2027, that end with 5.1%, 5.3%. May 2026 is missing. */
export const UNEMPLOYMENT_RATES: (number | null)[] = Array.from({ length: 64 }, (_, index) =>
  index === 52 ? null : index === 63 ? 5.3 : index === 62 ? 5.1 : Number((7 - (index % 20) / 10).toFixed(1)),
);
export function unemploymentProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { rates = UNEMPLOYMENT_RATES, us = 4.4 } = {},
): DatasetPublicProjection {
  const latest = monthAt(rates.length - 1);
  return {
    datasetId: "unemployment-rate",
    releaseId: "release-1",
    revision: 1,
    digest: "c".repeat(64),
    approvedAt: "2027-05-21T02:00:00.000Z",
    release: {
      label: "Unemployment rate",
      unit: "percent",
      value: rates.at(-1)!,
      period: month(latest),
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "seasonally_adjusted",
      points: rates.map((value, index) => ({
        period: `${monthAt(index)}-01`,
        value,
        ...(value === null ? { missingReason: "Not published" } : {}),
      })),
      comparators: [
        {
          label: "U.S.",
          unit: "percent",
          value: us,
          period: month(latest),
          geography: { level: "nation", code: "US", label: "United States" },
          adjustment: "seasonally_adjusted",
          source: {
            publisher: "Example statistics bureau",
            title: "National rate",
            url: "https://www.bls.gov/example.htm",
            seriesId: HUB_UNEMPLOYMENT_US_SERIES,
          },
          comparisonNote: "A different survey.",
        },
      ],
      chartText: "Monthly rates.",
      methodNote: "State survey <model>.",
      source: {
        publisher: "Example labor department",
        title: "Monthly jobs report",
        url: "https://www.nj.gov/labor/example.shtml",
        seriesId: HUB_UNEMPLOYMENT_SERIES,
      },
      releasedOn: "2027-05-20",
      verifiedOn: "2027-05-20",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

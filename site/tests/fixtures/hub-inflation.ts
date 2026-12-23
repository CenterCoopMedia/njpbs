import {
  HUB_INFLATION_AREA,
  HUB_INFLATION_SERIES,
  HUB_INFLATION_US_SERIES,
} from "../../../packages/content-core/src/data-hub-inflation";
import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";

// Synthetic rates. No source data.
const monthAt = (index: number) => new Date(Date.UTC(2026, 2 + index, 1)).toISOString().slice(0, 7);
const month = (value: string) => ({
  start: `${value}-01`,
  end: new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5)), 0)).toISOString().slice(0, 10),
  label: value,
});
/** 14 rates, March 2026 to April 2027. October 2026 is missing, as in the real series. */
export const INFLATION_RATES: (number | null)[] = [3.1, 3.3, 3.6, 3.2, 3, 2.9, 3.4, null, 3.8, 3.9, 3.7, 3.5, 3.3, 5.2];
export function inflationProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { rates = INFLATION_RATES, us = 3.6 } = {},
): DatasetPublicProjection {
  const latest = monthAt(rates.length - 1);
  return {
    datasetId: "metro-inflation",
    releaseId: "release-1",
    revision: 1,
    digest: "e".repeat(64),
    approvedAt: "2027-05-13T02:00:00.000Z",
    release: {
      label: "Metro inflation",
      unit: "percent_change",
      value: rates.at(-1)!,
      period: month(latest),
      geography: { level: "metro", code: HUB_INFLATION_AREA, label: "New York–Newark–Jersey City" },
      adjustment: "not_seasonally_adjusted",
      points: rates.map((value, index) => ({
        period: `${monthAt(index)}-01`,
        value,
        ...(value === null ? { missingReason: "Not published" } : {}),
      })),
      comparators: [
        {
          label: "U.S.",
          unit: "percent_change",
          value: us,
          period: month(latest),
          geography: { level: "nation", code: "US", label: "United States" },
          adjustment: "not_seasonally_adjusted",
          source: {
            publisher: "Example statistics bureau",
            title: "National prices",
            url: "https://www.bls.gov/example-us.htm",
            seriesId: HUB_INFLATION_US_SERIES,
          },
          comparisonNote: "A different area.",
        },
      ],
      chartText: "Monthly rates.",
      methodNote: "Price survey <basket>.",
      source: {
        publisher: "Example statistics bureau",
        title: "Metro prices",
        url: "https://www.bls.gov/example-metro.htm",
        seriesId: HUB_INFLATION_SERIES,
      },
      releasedOn: "2027-05-12",
      verifiedOn: "2027-05-12",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

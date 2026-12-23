import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import { HUB_RENT_SERIES } from "../../../packages/content-core/src/data-hub-rent";

type Release = DatasetPublicProjection["release"];
/** An estimate and its margin of error. */
export type Estimate = [number, number];
const PLACES = [
  { level: "state", code: "PA", label: "Pennsylvania" },
  { level: "nation", code: "US", label: "United States" },
  { level: "state", code: "NY", label: "New York" },
] as const;

// Synthetic estimates. No source data.
export function rentProjection(
  changes: Partial<Release> = {},
  {
    year = 2031,
    nj = [2101, 21],
    us = [1802, 5],
    ny = [1950, 16],
    pa = [1503, 14],
  }: { year?: number; nj?: Estimate; us?: Estimate; ny?: Estimate; pa?: Estimate } = {},
): DatasetPublicProjection {
  const period = { start: `${year}-01-01`, end: `${year}-12-31`, label: String(year) };
  const source = {
    publisher: "Example statistics agency",
    title: "Table B25064",
    url: `https://data.census.gov/table/EXAMPLE${year}.B25064`,
    seriesId: HUB_RENT_SERIES,
  };
  return {
    datasetId: "rent",
    releaseId: "release-1",
    revision: 1,
    digest: "d".repeat(64),
    approvedAt: `${year + 1}-09-17T02:00:00.000Z`,
    release: {
      label: "Median gross rent",
      unit: "usd_month",
      value: nj[0],
      marginOfError: nj[1],
      period,
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: [{ period: period.start, value: nj[0], marginOfError: nj[1] }],
      comparators: PLACES.map((geography) => {
        const [value, marginOfError] = { US: us, NY: ny, PA: pa }[geography.code];
        return {
          label: geography.label,
          unit: "usd_month",
          value,
          marginOfError,
          period,
          geography: { ...geography },
          adjustment: "not_applicable",
          source: { publisher: source.publisher, title: source.title, url: source.url },
          comparisonNote: "The same table and year.",
        };
      }),
      chartText: "Rent by place.",
      methodNote: "One-year survey <sample>.",
      source,
      releasedOn: `${year + 1}-09-16`,
      verifiedOn: `${year + 1}-09-16`,
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import { HUB_INCOME_SERIES } from "../../../packages/content-core/src/data-hub-income";
import type { Estimate } from "./hub-rent";

type Release = DatasetPublicProjection["release"];
const PLACES = [
  { level: "state", code: "PA", label: "Pennsylvania" },
  { level: "nation", code: "US", label: "United States" },
  { level: "state", code: "NY", label: "New York" },
] as const;

// Synthetic estimates. No source data.
export function incomeProjection(
  changes: Partial<Release> = {},
  {
    year = 2031,
    nj = [130250, 1510],
    before = [128400, 1105],
    us = [98760, 240],
    ny = [104030, 1020],
    pa = [95610, 715],
  }: { year?: number; nj?: Estimate; before?: Estimate; us?: Estimate; ny?: Estimate; pa?: Estimate } = {},
): DatasetPublicProjection {
  const period = { start: `${year}-01-01`, end: `${year}-12-31`, label: String(year) };
  const source = {
    publisher: "Example statistics agency",
    title: "Income report",
    url: `https://www2.census.gov/example/${year}.pdf`,
    seriesId: HUB_INCOME_SERIES,
  };
  return {
    datasetId: "income",
    releaseId: "release-1",
    revision: 1,
    digest: "d".repeat(64),
    approvedAt: `${year + 1}-09-17T02:00:00.000Z`,
    release: {
      label: "Median household income",
      unit: "usd",
      value: nj[0],
      marginOfError: nj[1],
      period,
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: [
        { period: `${year - 1}-01-01`, value: before[0], marginOfError: before[1] },
        { period: period.start, value: nj[0], marginOfError: nj[1] },
      ],
      comparators: PLACES.map((geography) => {
        const [value, marginOfError] = { US: us, NY: ny, PA: pa }[geography.code];
        return {
          label: geography.label,
          unit: "usd",
          value,
          marginOfError,
          period,
          geography: { ...geography },
          adjustment: "not_applicable",
          source: { publisher: source.publisher, title: source.title, url: source.url },
          comparisonNote: "The same report and year.",
        };
      }),
      chartText: "Income by place.",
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

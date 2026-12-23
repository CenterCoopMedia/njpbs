import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import { HUB_UNINSURED_SERIES } from "../../../packages/content-core/src/data-hub-uninsured";
import type { Estimate } from "./hub-rent";

type Release = DatasetPublicProjection["release"];
// Synthetic estimates. No source data.
export function uninsuredProjection(
  changes: Partial<Release> = {},
  {
    year = 2031,
    nj = [6.3, 0.2],
    us = [9.1, 0.1],
    adults = [9.4, 0.6],
    children = [3.2, 0.3],
  }: { year?: number; nj?: Estimate; us?: Estimate; adults?: Estimate; children?: Estimate } = {},
): DatasetPublicProjection {
  const period = { start: `${year}-01-01`, end: `${year}-12-31`, label: String(year) };
  const source = {
    publisher: "Example statistics agency",
    title: "Coverage report",
    url: `https://www2.census.gov/example/${year}.pdf`,
    seriesId: HUB_UNINSURED_SERIES,
  };
  return {
    datasetId: "uninsured",
    releaseId: "release-1",
    revision: 1,
    digest: "d".repeat(64),
    approvedAt: `${year + 1}-09-17T02:00:00.000Z`,
    release: {
      label: "Uninsured rate",
      unit: "percent",
      value: nj[0],
      marginOfError: nj[1],
      period,
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: [{ period: period.start, value: nj[0], marginOfError: nj[1] }],
      breakdowns: [
        {
          title: "Age",
          rows: [
            { label: "Children under 19", value: children[0], marginOfError: children[1] },
            { label: "Adults ages 19–64", value: adults[0], marginOfError: adults[1] },
          ],
        },
      ],
      comparators: [
        {
          label: "United States",
          unit: "percent",
          value: us[0],
          marginOfError: us[1],
          period,
          geography: { level: "nation", code: "US", label: "United States" },
          adjustment: "not_applicable",
          source: { publisher: source.publisher, title: source.title, url: source.url },
          comparisonNote: "The same report and year.",
        },
      ],
      chartText: "Rate by place.",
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

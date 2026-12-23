import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import { HUB_COUNTIES, HUB_VOTERS_SERIES, hubVoterListTitle } from "../../../packages/content-core/src/data-hub-voters";

// Synthetic counts. No source data.
export const REPORTS: [string, number][] = [
  ["2030-05-01", 7_000_000],
  ["2031-03-15", 7_100_000],
  ["2031-05-01", 7_070_000],
];
export const reportUrl = (date: string) => `https://www.nj.gov/state/elections/example-${date}.pdf`;
/** The first 20 counties grow by 10,000. Warren holds the rest. */
export function counties(total: number): { label: string; value: number }[] {
  const rows = HUB_COUNTIES.slice(0, 20).map((label, index) => ({ label, value: 200_000 + index * 10_000 }));
  return [...rows, { label: "Warren", value: total - rows.reduce((sum, row) => sum + row.value, 0) }];
}
export function votersProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  reports = REPORTS,
): DatasetPublicProjection {
  const [date, value] = reports.at(-1)!;
  const geography = { level: "state", code: "NJ", label: "New Jersey" } as const;
  const day = (at: string) => ({ start: at, end: at, label: hubVoterListTitle(at) });
  const source = (at: string) => ({
    publisher: "Example elections office",
    title: "County registration report",
    url: reportUrl(at),
  });
  return {
    datasetId: "registered-voters",
    releaseId: "release-1",
    revision: 1,
    digest: "a".repeat(64),
    approvedAt: "2031-05-11T12:00:00.000Z",
    release: {
      label: "Registered voters",
      unit: "people",
      value,
      period: day(date),
      geography,
      adjustment: "not_applicable",
      points: reports.map(([at, total]) => ({ period: at, value: total })),
      breakdowns: reports.map(([at, total]) => ({ title: hubVoterListTitle(at), rows: counties(total) })),
      comparators: reports.slice(0, -1).map(([at, total]) => ({
        label: `Registered voters on ${hubVoterListTitle(at)}`,
        unit: "people",
        value: total,
        period: day(at),
        geography,
        adjustment: "not_applicable",
        source: source(at),
        comparisonNote: "An earlier report.",
      })),
      chartText: "Three dated reports.",
      methodNote: "Registrations <sample>.",
      source: { ...source(date), seriesId: HUB_VOTERS_SERIES },
      releasedOn: "2031-05-05",
      verifiedOn: "2031-05-10",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

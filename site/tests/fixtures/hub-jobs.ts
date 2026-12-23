import { HUB_JOBS_LEVEL_SERIES, HUB_JOBS_SERIES } from "../../../packages/content-core/src/data-hub-jobs";
import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";

// Synthetic jobs. No source data.
const monthAt = (index: number) => new Date(Date.UTC(2026, 2 + index, 1)).toISOString().slice(0, 7);
const month = (value: string) => ({
  start: `${value}-01`,
  end: new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5)), 0)).toISOString().slice(0, 10),
  label: value,
});
/** 14 monthly changes, March 2026 to April 2027, that end with −1,200 and +5,300. */
export const JOBS_CHANGES: (number | null)[] = [
  900, -400, 1500, 0, 700, -300, 2100, 600, -800, 1100, 400, 200, -1200, 5300,
];
/** Ten changes that add up to 5,300, in the source's order. */
export const JOBS_INDUSTRIES: [string, number][] = [
  ["Construction", -400],
  ["Manufacturing", 600],
  ["Trade, transportation & utilities", 1900],
  ["Information", 0],
  ["Financial activities", -1500],
  ["Professional and business services", 800],
  ["Private education and health services", 3200],
  ["Leisure and hospitality", 700],
  ["Other services", 0],
  ["Government", 0],
];
export function jobsProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { jobs = JOBS_CHANGES, level = 4_400_000, industries = JOBS_INDUSTRIES } = {},
): DatasetPublicProjection {
  const latest = monthAt(jobs.length - 1);
  const source = {
    publisher: "Example labor department",
    title: "Monthly jobs report",
    url: "https://www.nj.gov/labor/example.shtml",
  };
  return {
    datasetId: "jobs-by-industry",
    releaseId: "release-1",
    revision: 1,
    digest: "d".repeat(64),
    approvedAt: "2027-05-21T02:00:00.000Z",
    release: {
      label: "Monthly change in nonfarm jobs",
      unit: "jobs",
      value: jobs.at(-1)!,
      period: month(latest),
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "seasonally_adjusted",
      points: jobs.map((value, index) => ({
        period: `${monthAt(index)}-01`,
        value,
        ...(value === null ? { missingReason: "Not published" } : {}),
      })),
      breakdowns: [{ title: "Jobs by <industry>", rows: industries.map(([label, value]) => ({ label, value })) }],
      comparators: [
        {
          label: "Nonfarm jobs",
          unit: "jobs",
          value: level,
          period: month(latest),
          geography: { level: "state", code: "NJ", label: "New Jersey" },
          adjustment: "seasonally_adjusted",
          source: { ...source, seriesId: HUB_JOBS_LEVEL_SERIES },
          comparisonNote: "",
        },
      ],
      chartText: "Monthly changes.",
      methodNote: "Employer survey <sample>.",
      source: { ...source, seriesId: HUB_JOBS_SERIES },
      releasedOn: "2027-05-20",
      verifiedOn: "2027-05-20",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

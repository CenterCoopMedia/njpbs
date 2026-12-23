import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";
import { HUB_BUDGET_SERIES } from "../../../packages/content-core/src/data-hub-budget";

// Synthetic amounts in millions of dollars. No source data.
export const TYPES: [string, number][] = [
  ["State aid", 26_000],
  ["Grants-in-aid", 24_000],
  ["Direct state services", 14_000],
  ["Capital construction", 5_000],
  ["Debt service", 1_000],
];
export const DEPARTMENTS: [string, number][] = [
  ["Debt Service", 1_000],
  ["Treasury", 7_000],
  ["Education", 25_000],
  ["Corrections", 1_500],
  ["Human Services", 14_000],
  ["Children and Families", 4_000],
  ["Health", 2_000],
  ["Interdepartmental Accounts", 9_000],
  ["Transportation", 6_000],
  ["Judiciary", 500],
];
export function budgetProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  types = TYPES,
  departments = DEPARTMENTS,
  year = 2031,
): DatasetPublicProjection {
  const value = types.reduce((sum, [, amount]) => sum + amount, 0) * 1e6;
  const list = (title: string, rows: [string, number][]) => ({
    title,
    rows: rows.map(([label, amount]) => ({ label, value: amount * 1e6 })),
  });
  return {
    datasetId: "state-budget",
    releaseId: "release-1",
    revision: 1,
    digest: "f".repeat(64),
    approvedAt: `${year - 1}-07-11T12:00:00.000Z`,
    release: {
      label: "State government budget",
      unit: "usd",
      value,
      period: { start: `${year - 1}-07-01`, end: `${year}-06-30`, label: `Fiscal year ${year}` },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: [{ period: `${year}-06-30`, value }],
      breakdowns: [list("Spending types", types), list("Departments and accounts", departments)],
      comparators: [],
      chartText: "Enacted budget.",
      methodNote: "Enacted act <sample>.",
      source: {
        publisher: "Example legislative office",
        title: "Budget scoresheet",
        url: "https://pub.njleg.state.nj.us/example.pdf",
        seriesId: HUB_BUDGET_SERIES,
      },
      releasedOn: `${year - 1}-07-01`,
      verifiedOn: `${year - 1}-07-10`,
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

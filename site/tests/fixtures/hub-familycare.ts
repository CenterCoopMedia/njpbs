import {
  HUB_FAMILYCARE_CATEGORIES,
  HUB_FAMILYCARE_SERIES,
} from "../../../packages/content-core/src/data-hub-familycare";
import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";

// Synthetic numbers. No source data.
const month = (index: number) => new Date(Date.UTC(2027, index, 1)).toISOString().slice(0, 10);
const ENROLLED_2027 = [
  1650000, 1652000, 1649000, 1641000, 1638000, 1640000, 1631000, 1629000, 1630000, 1622000, 1618000, 1612000,
];
/** January to May 2028. */
export const ENROLLED_2028 = [1600000, 1604200, 1598700, 1589300, 1591400];
/** Four fixed categories, and the rest of the total as adults. */
export const eligibility = (total: number) =>
  HUB_FAMILYCARE_CATEGORIES.map((label, index) => ({
    label,
    value: [90000, 1500, 170000, 700000, total - 961500][index],
  }));
export function familyCareProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { before = ENROLLED_2027, now = ENROLLED_2028 } = {},
): DatasetPublicProjection {
  return {
    datasetId: "nj-familycare",
    releaseId: "release-1",
    revision: 1,
    digest: "a".repeat(64),
    approvedAt: "2028-06-10T02:00:00.000Z",
    release: {
      label: "NJ FamilyCare enrollment",
      unit: "people",
      value: now.at(-1)!,
      period: {
        start: month(11 + now.length),
        end: new Date(Date.UTC(2028, now.length, 0)).toISOString().slice(0, 10),
        label: "Newest month",
      },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_seasonally_adjusted",
      points: [...before, ...now].map((value, index) => ({ period: month(index), value })),
      breakdowns: [{ title: "Eligibility categories", rows: eligibility(now.at(-1)!) }],
      comparators: [],
      chartText: "Monthly enrollment.",
      methodNote: "People enrolled <each month>.",
      source: {
        publisher: "Example state agency",
        title: "Enrollment counts",
        url: "https://www.nj.gov/humanservices/example.pdf",
        seriesId: HUB_FAMILYCARE_SERIES,
      },
      releasedOn: "2028-06-09",
      verifiedOn: "2028-06-09",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

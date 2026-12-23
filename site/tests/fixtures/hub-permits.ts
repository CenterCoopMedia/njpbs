import { HUB_PERMITS_SERIES } from "../../../packages/content-core/src/data-hub-permits";
import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";

// Synthetic numbers. No source data.
const month = (index: number) => new Date(Date.UTC(2027, index, 1)).toISOString().slice(0, 10);
export const PERMITS_2027 = [2100, 2200, 2300, 2400, 2500, 2600, 2700, 2800, 2900, 3000, 3100, 3200];
/** January to May 2028. */
export const PERMITS_2028 = [2050, 2300, 2300, 2150, 2350];
export function permitsProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { before = PERMITS_2027, now = PERMITS_2028 } = {},
): DatasetPublicProjection {
  const counts = [...before, ...now];
  return {
    datasetId: "nj-housing-permits",
    releaseId: "release-1",
    revision: 1,
    digest: "d".repeat(64),
    approvedAt: "2028-06-28T02:00:00.000Z",
    release: {
      label: "Housing units permitted",
      unit: "number",
      value: now.reduce((total, value) => total + value, 0),
      period: {
        start: "2028-01-01",
        end: new Date(Date.UTC(2028, now.length, 0)).toISOString().slice(0, 10),
        label: "2028 to date",
      },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_seasonally_adjusted",
      points: counts.map((value, index) => ({ period: month(index), value })),
      comparators: [],
      chartText: "Monthly units.",
      methodNote: "Units with a permit <each month>.",
      source: {
        publisher: "Example census office",
        title: "Permit counts",
        url: "https://fred.stlouisfed.org/data/EXAMPLE",
        seriesId: HUB_PERMITS_SERIES,
      },
      releasedOn: "2028-06-27",
      verifiedOn: "2028-06-27",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

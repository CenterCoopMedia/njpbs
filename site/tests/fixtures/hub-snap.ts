import { HUB_SNAP_SERIES } from "../../../packages/content-core/src/data-hub-snap";
import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";

// Synthetic counts. No source data.
const month = (index: number) => ({
  start: new Date(Date.UTC(2027, index, 1)).toISOString().slice(0, 10),
  end: new Date(Date.UTC(2027, index + 1, 0)).toISOString().slice(0, 10),
  label: new Date(Date.UTC(2027, index, 1)).toISOString().slice(0, 7),
});
export const SNAP_2027 = [
  700000, 702000, 704000, 706000, 708000, 710000, 712000, 714000, 716000, 718000, 720000, 722000,
];
/** January to May 2028. March is missing. */
export const SNAP_2028: (number | null)[] = [710500, 698490, null, 706000, 676848];
export function snapProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { before = SNAP_2027 as (number | null)[], now = SNAP_2028 } = {},
): DatasetPublicProjection {
  const counts = [...before, ...now];
  return {
    datasetId: "nj-snap",
    releaseId: "release-1",
    revision: 1,
    digest: "f".repeat(64),
    approvedAt: "2028-07-13T02:00:00.000Z",
    release: {
      label: "People receiving NJ SNAP",
      unit: "people",
      value: counts.at(-1)!,
      period: month(counts.length - 1),
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_seasonally_adjusted",
      points: counts.map((value, index) => ({
        period: month(index).start,
        value,
        ...(value === null ? { missingReason: "Not published" } : {}),
      })),
      comparators: [],
      chartText: "Monthly people.",
      methodNote: "People with an issuance <each month>.",
      source: {
        publisher: "Example state agency",
        title: "Program counts",
        url: "https://www.nj.gov/humanservices/example.pdf",
        seriesId: HUB_SNAP_SERIES,
      },
      releasedOn: "2028-07-12",
      verifiedOn: "2028-07-12",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

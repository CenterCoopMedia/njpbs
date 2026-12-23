import { HUB_NORMALS_TITLE } from "../../../packages/content-core/src/data-hub-normals";
import { HUB_PRECIPITATION_SERIES } from "../../../packages/content-core/src/data-hub-precipitation";
import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";

// Synthetic numbers. No source data.
const month = (index: number) => new Date(Date.UTC(2027, index, 1)).toISOString().slice(0, 10);
const cents = (value: number) => Math.round(value * 100) / 100;
export const RAIN_2027 = [3.1, 2.6, 4.4, 3.3, 4.1, 3.9, 5.2, 4.8, 3.7, 4.6, 3.2, 4.5];
/** January to May 2028. March is equal to its normal. */
export const RAIN_2028 = [2.25, 3.75, 4.2, 3.05, 6.15];
export const RAIN_NORMALS = [3.5, 2.9, 4.2, 3.7, 3.8, 4.3, 4.7, 4.6, 4.2, 4.1, 3.4, 4.3];
const MONTHS = "January February March April May June July August September October November December".split(" ");
export const normalRows = RAIN_NORMALS.map((value, index) => ({ label: MONTHS[index], value }));
export function precipitationProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { before = RAIN_2027, now = RAIN_2028 } = {},
): DatasetPublicProjection {
  return {
    datasetId: "nj-precipitation",
    releaseId: "release-1",
    revision: 1,
    digest: "e".repeat(64),
    approvedAt: "2028-06-08T02:00:00.000Z",
    release: {
      label: "Statewide precipitation",
      unit: "inches",
      value: cents(now.reduce((total, value) => total + value, 0)),
      period: {
        start: "2028-01-01",
        end: new Date(Date.UTC(2028, now.length, 0)).toISOString().slice(0, 10),
        label: "2028 to date",
      },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: [...before, ...now].map((value, index) => ({ period: month(index), value })),
      breakdowns: [{ title: HUB_NORMALS_TITLE, rows: normalRows }],
      comparators: [],
      chartText: "Monthly inches.",
      methodNote: "Rain and melted snow <each month>.",
      source: {
        publisher: "Example climate office",
        title: "Monthly totals",
        url: "https://climate.rutgers.edu/example",
        seriesId: HUB_PRECIPITATION_SERIES,
      },
      releasedOn: "2028-06-07",
      verifiedOn: "2028-06-07",
      changeKind: "new_release",
      changeNote: "",
      reuse: { display: "allowed", exports: "allowed", note: "Example <credit>" },
      ...changes,
    },
  };
}

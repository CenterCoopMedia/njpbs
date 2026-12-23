import { HUB_NORMALS_TITLE } from "../../../packages/content-core/src/data-hub-normals";
import { HUB_TEMPERATURE_SERIES } from "../../../packages/content-core/src/data-hub-temperature";
import type { DatasetPublicProjection } from "../../../packages/content-core/src/data-figure";

// Synthetic numbers. No source data.
const month = (index: number) => new Date(Date.UTC(2027, index, 1)).toISOString().slice(0, 10);
const MEANS_2027 = [30.2, 35.1, 40.3, 52.2, 60.8, 70.1, 76.0, 74.4, 66.1, 56.9, 45.7, 35.5];
/** January to May 2028. March is equal to its normal. */
export const MEANS_2028 = [28.4, 36.9, 41.5, 50.3, 63.6];
export const MEAN_NORMALS = [31.5, 33.5, 41.5, 51.0, 61.0, 70.5, 75.5, 73.5, 67.0, 55.5, 45.0, 36.5];
const MONTHS = "January February March April May June July August September October November December".split(" ");
export const meanNormalRows = MEAN_NORMALS.map((value, index) => ({ label: MONTHS[index], value }));
export function temperatureProjection(
  changes: Partial<DatasetPublicProjection["release"]> = {},
  { before = MEANS_2027, now = MEANS_2028 } = {},
): DatasetPublicProjection {
  return {
    datasetId: "nj-temperature",
    releaseId: "release-1",
    revision: 1,
    digest: "f".repeat(64),
    approvedAt: "2028-06-08T02:00:00.000Z",
    release: {
      label: "Statewide average temperature",
      unit: "fahrenheit",
      value: now.at(-1)!,
      period: {
        start: month(11 + now.length),
        end: new Date(Date.UTC(2028, now.length, 0)).toISOString().slice(0, 10),
        label: "Newest month",
      },
      geography: { level: "state", code: "NJ", label: "New Jersey" },
      adjustment: "not_applicable",
      points: [...before, ...now].map((value, index) => ({ period: month(index), value })),
      breakdowns: [{ title: HUB_NORMALS_TITLE, rows: meanNormalRows }],
      comparators: [],
      chartText: "Monthly means.",
      methodNote: "Mean of the whole state <each month>.",
      source: {
        publisher: "Example climate office",
        title: "Monthly means",
        url: "https://climate.rutgers.edu/example",
        seriesId: HUB_TEMPERATURE_SERIES,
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

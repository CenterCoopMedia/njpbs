import type { DatasetGeography, DatasetMargin, DatasetRelease } from "./datasets.ts";

/** What the American Community Survey one-year figures read from a release. */
export type CensusRelease = Pick<
  DatasetRelease,
  "unit" | "value" | "marginOfError" | "period" | "geography" | "points" | "comparators" | "source"
> & { reuse: Pick<DatasetRelease["reuse"], "exports" | "note"> };
/** One estimate with its margin of error at the 90% confidence level. */
export interface CensusEstimate {
  id: string;
  label: string;
  value: number;
  moe: number;
}
export type CensusPlace = Pick<DatasetGeography, "level" | "code" | "label">;
export const CENSUS_US: CensusPlace = { level: "nation", code: "US", label: "United States" };
export const CENSUS_NY: CensusPlace = { level: "state", code: "NY", label: "New York" };
export const CENSUS_PA: CensusPlace = { level: "state", code: "PA", label: "Pennsylvania" };
const CENSUS_HOSTS = ["https://data.census.gov/", "https://www.census.gov/", "https://www2.census.gov/"];

interface CensusRules {
  /** The figure in a message, such as "median rent". */
  name: string;
  /** The Census table that the source address names. */
  table: string;
  places: CensusPlace[];
  isEstimate: (row: { value: number | null } & DatasetMargin) => boolean;
  /** What isEstimate accepts, as one or more sentences. */
  limits: string;
}

export const isNewJersey = (release: Pick<DatasetRelease, "geography">): boolean =>
  release.geography.level === "state" && release.geography.code === "NJ";
/** The Census Bureau's test: two estimates differ at the 90% level when their difference passes this margin. */
export const censusDiffers = (first: CensusEstimate, second: CensusEstimate): boolean =>
  Math.abs(first.value - second.value) > Math.hypot(first.moe, second.moe);

/** The survey year, then New Jersey and each place in order, or a staff message. A field path before the colon marks
 * that field in Boardwalk. */
export function censusEstimates(
  release: CensusRelease,
  { name, table, places, isEstimate, limits }: CensusRules,
): { year: number; rows: CensusEstimate[] } | string {
  const year = Number(release.period.start.slice(0, 4)),
    { url } = release.source;
  if (release.period.start !== `${year}-01-01` || release.period.end !== `${year}-12-31`)
    return `period: The Data Hub ${name} needs a period of one full calendar year, the survey year.`;
  if (!CENSUS_HOSTS.some((host) => url.startsWith(host)) || !url.toUpperCase().includes(table))
    return `source.url: The Data Hub ${name} needs the address of table ${table} on data.census.gov, www.census.gov or www2.census.gov.`;
  if (!isEstimate(release))
    return `${release.marginOfError === undefined ? "marginOfError" : "value"}: The Data Hub ${name} needs an estimate and its margin of error. ${limits}`;
  const point = release.points[0];
  if (
    release.points.length !== 1 ||
    point.period !== `${year}-01-01` ||
    point.value !== release.value ||
    point.marginOfError !== release.marginOfError
  )
    return `points: The Data Hub ${name} needs one observation, dated January 1 of the survey year, with the value and the margin of error of the release.`;
  const found = places.map((place) =>
    release.comparators.find(({ geography }) => geography.level === place.level && geography.code === place.code),
  );
  if (release.comparators.length !== places.length || found.some((row) => !row))
    return `comparators: The Data Hub ${name} needs one comparison for each of these places: ${places.map(({ label, code }) => `${label} (${code})`).join(", ")}.`;
  const wrong = release.comparators.findIndex(
    (row) =>
      !isEstimate(row) ||
      row.period.start !== release.period.start ||
      row.period.end !== release.period.end ||
      row.source.url !== url,
  );
  if (wrong >= 0)
    return `comparators.${wrong}: The Data Hub ${name} needs an estimate and its margin of error from the same table and the same year. Use the same source address. ${limits}`;
  return {
    year,
    rows: [
      { id: "NJ", label: "New Jersey", value: release.value, moe: release.marginOfError! },
      ...places.map(({ code, label }, index) => ({
        id: code,
        label,
        value: found[index]!.value,
        moe: found[index]!.marginOfError!,
      })),
    ],
  };
}
/** The income, rent and health insurance figures share one release date in the calendar. */
export function censusCalendar<Row extends { dataset: string }>(
  calendar: Row[],
  year: number,
  nextReleaseOn: string | undefined,
): Row[] {
  if (!nextReleaseOn) return calendar;
  return calendar.map((row) =>
    row.dataset === "medianincome"
      ? { ...row, date: nextReleaseOn, label: `${year + 1} ACS 1-year estimates (income, rent, uninsured)` }
      : row,
  );
}

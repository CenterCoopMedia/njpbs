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
  /** The Census table that the source address names. A figure from a Census report has none. */
  table?: string;
  /** The figure compares the survey year with the year before. */
  yearBefore?: boolean;
  places: CensusPlace[];
  isEstimate: (row: { value: number | null } & DatasetMargin) => boolean;
  /** What isEstimate accepts, as one or more sentences. */
  limits: string;
}

export const isNewJersey = (release: Pick<DatasetRelease, "geography">): boolean =>
  release.geography.level === "state" && release.geography.code === "NJ";
type Tested = Pick<CensusEstimate, "value" | "moe">;
/** The Census Bureau's test for two separate estimates: they differ at the 90% level when their difference passes this
 * margin. The small number absorbs the rounding of decimals such as 0.7. */
export const censusDiffers = (first: Tested, second: Tested): boolean =>
  Math.abs(first.value - second.value) > Math.hypot(first.moe, second.moe) + 1e-9;

/** A sentence about two estimates that the margins of error cannot tell apart, or nothing. A space comes first. New
 * Jersey is part of the U.S. estimate, so this is not a significance test. */
export function censusMarginNote(first: Tested, second: Tested, measure: string): string {
  if (first.value === second.value) return ` Each estimate has a margin of error, so the true ${measure} can differ.`;
  return censusDiffers(first, second) ? "" : " The margins of error are large enough to explain this difference.";
}

/** The survey year, then New Jersey and each place in order, or a staff message. A field path before the colon marks
 * that field in Boardwalk. */
export function censusEstimates(
  release: CensusRelease,
  { name, table, yearBefore = false, places, isEstimate, limits }: CensusRules,
): { year: number; rows: CensusEstimate[]; before: CensusEstimate | undefined } | string {
  const year = Number(release.period.start.slice(0, 4)),
    { url } = release.source;
  if (release.period.start !== `${year}-01-01` || release.period.end !== `${year}-12-31`)
    return `period: The Data Hub ${name} needs a period of one full calendar year, the survey year.`;
  if (!CENSUS_HOSTS.some((host) => url.startsWith(host)) || (table && !url.toUpperCase().includes(table)))
    return `source.url: The Data Hub ${name} needs the address of ${table ? `table ${table}` : "the Census report or table"} on data.census.gov, www.census.gov or www2.census.gov.`;
  if (!isEstimate(release))
    return `${release.marginOfError === undefined ? "marginOfError" : "value"}: The Data Hub ${name} needs an estimate and its margin of error. ${limits}`;
  const point = release.points.at(-1),
    first = yearBefore ? release.points[0] : undefined;
  if (
    release.points.length !== (yearBefore ? 2 : 1) ||
    !point ||
    point.period !== `${year}-01-01` ||
    point.value !== release.value ||
    point.marginOfError !== release.marginOfError
  )
    return `points: The Data Hub ${name} needs ${yearBefore ? "two observations, one for the year before and then one" : "one observation"} for the survey year. The survey year is dated January 1 and has the value and the margin of error of the release.`;
  if (first && (first.period !== `${year - 1}-01-01` || !isEstimate(first)))
    return `points.0: The Data Hub ${name} needs the estimate for the year before and its margin of error, dated January 1 of that year. ${limits}`;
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
    before: first && { id: "NJ", label: "New Jersey", value: first.value!, moe: first.marginOfError! },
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
/** The income, rent and health insurance figures share one release date in the calendar. The latest one stays, in any
 * order of the figures. */
export function censusCalendar<Row extends { dataset: string; date: string }>(
  calendar: Row[],
  year: number,
  nextReleaseOn: string | undefined,
): Row[] {
  if (!nextReleaseOn) return calendar;
  return calendar.map((row) =>
    row.dataset === "medianincome" && nextReleaseOn > row.date
      ? { ...row, date: nextReleaseOn, label: `${year + 1} ACS 1-year estimates (income, rent, uninsured)` }
      : row,
  );
}

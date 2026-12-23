import type { DatasetRelease } from "./datasets.ts";
import { hubCategories } from "./data-hub-electricity.ts";
import { monthName, shiftMonth } from "./data-hub-months.ts";

/** The climate figures compare each month with its normal. A release holds the 12 normals as categories. */
export const HUB_NORMALS_TITLE = "1991–2020 normal";
/** January to December, as the categories name them. */
const MONTHS = Array.from({ length: 12 }, (_, index) => monthName(shiftMonth("2000-01", index), "long", false));
/** The normals from January to December, or null when one is missing or wrong. */
export function monthlyNormals(
  release: Pick<DatasetRelease, "breakdowns">,
  isValid: (value: number) => boolean,
): number[] | null {
  const breakdown = hubCategories(release);
  const rows = breakdown?.rows ?? [];
  return breakdown?.title === HUB_NORMALS_TITLE &&
    rows.length === 12 &&
    rows.every((row, index) => row.label === MONTHS[index] && isValid(row.value))
    ? rows.map((row) => row.value)
    : null;
}

interface Departure {
  /** YYYY-MM */
  date: string;
  departure: number;
}
/** For example "Wetter than normal: May. Drier than normal: January, April." The reader has the same text. */
export function normalGroups(rows: readonly Departure[], above: string, below: string): string {
  const names = (test: (departure: number) => boolean) =>
    rows
      .filter((row) => test(row.departure))
      .map((row) => monthName(row.date, "long", false))
      .join(", ");
  return [
    [above, names((departure) => departure > 0)],
    [below, names((departure) => departure < 0)],
    ["Equal to", names((departure) => departure === 0)],
  ]
    .flatMap(([label, list]) => (list ? [`${label} normal: ${list}.`] : []))
    .join(" ");
}

export type DeparturePalette = { secondary: string; grid: string; data: string; highlight: string };
/** The built embed already holds the resolved design tokens. Its zero line has the color of a month above normal. */
export function departurePalette(shell: string): DeparturePalette {
  return {
    secondary: /<text [^>]*fill="([^"]+)"/.exec(shell)![1],
    grid: /<line [^>]*stroke="([^"]+)" stroke-width="1"/.exec(shell)![1],
    data: /<rect [^>]*fill="([^"]+)"/.exec(shell)![1],
    highlight: /<line [^>]*stroke="([^"]+)" stroke-width="2"/.exec(shell)![1],
  };
}

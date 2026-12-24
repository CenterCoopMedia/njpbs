import type { DatasetPeriod } from "./datasets.ts";

/** Months are written YYYY-MM. */
export const shiftMonth = (date: string, months: number) =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + months, 1)).toISOString().slice(0, 7);
const lastDay = (date: string) =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).toISOString().slice(0, 10);
/** The period is exactly this calendar month. */
export const isFullMonth = (period: DatasetPeriod, date: string) =>
  /^\d{4}-\d{2}$/.test(date) && period.start === `${date}-01` && period.end === lastDay(date);
/** Each observation is dated the first of its month, with no month left out. */
export const areMonthsInARow = (points: readonly { period: string }[]) =>
  points.every(
    (point, index) =>
      point.period.endsWith("-01") &&
      (index === 0 || point.period.slice(0, 7) === shiftMonth(points[index - 1].period, 1)),
  );
const month = (month: "long" | "short", year?: "numeric") =>
  new Intl.DateTimeFormat("en-US", { month, year, timeZone: "UTC" });
const MONTH = { long: month("long"), short: month("short") };
const MONTH_AND_YEAR = { long: month("long", "numeric"), short: month("short", "numeric") };
export const monthName = (date: string, length: "long" | "short" = "long", year = true) =>
  (year ? MONTH_AND_YEAR : MONTH)[length].format(new Date(`${date}-01T00:00:00Z`));

const COUNTS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** The words for the months from January to this month (YYYY-MM). */
export function yearToDate(last: string) {
  const year = Number(last.slice(0, 4)),
    count = Number(last.slice(5)),
    now = monthName(last, "long", false),
    name = monthName(last, "short", false),
    several = count > 1,
    word = COUNTS[count - 1];
  return {
    year,
    prior: year - 1,
    now,
    several,
    range: `${several ? "January–" : ""}${now}`,
    short: `${several ? "Jan.–" : ""}${name === "May" ? name : `${name}.`}`,
    same: several ? `${word} months` : "month",
    all: several ? `all ${word} months` : "the month",
  };
}

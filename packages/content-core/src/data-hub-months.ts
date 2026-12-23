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
export const monthName = (date: string, month: "long" | "short" = "long", year = true) =>
  new Intl.DateTimeFormat("en-US", { month, ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }).format(
    new Date(`${date}-01T00:00:00Z`),
  );

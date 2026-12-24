// Corrections on a Post (#360). Each one says what was wrong and on which day it was put right.
// The public story shows them below the byline and keeps its original publication date.

export const POST_CORRECTIONS_MAX = 10;
export const POST_CORRECTION_TEXT_MAX = 1000;

export interface PostCorrection {
  /** Station calendar day, YYYY-MM-DD. */
  date: string;
  /** Plain text. */
  text: string;
}

function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

function isCorrection(value: unknown): value is PostCorrection {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 2) return false;
  const { date, text } = value as Record<string, unknown>;
  return (date === "" || isDay(date)) && typeof text === "string" && text.length <= POST_CORRECTION_TEXT_MAX;
}

/** Null when a draft can hold this list. A draft can hold a correction that is not finished. */
export function postCorrectionsError(value: unknown): string | null {
  if (value === undefined) return null;
  return Array.isArray(value) && value.length <= POST_CORRECTIONS_MAX && value.every(isCorrection)
    ? null
    : `A Post holds up to ${POST_CORRECTIONS_MAX} corrections, each with a date and up to ${POST_CORRECTION_TEXT_MAX} characters of text.`;
}

/** Null when readers can see this list on a story that goes live on the station day `today`. */
export function publicPostCorrectionsError(value: unknown, today: string): string | null {
  const error = postCorrectionsError(value);
  if (error || value === undefined) return error;
  for (const { date, text } of value as PostCorrection[]) {
    if (!text.trim()) return "Write the text of each correction, or remove the empty one.";
    if (!date) return "Choose a date for each correction.";
    if (date > today) return "A correction cannot have a date after the day the story is published.";
  }
  return null;
}

/** The finished corrections that a page shows, in saved order. */
export function postCorrections(value: unknown): PostCorrection[] {
  if (value === undefined || postCorrectionsError(value) !== null) return [];
  return (value as PostCorrection[])
    .map(({ date, text }) => ({ date, text: text.trim() }))
    .filter(({ date, text }) => date && text);
}

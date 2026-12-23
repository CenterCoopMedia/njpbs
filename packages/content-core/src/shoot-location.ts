// "Where it was shot" on photos and videos (#832): an optional place name, never a position.
// Boardwalk and the server both use this check.

export const MAX_SHOOT_LOCATION_LENGTH = 200;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
/** Degrees with minutes, and seconds when there are any: "40 44 9" or "40-44.15". */
const DEGREES = String.raw`\d{1,3}[\s:'’′-]+\d{1,2}(?:\.\d+)?(?:[\s:'’′-]+\d{1,2}(?:\.\d+)?)?[\s'’′"”″]*`;
// Coordinates in any precision. "Route 9, exit 38.5" and "Mile 12.5 -14.5" are places.
const COORDINATES = [
  // Two numbers with three or more decimals.
  /\d{1,3}\.\d{3,}[^\d.]{1,12}\d{1,3}\.\d{3,}/u,
  // A number of degrees.
  /\d\s*[°º]/u,
  // Two numbers with two or more decimals, side by side.
  /\d{1,3}\.\d{2,}\s*[NS]?[\s,;/]+[-+−–]?\s*[EW]?\s*\d{1,3}\.\d{2,}/iu,
  // Two decimal numbers with compass letters.
  /\d{1,3}\.\d+\s*[NS][\s,;/]+\d{1,3}\.\d+\s*[EW]\b/iu,
  // Nothing but two decimal numbers.
  /^[^\p{L}\d]*\d{1,3}\.\d+[\s,;/]+[-+−–]?\d{1,3}\.\d+[^\p{L}\d]*$/u,
  // Degrees, minutes and seconds without a degree sign, with the compass letter after or before.
  new RegExp(String.raw`${DEGREES}[NS][\s,;/]+${DEGREES}[EW]\b`, "iu"),
  new RegExp(String.raw`\b[NS]\s*${DEGREES}[\s,;/]*[EW]\s*${DEGREES}`, "iu"),
];

/** Why a place cannot be saved, or null. An empty value clears the place. */
export function shootLocationProblem(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length > MAX_SHOOT_LOCATION_LENGTH) {
    return `Where it was shot must be ${MAX_SHOOT_LOCATION_LENGTH} characters or fewer.`;
  }
  if (LINE_BREAK.test(value.trim())) return "Where it was shot must fit on one line.";
  if (COORDINATES.some((pattern) => pattern.test(value))) {
    return "Enter a place name for where it was shot, not coordinates.";
  }
  return null;
}

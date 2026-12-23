"use strict";

// "Where it was shot" on photos and videos (#832): an optional place name, never a position.

const MAX_SHOOT_LOCATION_LENGTH = 200;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
// Coordinates in any precision: two numbers with three or more decimals, a number of degrees, two
// numbers with two or more decimals and a sign on the second, two decimal numbers with compass
// letters, or nothing but two decimal numbers. "Route 9, exit 38.5" and "Mile 12.5 -14.5" are places.
// admin/src/lib/shoot-location.ts holds the same check for the form.
const COORDINATES = [
  /\d{1,3}\.\d{3,}[^\d.]{1,12}\d{1,3}\.\d{3,}/u,
  /\d\s*[°º]/u,
  /\d{1,3}\.\d{2,}[\s,;/]+[-−–]\d{1,3}\.\d{2,}/u,
  /\d{1,3}\.\d+\s*[NS][\s,;/]+\d{1,3}\.\d+\s*[EW]\b/iu,
  /^[^\p{L}\d]*\d{1,3}\.\d+[\s,;/]+[-+−–]?\d{1,3}\.\d+[^\p{L}\d]*$/u,
];

/** Why a typed place cannot be saved, or null. An empty value clears the place. */
function shootLocationProblem(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length > MAX_SHOOT_LOCATION_LENGTH) {
    return `Where it was shot must be ${MAX_SHOOT_LOCATION_LENGTH} characters or fewer.`;
  }
  if (LINE_BREAK.test(value.trim())) return "Where it was shot must fit on one line.";
  if (COORDINATES.some((pattern) => pattern.test(value)))
    return "Enter a place name for where it was shot, not coordinates.";
  return null;
}

module.exports = { MAX_SHOOT_LOCATION_LENGTH, shootLocationProblem };

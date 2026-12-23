"use strict";

// "Where it was shot" on photos and videos (#832): an optional place name, never a position.

const MAX_SHOOT_LOCATION_LENGTH = 200;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
// A pair of decimal numbers with three or more decimals, or a number of degrees.
// admin/src/lib/shoot-location.ts holds the same check for the form.
const COORDINATES = /\d{1,3}\.\d{3,}[^\d.]{1,12}\d{1,3}\.\d{3,}|\d\s*[°º]/u;

/** Why a typed place cannot be saved, or null. An empty value clears the place. */
function shootLocationProblem(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length > MAX_SHOOT_LOCATION_LENGTH) {
    return `Where it was shot must be ${MAX_SHOOT_LOCATION_LENGTH} characters or fewer.`;
  }
  if (LINE_BREAK.test(value.trim())) return "Where it was shot must fit on one line.";
  if (COORDINATES.test(value)) return "Enter a place name for where it was shot, not coordinates.";
  return null;
}

module.exports = { MAX_SHOOT_LOCATION_LENGTH, shootLocationProblem };

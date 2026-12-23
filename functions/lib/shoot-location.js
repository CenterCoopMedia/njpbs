"use strict";

// "Where it was shot" on photos and videos (#832): an optional place name, never a position.
// Boardwalk reads the same rules in admin/src/lib/shoot-location.ts.

const rules = require("./shoot-location-rules.json");

const MAX_SHOOT_LOCATION_LENGTH = rules.maxLength;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
const COORDINATES = rules.coordinates.map(({ pattern }) => new RegExp(pattern, "iu"));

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

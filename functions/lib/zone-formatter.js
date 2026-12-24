"use strict";

// A formatter holds its memory outside the JavaScript heap, where garbage collection does not count it.
// One for each zone, not one for each call, keeps a loop over many records small (#1981, #2220).
const formatters = new Map();

/** Formats the calendar day and the clock of an instant in one zone. */
function zoneFormatter(timeZone) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

module.exports = { zoneFormatter };

"use strict";

// How long the Worker may keep one finished Page after its 60 s lease, if the decision's digest is
// still current (public-content.js, mode public-decision-current-v1). An edit, a withdrawal or a
// release changes that digest. The clock does not, so the origin names the next instant that can
// change this Page: a scheduled record that the read left out, or a start or end time in the reply.
// One read transaction collects these instants. A read that never started a collection ignores them.

/** The limit for a Page with no known clock change. It bounds an input that neither the digest nor
 * the clock names, such as a private CODE reference that moves without a release. */
const MAX_REUSE_MS = 10 * 60_000;
const HOUR_MS = 60 * 60_000;
const STATION_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", dateStyle: "short" });
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

const reads = new WeakMap();
const limits = new WeakMap();

function startPageReuse(transaction, startedAt = Date.now()) {
  reads.set(transaction, { startedAt, until: startedAt + MAX_REUSE_MS });
}

/** Record publication times, before or after the clock check that uses them. */
function noteClockChange(transaction, ...values) {
  const read = reads.get(transaction);
  if (!read) return;
  for (const value of values) {
    if (typeof value !== "string" || !ISO_INSTANT.test(value)) continue;
    const instant = Date.parse(value);
    if (instant > read.startedAt && instant < read.until) read.until = instant;
  }
}

function noteRecordClock(transaction, document) {
  noteClockChange(transaction, document?.publishAt, document?.published?.publishedAt);
}

/** Schedule and Live open on the current station day. Midnight in New York is always a full hour. */
function noteStationMidnight(transaction) {
  const read = reads.get(transaction);
  if (!read) return;
  const nextHour = (Math.floor(read.startedAt / HOUR_MS) + 1) * HOUR_MS;
  if (nextHour < read.until && STATION_DAY.format(nextHour) !== STATION_DAY.format(read.startedAt))
    read.until = nextHour;
}

/** The Page has an input that can fail or age without a new digest. It keeps the 60 s lease only. */
function refusePageReuse(transaction) {
  reads.delete(transaction);
}

/** Adds every time in the reply, except the program times: the browser draws now and next from them. */
function finishPageReuse(transaction, result) {
  if (!reads.has(transaction) || !["page", "context-page"].includes(result?.kind)) return result;
  const { schedule } = result.published ?? result.renderContext ?? {};
  const visit = (value) => {
    if (typeof value === "string") noteClockChange(transaction, value);
    else if (value && typeof value === "object" && value !== schedule) Object.values(value).forEach(visit);
  };
  visit(result);
  limits.set(result, reads.get(transaction).until);
  return result;
}

const pageReuseUntil = (result) => limits.get(result);
function keepPageReuse(result, until) {
  if (until !== undefined) limits.set(result, until);
  return result;
}

module.exports = {
  MAX_REUSE_MS,
  startPageReuse,
  noteClockChange,
  noteRecordClock,
  noteStationMidnight,
  refusePageReuse,
  finishPageReuse,
  pageReuseUntil,
  keepPageReuse,
};

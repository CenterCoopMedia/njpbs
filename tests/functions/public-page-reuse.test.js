import { describe, expect, it } from "vitest";
import reuse from "../../functions/lib/public-page-reuse.js";

const start = Date.parse("2026-12-23T18:00:00.000Z");
const at = (ms) => new Date(start + ms).toISOString();
const minute = 60_000;
function read(startedAt = start) {
  const transaction = {};
  reuse.startPageReuse(transaction, startedAt);
  const finish = (result = { kind: "page" }) => reuse.pageReuseUntil(reuse.finishPageReuse(transaction, result));
  return { transaction, finish };
}

describe("how long a finished Page may be reused", () => {
  it("is ten minutes when no clock change is known", () => {
    const { transaction, finish } = read();
    reuse.noteClockChange(transaction, at(-minute), at(0), at(11 * minute), undefined, "not a time", null);
    expect(finish()).toBe(start + 10 * minute);
  });

  it("names the real next change without the ten minute limit", () => {
    const end = (kind, ...times) => {
      const transaction = {};
      reuse.startPageReuse(transaction, start);
      reuse.noteClockChange(transaction, ...times);
      const result = reuse.finishPageReuse(transaction, { kind });
      return [reuse.pageClockEnd(result), reuse.pageReuseUntil(result)];
    };
    const midnight = Date.parse("2026-12-24T05:00:00.000Z");
    expect(end("page")).toEqual([midnight, start + 10 * minute]);
    expect(end("page", at(90 * minute))).toEqual([start + 90 * minute, start + 10 * minute]);
    expect(end("home-sources", at(90 * minute))).toEqual([start + 90 * minute, undefined]);
    expect(end("gone")).toEqual([undefined, undefined]);
  });

  it("ends at the first scheduled record, even when the reply leaves that record out", () => {
    const { transaction, finish } = read();
    reuse.noteRecordClock(transaction, { publishAt: at(7 * minute), published: { publishedAt: at(4 * minute) } });
    reuse.noteRecordClock(transaction, { publishAt: at(6 * minute) });
    reuse.noteRecordClock(transaction, undefined);
    expect(finish()).toBe(start + 4 * minute);
  });

  it("ends at the first start or end time in the reply", () => {
    const { finish } = read();
    const settings = [{ values: { startsAt: at(-minute), endsAt: at(5 * minute) } }];
    expect(finish({ kind: "context-page", renderContext: { settings, pins: [{ endsAt: at(3 * minute) }] } })).toBe(
      start + 3 * minute,
    );
  });

  it("skips program times, which the browser reads", () => {
    const { finish } = read();
    const schedule = { days: [{ entries: [{ startsAt: at(2 * minute) }] }] };
    expect(finish({ kind: "context-page", renderContext: { schedule } })).toBe(start + 10 * minute);
  });

  it.each([
    ["winter", "2026-12-24T04:55:00.000Z", "2026-12-24T05:00:00.000Z"],
    ["summer", "2026-07-24T03:55:00.000Z", "2026-07-24T04:00:00.000Z"],
    ["another hour", "2026-12-24T03:55:00.000Z", "2026-12-24T04:05:00.000Z"],
    ["the time before midnight comes near", "2026-12-24T04:45:00.000Z", "2026-12-24T04:55:00.000Z"],
  ])("ends every page at midnight in New York: %s", (_name, now, until) => {
    expect(read(Date.parse(now)).finish()).toBe(Date.parse(until));
  });

  it("gives no time to a refused read, another reply kind or a read that collected nothing", () => {
    const refused = read();
    reuse.refusePageReuse(refused.transaction);
    reuse.noteClockChange(refused.transaction, at(minute));
    expect(refused.finish()).toBeUndefined();
    expect(read().finish({ kind: "gone" })).toBeUndefined();
    const other = {};
    reuse.noteClockChange(other, at(minute));
    expect(reuse.pageReuseUntil(reuse.finishPageReuse(other, { kind: "page" }))).toBeUndefined();
  });
});

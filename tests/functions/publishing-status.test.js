import { describe, expect, it } from "vitest";
import publishingStatus from "../../functions/lib/publishing-status.js";

const { nextPublishingStatus } = publishingStatus;
const minute = 60_000;
const time = Date.parse("2026-12-23T18:55:00Z");
const since = time - 15 * minute;
const good = (verifiedAt) => ({ receipt: { verifiedAt } });
const failing = (output, alarm = "recovery_exhausted", extra = {}) => ({
  output, alarm, health: { reason: "rebuild_delayed", current: false, pendingSince: since, good: good(since - minute), ...extra },
});
const working = (output) => ({ output, alarm: null, health: { reason: null, current: true, good: good(time) } });
const entry = { since, failedAt: time, checkedAt: time };
const next = (stored, families, at = time) => nextPublishingStatus({ stored, families, time: at });

describe("the publishing state that staff see", () => {
  it("starts at the first change that did not reach the page", () => {
    expect(next(undefined, [failing("listings")])).toEqual({ failed: { listings: entry } });
  });

  it.each([
    ["nothing failed", [working("home"), working("listings")]],
    ["a change is only late", [failing("listings", null)]],
    ["one render was slow", [failing("listings", "render_timeout")]],
    ["the state cannot be read", [failing("listings", "state_unreadable")]],
    ["the site waits for another release", [failing("home", "release_mismatch")]],
    ["only the sitemap and search failed", [failing("sitemap"), failing("search")]],
    ["there is no output yet", []],
  ])("stores nothing when %s", (_name, families) => {
    expect(next(undefined, families)).toBeNull();
    expect(next({ failed: {} }, families)).toBeNull();
  });

  it("stays failed while a new attempt runs, and says every five minutes that the check still runs", () => {
    const stored = { failed: { listings: entry } };
    const families = [failing("listings", null)];
    expect(next(stored, families, time + 4 * minute)).toBeNull();
    expect(next(stored, families, time + 5 * minute))
      .toEqual({ failed: { listings: { ...entry, checkedAt: time + 5 * minute } } });
  });

  it("counts blocked output of an earlier release only when its replacement gave up", () => {
    const blocked = failing("listings", "release_mismatch", { terminalFailure: true });
    expect(next(undefined, [blocked])).toEqual({ failed: { listings: entry } });
  });

  it("never starts before the last good output, which holds every earlier change", () => {
    const verifiedAt = since + 5 * minute;
    const released = failing("listings", undefined, { good: good(verifiedAt) });
    expect(next(undefined, [released]).failed.listings.since).toBe(verifiedAt);
  });

  it("ends for each page once its output verified after the failure, and keeps the other page's own start", () => {
    const later = time + minute;
    const both = next({ failed: { home: entry } }, [failing("home"), failing("listings", undefined, { pendingSince: later })], later);
    expect(both.failed).toEqual({ home: entry, listings: { since: later, failedAt: later, checkedAt: later } });
    // Newer changes can already wait, so "verified after the failure" counts and not only "current".
    const home = failing("home", null, { good: good(time + 2 * minute) });
    const half = next(both, [home, failing("listings", null)], time + 3 * minute);
    expect(half).toEqual({ failed: { listings: both.failed.listings } });
    expect(next(half, [home, working("listings")], time + 4 * minute)).toEqual({ failed: {} });
  });

  it("starts again when a page fails after it recovered", () => {
    const later = time + 10 * minute;
    const again = failing("home", undefined, { good: good(time + minute), pendingSince: later - minute });
    expect(next({ failed: { home: entry } }, [again], later))
      .toEqual({ failed: { home: { since: later - minute, failedAt: later, checkedAt: later } } });
  });

  it("neither ends nor refreshes a page that cannot be read, and still reports the other page", () => {
    const later = time + 6 * minute;
    const unread = { output: "home", alarm: null, health: { reason: "state_unreadable", good: null } };
    const stored = { failed: { home: entry } };
    expect(next(stored, [], later)).toBeNull();
    expect(next(stored, [unread], later)).toBeNull();
    expect(next(stored, [unread, failing("listings")], later).failed)
      .toEqual({ home: entry, listings: { since, failedAt: later, checkedAt: later } });
  });
});

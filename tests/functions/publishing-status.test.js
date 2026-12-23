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
const down = nextPublishingStatus({ stored: undefined, families: [failing("listings")], time });

describe("the publishing state that staff see", () => {
  it("is down from the first change that did not reach the site", () => {
    expect(down).toEqual({ down: true, since, checkedAt: time, failedAt: { listings: time } });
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
    expect(nextPublishingStatus({ stored: undefined, families, time })).toBeNull();
    expect(nextPublishingStatus({ stored: { down: false, checkedAt: 1 }, families, time })).toBeNull();
  });

  it("stays down while a new attempt runs, and says every five minutes that the check still runs", () => {
    const families = [failing("listings", null)];
    expect(nextPublishingStatus({ stored: down, families, time: time + 4 * minute })).toBeNull();
    expect(nextPublishingStatus({ stored: down, families, time: time + 5 * minute }))
      .toEqual({ ...down, checkedAt: time + 5 * minute });
  });

  it("ends once each failed page has output verified after the failure", () => {
    const both = nextPublishingStatus({ stored: down, families: [failing("listings"), failing("home")], time: time + minute });
    expect(both).toMatchObject({ since, failedAt: { listings: time, home: time + minute } });
    // Newer changes can already wait, so "verified after the failure" counts and not only "current".
    const listings = failing("listings", null, { good: good(time + 2 * minute) });
    const half = nextPublishingStatus({ stored: both, families: [listings, failing("home", null)], time: time + 3 * minute });
    expect(half).toMatchObject({ down: true, since, failedAt: { home: time + minute } });
    expect(nextPublishingStatus({ stored: half, families: [listings, working("home")], time: time + 4 * minute }))
      .toEqual({ down: false, checkedAt: time + 4 * minute });
  });

  it("neither ends nor refreshes the state when a failed page cannot be read", () => {
    const later = time + 6 * minute;
    expect(nextPublishingStatus({ stored: down, families: [], time: later })).toBeNull();
    const unread = { output: "listings", alarm: null, health: { reason: "state_unreadable", good: null } };
    expect(nextPublishingStatus({ stored: down, families: [unread], time: later })).toBeNull();
  });
});

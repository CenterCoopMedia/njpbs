import { describe, expect, it } from "vitest";
import { itemRange } from "../src/lib/media-filters";
import { cursorPagingRules, loadMorePagingRules, numberedPagingRules } from "../src/lib/media-paging";

describe("media paging rules", () => {
  it("keeps unknown totals honest and bounds malformed page counters", () => {
    expect(loadMorePagingRules({ loaded: 12, total: null, hasMore: false }).announcement).toBe("12 items loaded");
    expect(numberedPagingRules(0, 0)).toMatchObject({
      page: 1, announcement: "Page 1 of 1", previous: { disabled: true }, next: { disabled: true },
    });
    expect(cursorPagingRules(-2, true)).toMatchObject({
      announcement: "Page 1", previous: { disabled: true }, next: { disabled: true },
    });
  });

  it("names the page count and the total only when they agree with the page on screen", () => {
    const items = { start: 31, shown: 30, pageSize: 30 };
    expect(itemRange({ ...items, total: 1744 })).toBe("31–60 of 1,744");
    expect(itemRange({ ...items, total: 59 })).toBe("31–60");
    expect(itemRange(items)).toBe("31–60");
    expect(itemRange({ start: 61, shown: 1, total: 61 })).toBe("61 of 61");
    expect(cursorPagingRules(2, false, { ...items, total: 744 }).announcement).toBe("Page 2 of 25");
    expect(cursorPagingRules(2, true, { ...items, total: 744 }).announcement).toBe("Page 2");
    expect(cursorPagingRules(2, false, { ...items, total: 59 }).announcement).toBe("Page 2");
    expect(cursorPagingRules(2, false, items).announcement).toBe("Page 2");
  });

  it("names no page count after a page lost items, on that page and on the pages after it", () => {
    const favorites = { pageSize: 24, total: 80 };
    expect(cursorPagingRules(1, false, { ...favorites, start: 1, shown: 4 }).announcement).toBe("Page 1");
    expect(cursorPagingRules(2, false, { ...favorites, start: 5, shown: 24 }).announcement).toBe("Page 2");
    expect(cursorPagingRules(4, true, { ...favorites, start: 73, shown: 8 }).announcement).toBe("Page 4 of 4");
  });
});

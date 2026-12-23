import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishingDownSince, readPublishingDown, STATUS_MAX_AGE_MS } from "../src/lib/publishing-status";

const listener = vi.hoisted(() => ({
  next: null as ((snapshot: { exists: () => boolean; data: () => unknown }) => void) | null,
  fail: null as (() => void) | null,
  stop: vi.fn(),
  started: 0,
  throws: false,
}));
vi.mock("../src/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  doc: (_db: unknown, path: string) => path,
  onSnapshot: (path: string, next: never, fail: never) => {
    expect(path).toBe("system/publishingStatus");
    listener.next = next;
    listener.fail = fail;
    listener.started += 1;
    if (listener.throws) throw new Error("The listener cannot start");
    return listener.stop;
  },
}));
import { PublishingDownLine } from "../src/components/PublishingDownLine";

const now = Date.parse("2026-12-23T19:05:00Z");
const since = Date.parse("2026-12-23T18:40:00Z");
const failed = (extra = {}) => ({ failed: { home: { since, failedAt: now, checkedAt: now, ...extra } } });
const send = (value: unknown) =>
  act(() => listener.next!({ exists: () => value !== null, data: () => value }));
const line = () => screen.queryByText(/New stories have not reached/);

beforeEach(() => {
  vi.useFakeTimers({ now });
  listener.started = 0;
  listener.stop.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("the line that new stories do not arrive", () => {
  it("shows for a proven failure and goes away by itself, with no control and no focus", () => {
    render(<PublishingDownLine live />);
    expect(line()).toBeNull();
    send(failed());
    expect(line()).toHaveTextContent("New stories have not reached the homepage since 1:40 PM.");
    expect(screen.getByText(/You can write and save as usual/)).toBeVisible();
    expect(document.body).toHaveFocus();
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--publishing-line-height")).not.toBe("");
    send({ failed: {} });
    expect(line()).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--publishing-line-height")).toBe("");
  });

  it("goes away when the alarm stops refreshing the record", () => {
    render(<PublishingDownLine live />);
    send(failed());
    act(() => vi.advanceTimersByTime(STATUS_MAX_AGE_MS));
    expect(line()).not.toBeNull();
    act(() => vi.advanceTimersByTime(60_000));
    expect(line()).toBeNull();
  });

  it("hides after a failed read, then tries again", () => {
    render(<PublishingDownLine live />);
    send(failed());
    act(() => listener.fail!());
    expect(line()).toBeNull();
    act(() => vi.advanceTimersByTime(5 * 60_000));
    expect(listener.started).toBe(2);
  });

  it("leaves the shell alone when the listener cannot start, then tries again", () => {
    listener.throws = true;
    expect(() => render(<PublishingDownLine live />)).not.toThrow();
    expect(line()).toBeNull();
    listener.throws = false;
    act(() => vi.advanceTimersByTime(5 * 60_000));
    send(failed({ checkedAt: Date.now() }));
    expect(line()).not.toBeNull();
  });

  it("reads nothing without a session and stops with the screen", () => {
    const view = render(<PublishingDownLine live={false} />);
    expect(listener.started).toBe(0);
    view.rerender(<PublishingDownLine live />);
    expect(listener.started).toBe(1);
    view.unmount();
    expect(listener.stop).toHaveBeenCalledTimes(1);
  });

  it.each([
    null,
    "down",
    {},
    { failed: null },
    { failed: {} },
    { failed: { home: null } },
    { failed: { sitemap: { since, checkedAt: now } } },
    failed({ since: undefined }),
    failed({ since: Number.NaN }),
    failed({ checkedAt: undefined }),
    failed({ checkedAt: now - STATUS_MAX_AGE_MS - 1 }),
    failed({ checkedAt: now + STATUS_MAX_AGE_MS + 1 }),
  ])("does not guess from %j", (value) => {
    expect(readPublishingDown(value, now)).toBeNull();
  });

  it("names what is behind, each page on its own fresh check, from the first start", () => {
    const { home } = failed().failed;
    const listings = { ...home, since: since + 60_000 };
    expect(readPublishingDown({ failed: { listings } }, now)).toEqual({ since: since + 60_000, behind: "the story lists" });
    expect(readPublishingDown({ failed: { listings, home } }, now))
      .toEqual({ since, behind: "the homepage and the story lists" });
    const stale = { ...home, checkedAt: now - STATUS_MAX_AGE_MS - 1 };
    expect(readPublishingDown({ failed: { listings, home: stale } }, now))
      .toEqual({ since: since + 60_000, behind: "the story lists" });
  });

  it("adds the date to a time from another day", () => {
    expect(publishingDownSince(since, now)).toBe("1:40 PM");
    expect(publishingDownSince(since - 24 * 3_600_000, now)).toBe("Dec 22, 1:40 PM");
  });
});

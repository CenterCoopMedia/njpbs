import { afterEach, expect, it, vi } from "vitest";
import { eventEndInstant } from "../../packages/content-core/src/editorial-dates";
import { sortEventsByNow } from "../src/lib/events-list-client";

afterEach(() => vi.useRealTimers());

it("keeps an event without an end time under Upcoming events until its day ends", () => {
  const startsAt = "2026-07-04T14:00:00.000Z";
  const end = new Date(eventEndInstant(startsAt)!).toISOString();
  document.body.innerHTML = `<ul id="upcoming-events"><li data-start="${startsAt}" data-end="${end}">Fair</li></ul>
    <p id="no-upcoming" hidden></p><p id="past-events-link" hidden></p>
    <section id="past-events" hidden><ul id="past-event-list"></ul><p id="no-past"></p></section>`;
  const at = (time: string) => {
    vi.useFakeTimers({ now: Date.parse(time) });
    sortEventsByNow();
    return document.querySelector("li")!.parentElement!.id;
  };
  expect(at("2026-07-04T14:01:00.000Z")).toBe("upcoming-events");
  expect(at("2026-07-05T03:59:00.000Z")).toBe("upcoming-events");
  expect(at("2026-07-05T04:01:00.000Z")).toBe("past-event-list");
});

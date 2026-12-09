import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { parseHomeHero } from "../../packages/content-core/src/home-hero";
import {
  HOME_LIVE_IDLE_DETAIL,
  HOME_LIVE_IDLE_TITLE,
  HOME_LIVE_SCHEDULE_PATH,
  homeLiveListings,
  parseHomeLiveSchedule,
} from "../../packages/content-core/src/home-live-band";
import { renderHomeLiveBand } from "../src/lib/home-live-band-render";
import { installHomeLiveBand, renderHomeLiveBandListings } from "../../packages/content-core/src/home-live-band-dom";
import type { ScheduleDay } from "../../packages/content-core/src/schedule-now-next";

const require = createRequire(import.meta.url);
const serverHero = require("../../functions/lib/home-hero.js");
const { validateKnownMetadata } = require("../../functions/lib/content-metadata.js");

const entry = (title: string, startsAt: string, endsAt: string, episodeTitle?: string) => ({
  title,
  startsAt,
  endsAt,
  ...(episodeTitle ? { episodeTitle } : {}),
});
const days: ScheduleDay[] = [
  {
    date: "2026-12-09",
    callsign: "wnjt",
    entries: [
      entry("Arthur", "2026-12-09T11:30:00-05:00", "2026-12-09T12:00:00-05:00", "To Tibble the Truth"),
      entry("The American Revolution", "2026-12-09T12:00:00-05:00", "2026-12-09T23:30:00-05:00"),
      entry("Late show", "2026-12-09T23:30:00-05:00", "2026-12-10T00:00:00-05:00"),
    ],
  },
  {
    date: "2026-12-10",
    callsign: "wnjt",
    entries: [
      entry("Late show", "2026-12-09T23:30:00-05:00", "2026-12-10T00:00:00-05:00"),
      entry("Overnight", "2026-12-10T00:00:00-05:00", "2026-12-10T01:00:00-05:00", "Part one"),
      entry("Bad listing", "not a time", "2026-12-10T02:00:00-05:00"),
    ],
  },
];
const at = (iso: string) => new Date(iso);

describe("Home live band", () => {
  it("is a Home hero layout that browser and server contracts both accept", () => {
    const config = { mode: "manual", presentation: "live", items: [] };
    expect(parseHomeHero(config)).toEqual(config);
    expect(serverHero.parseHomeHero(config)).toEqual(config);
    expect(validateKnownMetadata({ homeHero: config })).toBeNull();
  });

  it("lists the program on now and the next two across the day boundary, once each", () => {
    const late = homeLiveListings(days, at("2026-12-09T23:40:00-05:00"));
    expect(late.onNow?.title).toBe("Late show");
    expect(late.next.map((item) => item.title)).toEqual(["Overnight"]);
    const midday = homeLiveListings(days, at("2026-12-09T11:45:00-05:00"));
    expect(midday.onNow?.title).toBe("Arthur");
    expect(midday.next.map((item) => item.title)).toEqual(["The American Revolution", "Late show"]);
    const gap = homeLiveListings(days, at("2026-12-10T05:00:00-05:00"));
    expect(gap).toEqual({ onNow: null, next: [] });
  });

  it("admits only display fields from the public schedule export", () => {
    expect(parseHomeLiveSchedule({ days: "x" })).toBeNull();
    expect(
      parseHomeLiveSchedule({
        days: [
          {
            date: "2026-12-09",
            callsign: "wnjt",
            entries: [{ title: "A", startsAt: "s", endsAt: "e", nola: "x" }, { title: 3 }],
          },
          null,
        ],
      }),
    ).toEqual([{ date: "2026-12-09", callsign: "wnjt", entries: [{ title: "A", startsAt: "s", endsAt: "e" }] }]);
  });

  it("renders a complete static band whose rows keep their space before data arrives", () => {
    const html = renderHomeLiveBand("NJ <PBS>", { url: '/a".webp', width: 16, height: 9 });
    document.body.innerHTML = html;
    const root = document.querySelector<HTMLElement>("[data-home-live]")!;
    expect(root.querySelector("img")?.getAttribute("src")).toBe('/a".webp');
    expect(root.querySelector("h1")?.textContent).toBe("NJ <PBS>");
    expect([...root.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([
      "/live/",
      "/live/",
      "/schedule/",
    ]);
    const rows = root.querySelectorAll("[data-home-live-next]");
    expect(rows).toHaveLength(2);
    rows.forEach((row) => {
      expect(row.hasAttribute("hidden")).toBe(false);
      expect(row.hasAttribute("data-empty")).toBe(true);
    });
    expect(html).not.toContain("<iframe");
  });

  it("fills the band from the schedule and leaves missing rows reserved", () => {
    document.body.innerHTML = renderHomeLiveBand("NJ PBS");
    const root = document.querySelector<HTMLElement>("[data-home-live]")!;
    renderHomeLiveBandListings(root, days, at("2026-12-09T23:40:00-05:00"));
    expect(root.querySelector("[data-home-live-title]")?.textContent).toBe("Late show");
    expect(root.querySelector("[data-home-live-detail]")?.textContent).toBe("11:30 p.m.–12:00 a.m. ET");
    const rows = [...root.querySelectorAll<HTMLElement>("[data-home-live-next]")];
    expect(rows.map((row) => row.textContent)).toEqual(["12:00 a.m. ETOvernight — Part one", ""]);
    expect(rows.map((row) => row.hasAttribute("data-empty"))).toEqual([false, true]);
    renderHomeLiveBandListings(root, days, at("2026-12-10T05:00:00-05:00"));
    expect(root.querySelector("[data-home-live-title]")?.textContent).toBe(HOME_LIVE_IDLE_TITLE);
    expect(root.querySelector("[data-home-live-detail]")?.textContent).toBe(HOME_LIVE_IDLE_DETAIL);
  });

  it("reads the public export once and keeps the static band when the read fails", async () => {
    document.body.innerHTML = renderHomeLiveBand("NJ PBS");
    const root = document.querySelector<HTMLElement>("[data-home-live]")!;
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ days }), { status: 200 }));
    const search = "?mock-time=2026-12-09T11%3A45%3A00-05%3A00";
    await installHomeLiveBand(root, { fetcher: fetcher as typeof fetch, search });
    await installHomeLiveBand(root, { fetcher: fetcher as typeof fetch, search });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe(HOME_LIVE_SCHEDULE_PATH);
    expect(root.querySelector("[data-home-live-detail]")?.textContent).toBe(
      "11:30 a.m.–12:00 p.m. ET · To Tibble the Truth",
    );

    document.body.innerHTML = renderHomeLiveBand("NJ PBS");
    const failed = document.querySelector<HTMLElement>("[data-home-live]")!;
    await installHomeLiveBand(failed, {
      fetcher: (async () => new Response("", { status: 503 })) as typeof fetch,
      search,
    });
    expect(failed.querySelector("[data-home-live-title]")?.textContent).toBe(HOME_LIVE_IDLE_TITLE);
  });

  it("reads the export again each hour and keeps the last good schedule when a read fails", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(at("2026-12-09T11:45:30-05:00"));
      document.body.innerHTML = renderHomeLiveBand("NJ PBS");
      const root = document.querySelector<HTMLElement>("[data-home-live]")!;
      const corrected: ScheduleDay[] = [
        {
          ...days[0],
          entries: days[0].entries.map((item, index) =>
            index === 1 ? entry("Corrected program", item.startsAt, item.endsAt) : item,
          ),
        },
        days[1],
      ];
      const responses = [{ days }, null, { days: corrected }];
      const fetcher = vi.fn(async () => {
        const body = responses.shift();
        return body ? new Response(JSON.stringify(body)) : new Response("", { status: 503 });
      });
      await installHomeLiveBand(root, { fetcher: fetcher as typeof fetch, search: "" });
      const title = () => root.querySelector("[data-home-live-title]")?.textContent;
      expect(title()).toBe("Arthur");
      await vi.advanceTimersByTimeAsync(30_000 + 59 * 60_000);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(title()).toBe("The American Revolution");
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(title()).toBe("Corrected program");
    } finally {
      vi.useRealTimers();
    }
  });
});

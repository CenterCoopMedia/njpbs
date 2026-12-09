// The Home live band leads the "Watch first" homepage (#1411) when staff choose
// the Live hero layout. It shows the station art, the program on now and the
// next two programs, and links to /live/ and /schedule/.
//
// Home publishes without a build, and the no-build publisher seals schedule
// data only for the Schedule and Live pages. The band therefore ships a frame
// whose text rows have fixed heights, and the page script fills them from the
// public /_schedule-sources.json that the Live page already publishes. The
// PBS player itself stays on /live/ (see live-player-render.ts).
import { escapeHtml } from "./content-model.ts";
import type { ScheduleDay, ScheduleEntry } from "./schedule-now-next.ts";

export const HOME_LIVE_SCHEDULE_PATH = "/_schedule-sources.json";
export const HOME_LIVE_NEXT_COUNT = 2;
export const HOME_LIVE_DEFAULT_IMAGE = { url: "/brand/home/new-jersey-blue.webp", width: 1774, height: 887 } as const;

export interface HomeLiveListings {
  readonly onNow: ScheduleEntry | null;
  readonly next: readonly ScheduleEntry[];
}

/** The program airing at `at` and the next programs, across day boundaries. */
export function homeLiveListings(
  days: readonly ScheduleDay[],
  at: Date,
  count = HOME_LIVE_NEXT_COUNT,
): HomeLiveListings {
  const t = at.getTime();
  const timed = days
    .flatMap((day) => day.entries)
    .map((entry) => ({ entry, start: Date.parse(entry.startsAt), end: Date.parse(entry.endsAt) }))
    .filter(({ start, end }) => !Number.isNaN(start) && !Number.isNaN(end) && end > start)
    .sort((a, b) => a.start - b.start);
  const current = timed.find(({ start, end }) => t >= start && t < end) ?? null;
  const threshold = current ? current.end : t;
  const next: ScheduleEntry[] = [];
  let last = -Infinity;
  for (const item of timed) {
    if (next.length >= count) break;
    // Adjacent days can repeat a listing at the boundary; keep one per start.
    if (item.start < threshold || item.start === last) continue;
    next.push(item.entry);
    last = item.start;
  }
  return { onNow: current?.entry ?? null, next };
}

/** Admits only the display fields of the public schedule export. */
export function parseHomeLiveSchedule(value: unknown): ScheduleDay[] | null {
  const days = (value as { days?: unknown } | null)?.days;
  if (!Array.isArray(days)) return null;
  const text = (field: unknown) => typeof field === "string" && field.length > 0 && field.length <= 300;
  return days.flatMap((day) => {
    if (!day || typeof day !== "object" || !Array.isArray(day.entries) || typeof day.date !== "string") return [];
    const entries = (day.entries as unknown[]).flatMap((entry) => {
      const e = entry as Record<string, unknown> | null;
      if (!e || !text(e.title) || !text(e.startsAt) || !text(e.endsAt)) return [];
      return [
        {
          title: e.title as string,
          startsAt: e.startsAt as string,
          endsAt: e.endsAt as string,
          ...(text(e.episodeTitle) ? { episodeTitle: e.episodeTitle as string } : {}),
        },
      ];
    });
    return [{ date: day.date, callsign: typeof day.callsign === "string" ? day.callsign : "", entries }];
  });
}

const PLAY_ICON =
  '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" focusable="false" aria-hidden="true"><path d="m8 5 11 7-11 7Z" /></svg>';

export const HOME_LIVE_IDLE_TITLE = "NJ PBS live broadcast";
export const HOME_LIVE_IDLE_DETAIL = "See the full schedule for what is airing.";

/** Public and editor markup. Text rows hold their space before the schedule arrives.
 * The band replaces HomeHero, so it carries the page's h1 for the heading outline. */
export function renderHomeLiveBand(
  title: string,
  image: { url: string; width: number; height: number } = HOME_LIVE_DEFAULT_IMAGE,
): string {
  const row = `<li class="home-live__row" data-home-live-next data-empty><span class="home-live__time" data-home-live-next-time></span><span class="home-live__row-title" data-home-live-next-title></span></li>`;
  return `<section class="home-live" data-home-live data-home-hero-presentation="live" aria-labelledby="home-live-heading">
  <h1 class="sr-only">${escapeHtml(title)}</h1>
  <div class="home-live__inner wrap">
    <a class="home-live__poster" href="/live/" aria-label="Watch NJ PBS live">
      <img src="${escapeHtml(image.url)}" width="${image.width}" height="${image.height}" alt="" fetchpriority="high" decoding="async" />
      <span class="home-live__badge"><span aria-hidden="true"></span>Live</span>
      <span class="home-live__play">${PLAY_ICON}</span>
    </a>
    <div class="home-live__copy">
      <h2 class="home-live__eyebrow" id="home-live-heading">On now on NJ PBS</h2>
      <p class="home-live__title" data-home-live-title>${HOME_LIVE_IDLE_TITLE}</p>
      <p class="home-live__detail" data-home-live-detail>${HOME_LIVE_IDLE_DETAIL}</p>
      <ul class="home-live__next" aria-label="Coming up">${row.repeat(HOME_LIVE_NEXT_COUNT)}</ul>
      <div class="home-live__actions">
        <a class="btn btn--primary" href="/live/">Watch live</a>
        <a class="btn btn--ghost" href="/schedule/">Full schedule</a>
      </div>
    </div>
  </div>
</section>`;
}

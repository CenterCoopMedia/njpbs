// Fills the Home live band (home-live-band.ts) from the public schedule export
// and redraws it each minute. The publisher replaces the export twice a day, so
// the band reads it again each hour while the page stays open. A failed read
// keeps the last good schedule, or the static band when there is none.
import {
  HOME_LIVE_IDLE_DETAIL,
  HOME_LIVE_IDLE_TITLE,
  HOME_LIVE_SCHEDULE_PATH,
  homeLiveListings,
  parseHomeLiveSchedule,
} from "./home-live-band.ts";
import { formatClock as time, millisecondsToNextMinute, resolveNowNextClock } from "./schedule-now-next-dom.ts";
import type { ScheduleDay, ScheduleEntry } from "./schedule-now-next.ts";

export function renderHomeLiveBandListings(root: HTMLElement, days: readonly ScheduleDay[], at: Date): void {
  const { onNow, next } = homeLiveListings(days, at);
  const title = root.querySelector<HTMLElement>("[data-home-live-title]");
  const detail = root.querySelector<HTMLElement>("[data-home-live-detail]");
  if (title && detail) {
    // A gap between listings must not leave an ended program under "On now".
    title.textContent = onNow ? onNow.title : HOME_LIVE_IDLE_TITLE;
    detail.textContent = onNow
      ? [`${time(onNow.startsAt)}–${time(onNow.endsAt)} ET`, onNow.episodeTitle].filter(Boolean).join(" · ")
      : HOME_LIVE_IDLE_DETAIL;
  }
  root.querySelectorAll<HTMLElement>("[data-home-live-next]").forEach((row, index) => {
    const entry: ScheduleEntry | undefined = next[index];
    const rowTime = row.querySelector<HTMLElement>("[data-home-live-next-time]");
    const rowTitle = row.querySelector<HTMLElement>("[data-home-live-next-title]");
    if (!rowTime || !rowTitle) return;
    rowTime.textContent = entry ? `${time(entry.startsAt)} ET` : "";
    rowTitle.textContent = entry ? (entry.episodeTitle ? `${entry.title} — ${entry.episodeTitle}` : entry.title) : "";
    row.toggleAttribute("data-empty", !entry);
  });
}

async function readSchedule(fetcher: typeof fetch): Promise<ScheduleDay[] | null> {
  try {
    const response = await fetcher(HOME_LIVE_SCHEDULE_PATH, { headers: { accept: "application/json" } });
    const days = response.ok ? parseHomeLiveSchedule(await response.json()) : null;
    return days?.length ? days : null;
  } catch {
    return null;
  }
}

export async function installHomeLiveBand(
  root: HTMLElement,
  { fetcher = fetch, search = window.location.search }: { fetcher?: typeof fetch; search?: string } = {},
): Promise<void> {
  if (root.dataset.homeLiveMounted === "true") return;
  root.dataset.homeLiveMounted = "true";
  let days = await readSchedule(fetcher);
  if (!days) return;
  const mock = resolveNowNextClock(search, new Date());
  const update = () => renderHomeLiveBandListings(root, days!, mock.fixed ? mock.at : new Date());
  update();
  if (mock.fixed) return;
  let minutes = 0;
  const tick = async () => {
    minutes += 1;
    if (minutes % 60 === 0) days = (await readSchedule(fetcher)) ?? days;
    update();
  };
  window.setTimeout(() => {
    void tick();
    window.setInterval(() => void tick(), 60_000);
  }, millisecondsToNextMinute(Date.now()));
}

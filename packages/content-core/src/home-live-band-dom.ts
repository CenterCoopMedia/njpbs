// Fills the Home live band (home-live-band.ts) from the public schedule export
// and refreshes it each minute. A failed read leaves the static band in place.
import { HOME_LIVE_SCHEDULE_PATH, homeLiveListings, parseHomeLiveSchedule } from "./home-live-band.ts";
import { formatClock as time, millisecondsToNextMinute, resolveNowNextClock } from "./schedule-now-next-dom.ts";
import type { ScheduleDay, ScheduleEntry } from "./schedule-now-next.ts";

export function renderHomeLiveBandListings(root: HTMLElement, days: readonly ScheduleDay[], at: Date): void {
  const { onNow, next } = homeLiveListings(days, at);
  const title = root.querySelector<HTMLElement>("[data-home-live-title]");
  const detail = root.querySelector<HTMLElement>("[data-home-live-detail]");
  if (onNow && title && detail) {
    title.textContent = onNow.title;
    detail.textContent = [onNow.episodeTitle, `${time(onNow.startsAt)}–${time(onNow.endsAt)}`]
      .filter(Boolean)
      .join(" · ");
  }
  root.querySelectorAll<HTMLElement>("[data-home-live-next]").forEach((row, index) => {
    const entry: ScheduleEntry | undefined = next[index];
    const rowTime = row.querySelector<HTMLElement>("[data-home-live-next-time]");
    const rowTitle = row.querySelector<HTMLElement>("[data-home-live-next-title]");
    if (!rowTime || !rowTitle) return;
    rowTime.textContent = entry ? time(entry.startsAt) : "";
    rowTitle.textContent = entry ? (entry.episodeTitle ? `${entry.title} — ${entry.episodeTitle}` : entry.title) : "";
    row.toggleAttribute("data-empty", !entry);
  });
}

export async function installHomeLiveBand(
  root: HTMLElement,
  { fetcher = fetch, search = window.location.search }: { fetcher?: typeof fetch; search?: string } = {},
): Promise<void> {
  if (root.dataset.homeLiveMounted === "true") return;
  root.dataset.homeLiveMounted = "true";
  let days: ScheduleDay[] | null = null;
  try {
    const response = await fetcher(HOME_LIVE_SCHEDULE_PATH, { headers: { accept: "application/json" } });
    if (response.ok) days = parseHomeLiveSchedule(await response.json());
  } catch {
    // The static band already links to /live/ and /schedule/.
  }
  if (!days?.length) return;
  const loaded = days;
  const mock = resolveNowNextClock(search, new Date());
  const update = () => renderHomeLiveBandListings(root, loaded, mock.fixed ? mock.at : new Date());
  update();
  if (mock.fixed) return;
  window.setTimeout(() => {
    update();
    window.setInterval(update, 60_000);
  }, millisecondsToNextMinute(Date.now()));
}

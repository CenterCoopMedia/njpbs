// Markup for the Home live band. Its links are fixed site routes, not CMS
// destinations, so it lives with the Site rather than in content-core.
import { escapeHtml } from "../../../packages/content-core/src/content-model";
import {
  HOME_LIVE_DEFAULT_IMAGE,
  HOME_LIVE_IDLE_DETAIL,
  HOME_LIVE_IDLE_TITLE,
  HOME_LIVE_NEXT_COUNT,
} from "../../../packages/content-core/src/home-live-band";

const PLAY_ICON =
  '<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" focusable="false" aria-hidden="true"><path d="m8 5 11 7-11 7Z" /></svg>';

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

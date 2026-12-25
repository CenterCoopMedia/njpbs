import type { PodcastFeedEpisode, PodcastPage } from "../../cms-api/src/spotlight-stories";
import { formatEditorialDate } from "../../packages/content-core/src/editorial-date-format";
import { pageLinksHtml } from "../../packages/content-core/src/page-links";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { rssXmlText } from "../../packages/content-core/src/rss-feed-packet";
import { RSS_CONTENT_TYPE } from "../../packages/content-core/src/rss-feed-paths";
import {
  PODCAST_SHOWS,
  PODCASTS_PATH,
  podcastShow,
  type PodcastShow,
} from "../../packages/content-core/src/spotlight-podcasts";
import { escapeHtml } from "./public-archive-author";
import { TOPICS_PATH } from "./public-archive-topic";
import { renderInShell, siteShell, type ShellPage } from "./public-shell";

type Answer<T> = Promise<T | { retryAfterSeconds: number } | null>;

export interface ArchivePodcastReaders {
  totals(address: string): Answer<{ show: string; total: number }[]>;
  show(slug: string, page: number, address: string): Answer<PodcastPage>;
  feed(slug: string, address: string): Answer<PodcastFeedEpisode[]>;
}

const PODCAST_PATH = /^\/njspotlight\/podcasts\/(?:([a-z0-9-]+)\/(?:(feed)\/|([1-9]\d{0,3})\/)?)?$/;

const POLICY = "content-security-policy-report-only";
/** Only these pages play audio of the podcast hosts, so the policy of the whole site does not name the hosts. */
const PAGE_HEADERS = {
  ...SECURITY_HEADER_BASELINE,
  [POLICY]: SECURITY_HEADER_BASELINE[POLICY].replace(
    "media-src 'self'",
    "$& *.podbean.com s3.amazonaws.com/a1.podbean.com/ feeds.soundcloud.com *.sndcdn.com",
  ),
};

const episodeCount = (total: number) => `${total.toLocaleString("en-US")} ${total === 1 ? "episode" : "episodes"}`;

const picture = (show: PodcastShow) => `<img src="/brand/podcasts/${show.slug}.webp" alt="" width="480" height="480">`;

const ended = ({ lastEpisode }: PodcastShow) =>
  `This podcast has ended. The last episode is from <time datetime="${lastEpisode}">${formatEditorialDate(lastEpisode)}</time>.`;

/** One word on the button. A screen reader gets the full name. */
function appLink({ name, url }: PodcastShow["apps"][number]): string {
  const [first, ...rest] = name.split(" ");
  const more = rest.length ? `<span class="sr-only"> ${escapeHtml(rest.join(" "))}</span>` : "";
  return `<li><a href="${escapeHtml(url)}">${escapeHtml(first)}${more}</a></li>`;
}

function duration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} hr ${minutes % 60} min` : `${minutes} min`;
}

function episodeItem(show: PodcastShow, episode: PodcastPage["episodes"][number]): string {
  const { title, date, seconds, audio, notes, story } = episode;
  // The page names the show already.
  const end = title.lastIndexOf("|");
  const name = escapeHtml(end > 0 && title.slice(end + 1).trim() === show.title ? title.slice(0, end).trim() : title);
  const paragraphs = notes
    .split(/\n+/)
    .filter((line) => line.trim())
    .map((line) => `<p>${escapeHtml(line.trim())}</p>`)
    .join("");
  return `<li><h2>${story ? `<a href="/njspotlight/${escapeHtml(story)}/">${name}</a>` : name}</h2><p class="podcast-episode__facts"><time datetime="${escapeHtml(date)}">${escapeHtml(formatEditorialDate(date) ?? "")}</time> · ${duration(seconds)}</p><audio controls preload="none" src="${escapeHtml(audio)}" aria-label="${name}"></audio>${paragraphs ? `<details><summary>About this episode</summary>${paragraphs}</details>` : ""}</li>`;
}

function showPage(show: PodcastShow, { total, page, pages, episodes }: PodcastPage): Omit<ShellPage, "address"> {
  const path = `${PODCASTS_PATH}${show.slug}/`;
  const apps = [...show.apps, { name: "RSS", url: `${path}feed/` }].map(appLink);
  const numbers = pageLinksHtml({
    page,
    pages,
    href: (to) => `${path}${to > 1 ? `${to}/` : ""}`,
    previous: "Newer episodes",
    next: "Older episodes",
  });
  return {
    title: page > 1 ? `${show.title}, page ${page}` : show.title,
    description: show.summary,
    body: `<section class="page-hero news-section__head"><div class="wrap page-hero__inner podcast-hero">${picture(show)}<div><p class="page-hero__kicker"><a href="${PODCASTS_PATH}">NJ Spotlight News podcasts</a></p><h1>${escapeHtml(show.title)}</h1></div><div class="podcast-hero__about"><p class="page-hero__lead">${escapeHtml(show.summary)}</p><p>${ended(show)}</p><ul class="podcast-apps" aria-label="Listen in an app">${apps.join("")}</ul></div></div></section><div class="wrap archive-author"><p class="archive-author__line">${episodeCount(total)}</p><ul class="podcast-episodes">${episodes.map((episode) => episodeItem(show, episode)).join("")}</ul>${numbers}</div>`,
    index: true,
  };
}

function showsPage(totals: readonly { show: string; total: number }[]): Omit<ShellPage, "address"> {
  const items = PODCAST_SHOWS.flatMap((show) => {
    const total = totals.find((row) => row.show === show.slug)?.total;
    return total
      ? `<li>${picture(show)}<div><h2><a href="${PODCASTS_PATH}${show.slug}/">${escapeHtml(show.title)}</a></h2><p>${escapeHtml(show.summary)}</p><p class="podcast-episode__facts">${episodeCount(total)}. ${ended(show)}</p></div></li>`
      : [];
  });
  return {
    title: "NJ Spotlight News podcasts",
    description: "All podcasts of NJ Spotlight News, with every episode.",
    body: `<section class="page-hero news-section__head"><div class="wrap page-hero__inner"><p class="page-hero__kicker">NJ Spotlight News</p><h1>Podcasts</h1></div></section><div class="wrap archive-author"><p class="archive-author__line"><a href="${TOPICS_PATH}podcasts/">Stories with a podcast</a></p><ul class="podcast-shows">${items.join("")}</ul></div>`,
    index: true,
  };
}

/** The feed keeps the ID of each episode, so that podcast apps do not show old episodes as new. */
function podcastFeedXml(show: PodcastShow, origin: string, episodes: readonly PodcastFeedEpisode[]): string {
  const text = rssXmlText;
  const page = `${origin}${PODCASTS_PATH}${show.slug}/`;
  const [category, part] = show.category;
  const items = episodes.map(
    ({ guid, bytes, title, publishedAt, seconds, audio, notes }) =>
      `<item><title>${text(title)}</title><link>${text(page)}</link><guid isPermaLink="false">${text(guid)}</guid><pubDate>${new Date(publishedAt).toUTCString()}</pubDate><description>${text(notes || title)}</description><enclosure url="${text(audio)}" length="${bytes}" type="audio/mpeg"/><itunes:duration>${seconds}</itunes:duration><itunes:explicit>false</itunes:explicit></item>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
<channel><title>${text(show.title)}</title><link>${text(page)}</link><description>${text(show.summary)}</description><language>en-us</language><copyright>NJ PBS</copyright><atom:link href="${text(page)}feed/" rel="self" type="${RSS_CONTENT_TYPE}"/><itunes:author>NJ Spotlight News</itunes:author><itunes:image href="${text(show.artwork)}"/><itunes:category text="${text(category)}">${part ? `<itunes:category text="${text(part)}"/>` : ""}</itunes:category><itunes:explicit>false</itunes:explicit>
${items.join("\n")}
</channel></rss>\n`;
}

/** The list of podcasts, a page of one show or its feed, or null for another address. */
export async function archivePodcastResponse(
  request: Request,
  readers: ArchivePodcastReaders,
  fetchAsset: (request: Request) => Promise<Response>,
): Promise<Response | null> {
  const { origin, pathname } = new URL(request.url);
  const [match, slug, feed, number = "1"] = PODCAST_PATH.exec(pathname) ?? [];
  if (!match || !["GET", "HEAD"].includes(request.method)) return null;
  const show = slug ? podcastShow(slug) : undefined;
  // The first page has one address.
  if ((slug && !show) || pathname.endsWith(`/${slug}/1/`)) return null;
  const address = request.headers.get("cf-connecting-ip") ?? "missing";
  const unavailable = (seconds?: number) =>
    new Response(null, {
      status: seconds ? 429 : 503,
      headers: { "cache-control": "no-store", "retry-after": String(seconds ?? 30) },
    });
  const answer = (body: string, type: string, cache: string) =>
    new Response(request.method === "HEAD" ? null : body, {
      headers: { ...PAGE_HEADERS, "content-type": `${type}; charset=utf-8`, "cache-control": cache },
    });
  try {
    if (show && feed) {
      const episodes = await readers.feed(show.slug, address);
      if (!Array.isArray(episodes)) return unavailable(episodes?.retryAfterSeconds);
      // Podcast apps would drop every episode after an empty feed.
      if (!episodes.length) return unavailable();
      return answer(podcastFeedXml(show, origin, episodes), RSS_CONTENT_TYPE, "public, max-age=300");
    }
    let content: Omit<ShellPage, "address">;
    if (show) {
      const episodes = await readers.show(show.slug, Number(number), address);
      if (!episodes) return unavailable();
      if ("retryAfterSeconds" in episodes) return unavailable(episodes.retryAfterSeconds);
      if (!episodes.episodes.length) return null;
      content = showPage(show, episodes);
    } else {
      const totals = await readers.totals(address);
      if (!Array.isArray(totals)) return unavailable(totals?.retryAfterSeconds);
      if (!totals.length) return null;
      content = showsPage(totals);
    }
    const shell = await siteShell(new Response(null, { status: 404 }), origin, fetchAsset);
    const html = shell && (await renderInShell(shell, { ...content, address: `${origin}${pathname}` }));
    return html ? answer(html, "text/html", "public, max-age=0, must-revalidate") : unavailable();
  } catch {
    return unavailable();
  }
}

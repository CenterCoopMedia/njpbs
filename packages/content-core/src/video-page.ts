const SITE_ORIGIN = "https://njpbs.org";
/** Hosts that serve playable video. */
export const VIDEO_HOSTS: ReadonlySet<string> = new Set([
  "player.pbs.org",
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
  "vimeo.com",
  "player.vimeo.com",
  "tiktok.com",
  "www.tiktok.com",
  "instagram.com",
  "www.instagram.com",
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "web.facebook.com",
  "connect.facebook.net",
  "platform.twitter.com",
  "platform.x.com",
]);
// AP results, Google Forms and the media-frame.ts players use the same site-analytics exclusion as player pages.
const PLAYER_HOSTS = new Set([
  ...VIDEO_HOSTS,
  "interactives.apelections.org",
  "docs.google.com",
  "e.infogram.com",
  "www.podbean.com",
  "w.soundcloud.com",
  "embed.documentcloud.org",
]);

// A tag's attributes up to its closing ">", skipping any ">" inside a quoted
// value, as in title="Before > after".
const ATTRIBUTES = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
// Lazy, so a tag's first matching attribute wins, as in the browser.
const tag = (name: string, rest: string) => new RegExp(String.raw`<${name}\b${ATTRIBUTES}?${rest}`, "gi");
const SRCDOC = tag("iframe", String.raw`(?<=[\s"'/])srcdoc\s*=`);
const LEAD_PLAYER = tag("section", String.raw`(?<=[\s"'])data-post-lead-player(?:\s|=|>)`);
const NEWSCAST_PLAYER = tag("section", String.raw`(?<=[\s"'])data-home-newscast-player(?:\s|=|>)`);
const DEFERRED_YOUTUBE = tag("iframe", String.raw`(?<=[\s"'])data-deferred-youtube-src\s*=`);
const SOURCE = tag("(?:iframe|script)", String.raw`(?<=[\s"'/])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))`);

/** Video pages must omit analytics, including players nested inside content rows. */
export function hasVideoPlayer(html: string): boolean {
  // Custom HTML runs staff code in a srcdoc frame, and that code can build a
  // player no markup scan can see, so any Custom HTML block counts (#1139).
  if (html.search(SRCDOC) >= 0) return true;
  // Scan the page as written and decoded. Decoding finds encoded players, but
  // it also turns an escaped quote in a caption into attribute text that can
  // hide the real src; the markup as written cannot, so either form counts.
  return [
    html,
    html.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'"),
  ].some(hasPlayerMarkup);
}

function hasPlayerMarkup(html: string): boolean {
  // Deferred players are video-bearing before activation too. Otherwise
  // a visitor could load analytics, then reveal the player on that same page.
  if ([LEAD_PLAYER, NEWSCAST_PLAYER, DEFERRED_YOUTUBE].some((pattern) => html.search(pattern) >= 0)) return true;
  if (/<video\b/i.test(html)) return true;
  for (const match of html.matchAll(SOURCE)) {
    try {
      const url = new URL(match[1] ?? match[2] ?? match[3], SITE_ORIGIN);
      if (PLAYER_HOSTS.has(url.hostname)) return true;
    } catch {
      // Invalid source URLs cannot load external players.
    }
  }
  return false;
}

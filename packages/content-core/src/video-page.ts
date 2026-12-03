const SITE_ORIGIN = "https://njpbs.org";
const PLAYER_HOSTS = new Set([
  "player.pbs.org", "youtube.com", "www.youtube.com", "m.youtube.com",
  "youtube-nocookie.com", "www.youtube-nocookie.com", "youtu.be",
  "vimeo.com", "player.vimeo.com", "tiktok.com", "www.tiktok.com",
  "instagram.com", "www.instagram.com", "facebook.com", "www.facebook.com",
  "m.facebook.com", "web.facebook.com", "connect.facebook.net",
  "platform.twitter.com", "platform.x.com",
  // AP results frames use the same site-analytics exclusion as player pages.
  "interactives.apelections.org",
]);

// A tag's attributes up to its closing ">", skipping any ">" inside a quoted
// value, as in title="Before > after".
const ATTRIBUTES = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const tag = (name: string, rest: string) => new RegExp(String.raw`<${name}\b${ATTRIBUTES}${rest}`, "gi");
const SRCDOC = tag("iframe", String.raw`(?<=[\s"'/])srcdoc\s*=\s*(?:"([^"]*)"|'([^']*)')`);
const LEAD_PLAYER = tag("section", String.raw`(?<=[\s"'])data-post-lead-player(?:\s|=|>)`);
const NEWSCAST_PLAYER = tag("section", String.raw`(?<=[\s"'])data-home-newscast-player(?:\s|=|>)`);
const DEFERRED_YOUTUBE = tag("iframe", String.raw`(?<=[\s"'])data-deferred-youtube-src\s*=`);
const SOURCE = tag("(?:iframe|script)", String.raw`(?<=[\s"'/])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))`);

/** Video pages must omit analytics, including players nested inside content rows. */
export function hasVideoPlayer(html: string): boolean {
  // Custom HTML lives in srcdoc. Broaden only that document's source rule so
  // non-video template integrations remain eligible for analytics.
  const documents = [{ html, customHtml: false }];
  for (const match of html.matchAll(SRCDOC)) {
    documents.push({ html: match[1] ?? match[2], customHtml: true });
  }
  for (const document of documents) {
    const decoded = document.html.replaceAll("&lt;", "<").replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"').replaceAll("&#39;", "'");
    // Deferred players are video-bearing before activation too. Otherwise
    // a visitor could load analytics, then reveal the player on that same page.
    if ([LEAD_PLAYER, NEWSCAST_PLAYER, DEFERRED_YOUTUBE].some(pattern => decoded.search(pattern) >= 0)) return true;
    if (/<video\b/i.test(decoded)) return true;
    for (const match of decoded.matchAll(SOURCE)) {
      try {
        const url = new URL(match[1] ?? match[2] ?? match[3], SITE_ORIGIN);
        if (PLAYER_HOSTS.has(url.hostname) ||
          (document.customHtml && url.hostname && url.origin !== SITE_ORIGIN)) return true;
      } catch {
        // Invalid source URLs cannot load external players.
      }
    }
  }
  return false;
}

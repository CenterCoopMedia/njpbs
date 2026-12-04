import { HTML_FRAME_RESIZE_SCRIPT } from "./content-render";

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
// Lazy, so a tag's first matching attribute wins, as in the browser.
const tag = (name: string, rest: string) => new RegExp(String.raw`<${name}\b${ATTRIBUTES}?${rest}`, "gi");
const SRCDOC = tag("iframe", String.raw`(?<=[\s"'/])srcdoc\s*=\s*(?:"([^"]*)"|'([^']*)')`);
const LEAD_PLAYER = tag("section", String.raw`(?<=[\s"'])data-post-lead-player(?:\s|=|>)`);
const NEWSCAST_PLAYER = tag("section", String.raw`(?<=[\s"'])data-home-newscast-player(?:\s|=|>)`);
const DEFERRED_YOUTUBE = tag("iframe", String.raw`(?<=[\s"'])data-deferred-youtube-src\s*=`);
// Custom HTML runs staff code in its sandbox, and that code can build a player
// no markup scan can see. A script that is not JSON data, an event handler or a
// javascript: URL counts as a player; comments and prose do not.
const SCRIPT_TYPE = new RegExp(String.raw`<script\b(${ATTRIBUTES})>`, "gi");
const HANDLER = tag(String.raw`[a-z][\w-]*`, String.raw`(?<=[\s"'/])on[a-z]+\s*=`);
const SCRIPT_URL = tag(String.raw`[a-z][\w-]*`, String.raw`(?<=[\s"'/])[\w-]+\s*=\s*["']?\s*javascript:`);

function runsCode(html: string): boolean {
  const live = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  if (live.search(HANDLER) >= 0 || live.search(SCRIPT_URL) >= 0) return true;
  return [...live.matchAll(SCRIPT_TYPE)].some(([, attributes]) =>
    !/(?:^|[\s"'/])type\s*=\s*["']?[^"'\s>]*json/i.test(attributes));
}
// A srcdoc value decoded once is the document the frame loads, however the
// attribute was serialized.
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" };
const decodeAttribute = (value: string) => value.replace(/&(lt|gt|quot|#39|amp);/g, (_, name: string) => ENTITIES[name]);
const SOURCE = tag("(?:iframe|script)", String.raw`(?<=[\s"'/])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))`);

/** Video pages must omit analytics, including players nested inside content rows. */
export function hasVideoPlayer(html: string): boolean {
  // Custom HTML lives in srcdoc. Broaden only that document's source rule so
  // non-video template integrations remain eligible for analytics.
  const documents = [{ html, customHtml: false }];
  for (const match of html.matchAll(SRCDOC)) {
    // The frame's own resize script is not staff code.
    documents.push({ html: decodeAttribute(match[1] ?? match[2]).replace(HTML_FRAME_RESIZE_SCRIPT, ""), customHtml: true });
  }
  // Scan each document as written and decoded. Decoding finds encoded players,
  // but it also turns an escaped quote in a caption into attribute text that
  // can hide the real src; the markup as written cannot, so either form counts.
  return documents.some(document => [document.html, document.html.replaceAll("&lt;", "<").replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"').replaceAll("&#39;", "'")].some(html => hasPlayerMarkup(html, document.customHtml)));
}

function hasPlayerMarkup(html: string, customHtml: boolean): boolean {
  // Deferred players are video-bearing before activation too. Otherwise
  // a visitor could load analytics, then reveal the player on that same page.
  if ([LEAD_PLAYER, NEWSCAST_PLAYER, DEFERRED_YOUTUBE].some(pattern => html.search(pattern) >= 0)) return true;
  if (/<video\b/i.test(html)) return true;
  if (customHtml && runsCode(html)) return true;
  for (const match of html.matchAll(SOURCE)) {
    try {
      const url = new URL(match[1] ?? match[2] ?? match[3], SITE_ORIGIN);
      if (PLAYER_HOSTS.has(url.hostname) ||
        (customHtml && url.hostname && url.origin !== SITE_ORIGIN)) return true;
    } catch {
      // Invalid source URLs cannot load external players.
    }
  }
  return false;
}

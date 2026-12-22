/** The heights that content-model.ts accepts for an embed. */
const HEIGHT_LIMITS = { min: 90, max: 4096 };

/** Chart, audio and document players that the Embed block shows in a frame of their own. */
interface MediaFrame {
  src: string;
  title: string;
  height: number;
}

interface FrameHost {
  title: string;
  /** The room held for the player when neither staff nor the embed code gives a height. */
  height: (url: URL) => number;
  accepts: (url: URL) => boolean;
}

const HOSTS: Readonly<Record<string, FrameHost>> = {
  "e.infogram.com": {
    title: "Infogram chart",
    height: () => 550,
    accepts: (url) => /^\/(?:_\/)?[\w-]+\/?$/.test(url.pathname),
  },
  "www.podbean.com": {
    title: "Podcast player",
    height: (url) => (url.searchParams.get("square") === "1" ? 300 : 150),
    accepts: (url) => /^\/player-v2\/?$/.test(url.pathname) && /^[\w-]+$/.test(url.searchParams.get("i") ?? ""),
  },
  "w.soundcloud.com": {
    title: "SoundCloud audio player",
    height: (url) => (url.searchParams.get("visual") === "true" ? 300 : 166),
    accepts: (url) =>
      /^\/player\/?$/.test(url.pathname) &&
      /^https?:\/\/(?:api\.)?soundcloud\.com\//.test(url.searchParams.get("url") ?? ""),
  },
  "embed.documentcloud.org": {
    title: "Document",
    height: () => 600,
    accepts: (url) => /^\/documents\/[\w%.-]+\/?/.test(url.pathname),
  },
};

export function isMediaFrameHost(hostname: string): boolean {
  return Object.hasOwn(HOSTS, hostname);
}

function iframeAttribute(value: string, name: "src" | "height"): string | undefined {
  return new RegExp(`<iframe\\b[^>]*\\s${name}\\s*=\\s*["']([^"']+)["']`, "i").exec(value)?.[1];
}

/** The player in an approved service's address or pasted embed code, or null for anything else. */
export function mediaFrame(value: string): MediaFrame | null {
  let url: URL;
  try {
    url = new URL((iframeAttribute(value, "src") ?? value).trim().replaceAll("&amp;", "&"), "https://njpbs.org");
  } catch {
    return null;
  }
  const host = isMediaFrameHost(url.hostname) ? HOSTS[url.hostname] : undefined;
  if (!host || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port || !host.accepts(url))
    return null;
  url.protocol = "https:";
  url.hash = "";
  // A page never starts sound by itself.
  for (const name of ["auto_play", "autoplay", "auto"]) url.searchParams.delete(name);
  const pasted = Number(iframeAttribute(value, "height"));
  return {
    src: url.href,
    title: host.title,
    height:
      Number.isInteger(pasted) && pasted >= HEIGHT_LIMITS.min && pasted <= HEIGHT_LIMITS.max
        ? pasted
        : host.height(url),
  };
}

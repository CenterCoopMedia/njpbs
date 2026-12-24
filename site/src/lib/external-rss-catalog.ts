import { createHash } from "node:crypto";
import { RSS_ITEM_LIMIT, type RssCatalog, type RssFeed } from "../../../packages/content-core/src/rss-feed-packet";
import { slugifyPostTitle } from "../../../packages/content-core/src/post-slugs";
import { HOME_NEWSCAST_PROGRAM_HREF } from "../../../packages/content-core/src/home-newscast-source";
import { pbsImageAtWidth } from "../../../packages/content-core/src/home-rail-render";
import { escapeHtml } from "../../../packages/content-core/src/safe-href";
import { postIndexFilterHref } from "./post-index-links";
import { videoEpisodePath, videoProgramPath } from "./public-video-routes";
import { renderRssEntry, type ExternalContentManifest } from "./external-content-feed";

const newscastTitle = "NJ PBS News with Rob Nelson";
const newscastSlug = new URL(HOME_NEWSCAST_PROGRAM_HREF).pathname.split("/")[2];
const termKey = (value: string) => value.trim().toLocaleLowerCase("en-US");

function termSlug(key: string): string {
  const slug = slugifyPostTitle(key);
  if (slug && slug.replaceAll("-", " ") === key) return slug;
  // Distinguish terms whose punctuation or spelling slugifies to the same text.
  const suffix = createHash("sha256").update(key).digest("hex").slice(0, 12);
  return `${slug || "topic"}--${suffix}`;
}

export function createExternalRssCatalog(manifest: ExternalContentManifest): RssCatalog {
  const feeds = new Map<string, RssFeed>();
  const programsByTitle = new Map<string, RssFeed[]>();
  const addProgram = (slug: string, label: string, page: string): RssFeed => {
    const path = `/feeds/programs/${slug}.xml`;
    const feed: RssFeed = {
      kind: "program",
      label,
      path,
      page,
      title: `${label} | NJ PBS`,
      summary: `Updates about ${label} on NJ PBS.`,
      entries: [],
    };
    feeds.set(path, feed);
    const key = termKey(label);
    const matches = programsByTitle.get(key) ?? [];
    matches.push(feed);
    programsByTitle.set(key, matches);
    return feed;
  };
  const programFeeds = new Map<string, RssFeed>();
  for (const item of manifest.items) {
    if (item.type !== "program") continue;
    const page = new URL(item.url).pathname;
    const slug = page.split("/").filter(Boolean).at(-1)!;
    programFeeds.set(item.id, addProgram(slug, item.title, page));
  }
  const providers = manifest.rssProvider?.videoCatalog;
  for (const program of providers?.programs ?? []) {
    if (!feeds.has(`/feeds/programs/${program.slug}.xml`))
      addProgram(program.slug, program.title, videoProgramPath(program.slug));
  }
  if (
    !feeds.has(`/feeds/programs/${newscastSlug}.xml`) &&
    manifest.items.some(
      (item) => item.type === "post" && item.tags.some((label) => termKey(label) === termKey(newscastTitle)),
    )
  ) {
    addProgram(newscastSlug, newscastTitle, videoProgramPath(newscastSlug));
  }

  const entries: RssCatalog["entries"] = [];
  const dates: string[] = [];
  for (const item of manifest.items) {
    const matching = new Set<RssFeed>();
    if (item.type === "program") {
      matching.add(programFeeds.get(item.id)!);
    } else {
      const addTerms = (labels: readonly string[], kind: "section" | "topic") => {
        for (const label of labels) {
          const key = termKey(label);
          const slug = termSlug(key);
          const path =
            kind === "section" ? `/feeds/${slug === "news" ? "news--section" : slug}.xml` : `/feeds/topics/${slug}.xml`;
          let feed = feeds.get(path);
          if (!feed) {
            feed = {
              kind,
              label,
              path,
              page: postIndexFilterHref(kind === "section" ? "category" : "tag", label),
              title: `${label} | NJ PBS`,
              summary: `NJ PBS stories about ${label}.`,
              entries: [],
            };
            feeds.set(path, feed);
          }
          matching.add(feed);
          if (kind === "topic") for (const program of programsByTitle.get(key) ?? []) matching.add(program);
        }
      };
      addTerms(item.categories, "section");
      addTerms(item.tags, "topic");
    }
    const available = [...matching].filter((feed) => feed.entries.length < RSS_ITEM_LIMIT);
    if (!available.length) continue;
    for (const feed of available) feed.entries.push(entries.length);
    entries.push(renderRssEntry(item, manifest.homeUrl));
    dates.push(item.publishedAt);
  }
  if (providers)
    for (const program of providers.programs) {
      const feed = feeds.get(`/feeds/programs/${program.slug}.xml`)!;
      const episodes = [...program.episodes].sort(
        (a, b) => (b.premieredOn ?? "").localeCompare(a.premieredOn ?? "") || a.slug.localeCompare(b.slug),
      );
      for (const episode of episodes.slice(0, RSS_ITEM_LIMIT)) {
        const publishedAt = episode.premieredOn ? `${episode.premieredOn}T00:00:00.000Z` : null;
        const summary = episode.description.trim();
        const url = new URL(videoEpisodePath(program.slug, episode.slug), manifest.homeUrl).href;
        const poster = episode.image ?? program.image;
        const thumbnailUrl = poster ? pbsImageAtWidth(poster, 960) : undefined;
        feed.entries.push(entries.length);
        dates.push(publishedAt ?? "");
        entries.push(
          renderRssEntry(
            {
              id: `urn:njpbs:video:${program.slug}:${episode.slug}`,
              type: "video",
              title: episode.title.trim(),
              summary,
              url,
              contentHtml: `<p>${escapeHtml(summary)}</p><p><a href="${escapeHtml(url)}">Watch this episode</a></p>`,
              modifiedAt: publishedAt ?? providers.checkedAt,
              publishedAt,
              authors: [],
              categories: [],
              tags: [program.title],
              video: {
                kind: "player",
                title: episode.title,
                url: episode.playerSrc,
                thumbnailUrl,
                durationSeconds: episode.durationSeconds,
              },
            },
            manifest.homeUrl,
          ),
        );
      }
      feed.entries.sort((a, b) => dates[b].localeCompare(dates[a]));
      feed.entries.length = Math.min(feed.entries.length, RSS_ITEM_LIMIT);
    }

  return {
    origin: manifest.homeUrl,
    feeds: [...feeds.values()].sort(
      (a, b) => a.label.localeCompare(b.label, "en") || a.path.localeCompare(b.path, "en"),
    ),
    entries,
  };
}

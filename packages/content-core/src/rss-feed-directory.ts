import { escapeHtml } from "./safe-href";
import { NEWS_RSS_PATH, NEWS_RSS_TITLE } from "./rss-feed-paths";
import type { RssIndexFeed } from "./rss-feed-packet";

const groups = [
  { id: "sections", title: "Sections", kind: "section" },
  { id: "topics", title: "Topics", kind: "topic" },
  { id: "programs", title: "Programs", kind: "program" },
] as const;

export function renderRssDirectory(feeds: readonly Pick<RssIndexFeed, "kind" | "label" | "path">[]): string {
  const groupItems = groups
    .map((group) => ({
      ...group,
      feeds: feeds.filter((feed) => feed.kind === group.kind),
    }))
    .filter((group) => group.feeds.length > 0);
  const navigation = groupItems.length
    ? `<nav class="feed-index__nav" aria-label="Feed groups"><ul>${groupItems
        .map((group) => `<li><a href="#${group.id}">${group.title}</a></li>`)
        .join("")}</ul></nav>`
    : "";
  const news = `<a class="feed-index__featured" href="${NEWS_RSS_PATH}"><strong>${NEWS_RSS_TITLE}</strong><span>Latest stories and programs</span></a>`;
  return (
    news +
    navigation +
    groupItems
      .map(
        (group) =>
          `<section class="feed-index__group" aria-labelledby="${group.id}"><h2 id="${group.id}">${group.title}</h2><ul>${group.feeds
            .map((feed) => `<li><a href="${escapeHtml(feed.path)}">${escapeHtml(feed.label)}</a></li>`)
            .join("")}</ul></section>`,
      )
      .join("")
  );
}

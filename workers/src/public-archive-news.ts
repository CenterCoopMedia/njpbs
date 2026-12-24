import type { SpotlightNewsPage } from "../../cms-api/src/spotlight-stories";
import { cardImage, type ImageFrame } from "../../packages/content-core/src/cms-image-variants";
import { formatEditorialDate } from "../../packages/content-core/src/editorial-date-format";
import { escapeHtml } from "./public-archive-author";
import type { ShellPage } from "./public-shell";

/** The topics that the section page names, with the address names of their pages. */
const TOPICS = [
  ["politics", "Politics"],
  ["education", "Education"],
  ["healthcare", "Healthcare"],
  ["energy-and-environment", "Energy & Environment"],
  ["budget", "Budget"],
  ["business", "Business"],
  ["housing", "Housing"],
  ["immigration", "Immigration"],
  ["", "All topics"],
] as const;

type LeadStory = SpotlightNewsPage["lead"][number];

const FIRST_FRAMES: ImageFrame[] = [{ media: "(max-width: 900px)", width: "calc(100vw - 2rem)" }, { width: "46rem" }];
const OTHER_FRAMES: ImageFrame[] = [{ media: "(max-width: 600px)", width: "7rem" }, { width: "17rem" }];

function picture(image: NonNullable<LeadStory["image"]>, first: boolean): string {
  const { src, srcset, sizes, width, height } = cardImage(image, first ? FIRST_FRAMES : OTHER_FRAMES);
  const small = srcset ? ` srcset="${escapeHtml(srcset)}" sizes="${escapeHtml(sizes!)}"` : "";
  return `<span class="news-section__picture"><img src="${escapeHtml(src)}"${small} width="${width}" height="${height}" alt=""${first ? ' fetchpriority="high"' : ' loading="lazy"'}></span>`;
}

const language = ({ spanish }: { spanish: boolean }) => (spanish ? ' lang="es"' : "");

const credit = ({ byline, date, spanish }: { byline: string; date: string; spanish: boolean }) =>
  `<p class="news-section__credit">${spanish ? '<span lang="es">Español</span> · ' : ""}${byline ? `${escapeHtml(byline)} · ` : ""}<time datetime="${escapeHtml(date)}">${escapeHtml(formatEditorialDate(date) ?? "")}</time></p>`;

function leadStory(story: LeadStory, index: number): string {
  const summary = index === 0 && story.summary ? `<p${language(story)}>${escapeHtml(story.summary)}</p>` : "";
  return `<li><a href="/njspotlight/${escapeHtml(story.slug)}/">${story.image ? picture(story.image, index === 0) : ""}<h2${language(story)}>${escapeHtml(story.title)}</h2></a><div>${summary}${credit(story)}</div></li>`;
}

const pageLink = (page: number, label: string, rel: string) =>
  `<a class="btn" rel="${rel}" href="/njspotlight/${page > 1 ? `page/${page}/` : ""}">${label}</a>`;

/** The home of NJ Spotlight News: the newest articles, the main topics, and then all other stories. */
export function newsPage({ total, page, pages, lead, stories }: SpotlightNewsPage): Omit<ShellPage, "address"> {
  const topics = TOPICS.map(
    ([slug, name]) => `<li><a href="/njspotlight/topics/${slug && `${slug}/`}">${escapeHtml(name)}</a></li>`,
  );
  const items = stories.map(
    (story) =>
      `<li><a href="/njspotlight/${escapeHtml(story.slug)}/"${language(story)}>${escapeHtml(story.title)}</a>${story.video ? " <span>Video</span>" : ""}${credit(story)}</li>`,
  );
  const links =
    pages > 1
      ? `<nav class="archive-author__pages" aria-label="Pages">${page > 1 ? pageLink(page - 1, "Newer stories", "prev") : ""}<span>Page ${page.toLocaleString("en-US")} of ${pages.toLocaleString("en-US")}</span>${page < pages ? pageLink(page + 1, "Older stories", "next") : ""}</nav>`
      : "";
  return {
    title: page > 1 ? `NJ Spotlight News, page ${page}` : "NJ Spotlight News",
    description: "News about the issues that matter to New Jersey, from NJ Spotlight News.",
    body: `<section class="page-hero news-section__head"><div class="wrap page-hero__inner"><h1>NJ Spotlight News</h1><p class="page-hero__lead">News about the issues that matter to New Jersey.</p><nav aria-label="Topics"><ul class="news-section__topics">${topics.join("")}</ul></nav></div></section><div class="wrap news-section">${lead.length ? `<ol class="news-section__lead">${lead.map(leadStory).join("")}</ol>` : ""}${items.length ? `<section class="news-section__more" aria-labelledby="more-stories"><div class="title-row"><h2 id="more-stories">${lead.length ? "More stories" : "Stories"}</h2><a href="/search/spotlight-archive/">Search all ${total.toLocaleString("en-US")} stories</a></div><ol>${items.join("")}</ol></section>` : ""}${links}</div>`,
    index: true,
  };
}

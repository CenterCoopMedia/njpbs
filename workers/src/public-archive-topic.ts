import type { SpotlightNewsPage, SpotlightTopicPage, SpotlightTopicSection } from "../../cms-api/src/spotlight-stories";
import { archiveTopicSlug } from "../../packages/content-core/src/archive-topics";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { PODCASTS_PATH } from "../../packages/content-core/src/spotlight-podcasts";
import { archiveAuthorHtml, escapeHtml } from "./public-archive-author";
import { newsPage } from "./public-archive-news";
import { renderInShell, siteShell, type ShellPage } from "./public-shell";

type Answer<T> = Promise<T | { retryAfterSeconds: number } | null>;

export interface ArchiveTopicReaders {
  /** One page of all stories. */
  news(page: number, address: string): Answer<SpotlightNewsPage>;
  /** One page of a topic. Its `total` is 0 for a topic without stories. */
  topic(slug: string, page: number, address: string): Answer<SpotlightTopicPage>;
  sections(address: string): Answer<SpotlightTopicSection[]>;
}

/** Below the stories in the address, so that no story can have the address of a topic. */
export const TOPICS_PATH = "/njspotlight/topics/";
const NEWS_PATH = /^\/njspotlight\/(?:page\/([1-9]\d{0,3})\/)?$/;
const TOPIC_PATH = /^\/njspotlight\/topics\/(?:([a-z0-9]+(?:-[a-z0-9]+)*)\/(?:([1-9]\d{0,3})\/)?)?$/;

const line = (href: string, label: string) => `<p class="archive-author__line"><a href="${href}">${label}</a></p>`;

function topicPage(slug: string, topic: SpotlightTopicPage): Omit<ShellPage, "address"> {
  const { name, page, total, listed } = topic;
  return {
    title: page > 1 ? `${name}, page ${page}` : name,
    description: `Stories about ${name} from NJ Spotlight News.`,
    body: archiveAuthorHtml({ ...topic, path: `${TOPICS_PATH}${slug}/` }, line(TOPICS_PATH, "All topics")),
    // A short list adds nothing to a search result that its stories do not have.
    index: listed && total > 0,
  };
}

function sectionsPage(sections: readonly SpotlightTopicSection[]): Omit<ShellPage, "address"> {
  const items = sections.map(
    ({ slug, name, total }) =>
      `<li><a href="${TOPICS_PATH}${slug}/">${escapeHtml(name)}</a><span>${total.toLocaleString("en-US")} stories</span></li>`,
  );
  return {
    title: "NJ Spotlight News topics",
    description: "All topics of NJ Spotlight News, with their stories.",
    body: `<section class="page-hero"><div class="wrap page-hero__inner"><p class="page-hero__kicker">NJ Spotlight News</p><h1>Topics</h1></div></section><div class="wrap archive-author">${line("/search/spotlight-archive/", "Search all stories")}${line(PODCASTS_PATH, "Podcasts")}<ul class="archive-author__stories">${items.join("")}</ul></div>`,
    index: true,
  };
}

/**
 * The section page, the page of a topic or the list of topics. Null for another address and for a page
 * without stories.
 */
export async function archiveTopicResponse(
  request: Request,
  readers: ArchiveTopicReaders,
  fetchAsset: (request: Request) => Promise<Response>,
): Promise<Response | null> {
  const { origin, pathname } = new URL(request.url);
  const news = NEWS_PATH.exec(pathname);
  const [match, slug, topicNumber] = TOPIC_PATH.exec(pathname) ?? [];
  if (!(news ?? match) || !["GET", "HEAD"].includes(request.method)) return null;
  const number = news?.[1] ?? topicNumber;
  // The first page has one address.
  if (number === "1") return null;
  const page = Number(number ?? 1);
  const address = request.headers.get("cf-connecting-ip") ?? "missing";
  const unavailable = (seconds?: number) =>
    new Response(null, {
      status: seconds ? 429 : 503,
      headers: { "cache-control": "no-store", "retry-after": String(seconds ?? 30) },
    });
  try {
    const answer = await (news
      ? readers.news(page, address)
      : slug
        ? readers.topic(slug, page, address)
        : readers.sections(address));
    if (!answer) return unavailable();
    if ("retryAfterSeconds" in answer) return unavailable(answer.retryAfterSeconds);
    if (!Array.isArray(answer) && !answer.stories.length && !("lead" in answer && answer.lead.length)) return null;
    const content = Array.isArray(answer)
      ? sectionsPage(answer)
      : "lead" in answer
        ? newsPage(answer)
        : topicPage(slug, answer);
    const shell = await siteShell(new Response(null, { status: 404 }), origin, fetchAsset);
    const html = shell && (await renderInShell(shell, { ...content, address: `${origin}${pathname}` }));
    if (!html) return unavailable();
    return new Response(request.method === "HEAD" ? null : html, {
      headers: {
        ...SECURITY_HEADER_BASELINE,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=0, must-revalidate",
      },
    });
  } catch {
    return unavailable();
  }
}

/** On the page of a story, a section or tag opens its topic page, not the list of Posts or a search. */
export function withTopicLinks(request: Request, response: Response): Response {
  const { origin, pathname } = new URL(request.url);
  const isHtml = response.headers.get("content-type")?.startsWith("text/html");
  if (!pathname.startsWith("/njspotlight/") || response.status !== 200 || !response.body || !isHtml) return response;
  return new HTMLRewriter()
    .on(".post-topics a", {
      element(element) {
        const { searchParams } = new URL(element.getAttribute("href") ?? "", origin);
        const label = searchParams.get("category") ?? searchParams.get("tag") ?? "";
        const slug = archiveTopicSlug(label);
        if (slug) element.setAttribute("href", `${TOPICS_PATH}${slug}/`);
      },
    })
    .transform(response);
}

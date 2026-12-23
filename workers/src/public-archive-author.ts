import { formatEditorialDate } from "../../packages/content-core/src/editorial-date-format";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { renderInShell, siteShell } from "./public-shell";

/** Another address of a person, for example with a middle initial. */
interface MovedAuthor {
  moved: string;
}

interface ArchiveAuthor {
  name: string;
  /** The first page of this author. */
  path: string;
  total: number;
  page: number;
  pages: number;
  stories: { title: string; date: string; slug: string }[];
}

type AuthorStore = Pick<R2Bucket, "get" | "put" | "delete">;

const AUTHOR_PATH = /^\/authors\/[a-z0-9]+(?:-[a-z0-9]+)*\/(?:njspotlight\/)?(?:[1-9]\d{0,2}\/)?$/;
/** A copy older than this is served, and then replaced behind the reader. */
const FRESH_MS = 10 * 60_000;

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function pageLink(author: ArchiveAuthor, page: number, label: string, rel: string): string {
  if (page < 1 || page > author.pages) return "";
  return `<a class="btn" rel="${rel}" href="${author.path}${page > 1 ? `${page}/` : ""}">${label}</a>`;
}

/** The main element: name, number of stories, and the stories with title and date. */
export function archiveAuthorHtml(author: ArchiveAuthor): string {
  const count = `${author.total.toLocaleString("en-US")} ${author.total === 1 ? "story" : "stories"} from NJ Spotlight News`;
  const items = author.stories.map(
    ({ title, date, slug }) =>
      `<li><a href="/njspotlight/${escapeHtml(slug)}/">${escapeHtml(title)}</a><time datetime="${escapeHtml(date)}">${escapeHtml(formatEditorialDate(date) ?? "")}</time></li>`,
  );
  const pages =
    author.pages > 1
      ? `<nav class="archive-author__pages" aria-label="Pages">${pageLink(author, author.page - 1, "Newer stories", "prev")}<span>Page ${author.page} of ${author.pages}</span>${pageLink(author, author.page + 1, "Older stories", "next")}</nav>`
      : "";
  return `<section class="page-hero"><div class="wrap page-hero__inner"><p class="page-hero__kicker">NJ Spotlight News</p><h1>${escapeHtml(author.name)}</h1><p class="page-hero__lead">${count}</p></div></section><div class="wrap archive-author"><ul class="archive-author__stories">${items.join("")}</ul>${pages}</div>`;
}

/**
 * An author address that no built page holds can belong to an author of the NJ Spotlight archive.
 * The Worker keeps the last data of each page in its own storage and answers from it at once, so
 * a reader does not wait for a cold start of the content service. The caller supplies
 * `readAuthor` only on development until management approves the move (#1395).
 */
export async function archiveAuthorResponse(
  request: Request,
  served: Promise<Response>,
  deps: {
    readAuthor?: (path: string) => Promise<unknown>;
    store?: AuthorStore;
    fetchAsset(request: Request): Promise<Response>;
    waitUntil(task: Promise<unknown>): void;
    now?: number;
  },
): Promise<Response> {
  const { origin, pathname } = new URL(request.url);
  const { readAuthor, store } = deps;
  if (!readAuthor || !["GET", "HEAD"].includes(request.method) || !AUTHOR_PATH.test(pathname)) return served;
  const key = `spotlight-archive-authors/v1${pathname}`;
  const refresh = async () => {
    const author = (await readAuthor(pathname)) as ArchiveAuthor | MovedAuthor | null;
    // The page does not need the copy, so a failed write must not hide it.
    await (author ? store?.put(key, JSON.stringify(author)) : store?.delete(key))?.catch(() => {});
    return author;
  };
  const stored = store?.get(key).catch(() => null);
  const response = await served;
  // A built page wins. "Unavailable" is no answer, so an archive author can still have one.
  if (response.status !== 404 && response.status !== 503) return response;
  try {
    const copy = await stored;
    let author: ArchiveAuthor | MovedAuthor | null;
    if (copy) {
      author = await copy.json<ArchiveAuthor | MovedAuthor>();
      if ((deps.now ?? Date.now()) - copy.uploaded.getTime() > FRESH_MS) deps.waitUntil(refresh().catch(() => {}));
    } else author = await refresh();
    if (author && "moved" in author) {
      if (!AUTHOR_PATH.test(author.moved)) throw new Error("Invalid author address");
      return new Response(null, {
        status: 301,
        headers: {
          ...SECURITY_HEADER_BASELINE,
          location: author.moved,
          "cache-control": "public, max-age=0, must-revalidate",
        },
      });
    }
    const shell = author && (await siteShell(response, origin, deps.fetchAsset));
    const html =
      author &&
      shell &&
      (await renderInShell(shell, {
        title: author.page > 1 ? `${author.name}, page ${author.page}` : author.name,
        description: `Stories by ${author.name} from NJ Spotlight News.`,
        body: archiveAuthorHtml(author),
        // A page with one story adds nothing to a search result that the story does not have.
        index: author.total > 1,
        address: `${origin}${pathname}`,
      }));
    if (!html) return response;
    return new Response(request.method === "HEAD" ? null : html, {
      headers: {
        ...SECURITY_HEADER_BASELINE,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=0, must-revalidate",
      },
    });
  } catch {
    // The author exists or may exist, so a "not found" answer would be wrong.
    return new Response(null, { status: 503, headers: { "cache-control": "no-store", "retry-after": "30" } });
  }
}

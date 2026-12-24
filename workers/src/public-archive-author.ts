import { formatEditorialDate } from "../../packages/content-core/src/editorial-date-format";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { renderInShell, siteShell } from "./public-shell";

/** Another address of a person, for example with a middle initial. */
interface MovedAuthor {
  moved: string;
  /** True while a staff page can come back to this address. */
  temporary?: true;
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
const STAFF_PATH = /^\/authors\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/;
const storeKey = (path: string) => `spotlight-archive-authors/v1${path}`;
/** A copy older than this is served, and then replaced behind the reader. */
const FRESH_MS = 10 * 60_000;

export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function pageLink(author: ArchiveAuthor, page: number, label: string, rel: string): string {
  if (page < 1 || page > author.pages) return "";
  return `<a class="btn" rel="${rel}" href="${author.path}${page > 1 ? `${page}/` : ""}">${label}</a>`;
}

/** The main element: name, number of stories, `before`, and the stories with title and date. */
export function archiveAuthorHtml(author: ArchiveAuthor, before = ""): string {
  const count = `${author.total.toLocaleString("en-US")} ${author.total === 1 ? "story" : "stories"} from NJ Spotlight News`;
  const items = author.stories.map(
    ({ title, date, slug }) =>
      `<li><a href="/njspotlight/${escapeHtml(slug)}/">${escapeHtml(title)}</a><time datetime="${escapeHtml(date)}">${escapeHtml(formatEditorialDate(date) ?? "")}</time></li>`,
  );
  const pages =
    author.pages > 1
      ? `<nav class="archive-author__pages" aria-label="Pages">${pageLink(author, author.page - 1, "Newer stories", "prev")}<span>Page ${author.page} of ${author.pages}</span>${pageLink(author, author.page + 1, "Older stories", "next")}</nav>`
      : "";
  return `<section class="page-hero"><div class="wrap page-hero__inner"><p class="page-hero__kicker">NJ Spotlight News</p><h1>${escapeHtml(author.name)}</h1><p class="page-hero__lead">${count}</p></div></section><div class="wrap archive-author">${before}<ul class="archive-author__stories">${items.join("")}</ul>${pages}</div>`;
}

/** The line on a staff page that opens the person's stories in the archive. */
function withArchiveLine(page: Response, { path, total }: ArchiveAuthor): Response {
  const line = `<p class="archive-author__line"><a href="${escapeHtml(path)}">${total.toLocaleString("en-US")} ${total === 1 ? "story" : "stories"} from NJ Spotlight News</a></p>`;
  return new HTMLRewriter()
    .on(".author-work__head", {
      element(element) {
        element.after(line, { html: true });
      },
    })
    .transform(page);
}

/** A staff page as built, with the archive line when the Worker's copy has stories of this person. */
async function staffPage(
  page: Response,
  listPath: string,
  readAuthor: (path: string) => Promise<unknown>,
  { store, waitUntil }: { store?: AuthorStore; waitUntil(task: Promise<unknown>): void },
  isOld: (copy: R2Object) => boolean,
): Promise<Response> {
  if (!store) return page;
  const key = storeKey(listPath);
  const copy = await store.get(key).catch(() => null);
  // The reader does not wait: a new copy counts from the next visit. Null is stored too, so a
  // staff member without archive stories does not cost a read on each visit.
  if (!copy || isOld(copy))
    waitUntil(
      readAuthor(listPath)
        .then((author) => store.put(key, JSON.stringify(author)))
        .catch(() => {}),
    );
  const author = await copy?.json<ArchiveAuthor | null>().catch(() => null);
  // The tag belongs to the built page. With it, a browser would keep the page without the line.
  const headers = new Headers(page.headers);
  headers.delete("etag");
  const open = new Response(page.body, { status: page.status, headers });
  return author ? withArchiveLine(open, author) : open;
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
  const key = storeKey(pathname);
  const refresh = async () => {
    const author = (await readAuthor(pathname)) as ArchiveAuthor | MovedAuthor | null;
    // The page does not need the copy, so a failed write must not hide it.
    await (author ? store?.put(key, JSON.stringify(author)) : store?.delete(key))?.catch(() => {});
    return author;
  };
  const stored = store?.get(key).catch(() => null);
  const isOld = (copy: R2Object) => (deps.now ?? Date.now()) - copy.uploaded.getTime() > FRESH_MS;
  const response = await served;
  if (response.status === 200 && request.method === "GET" && STAFF_PATH.test(pathname)) {
    return staffPage(response, `${pathname}njspotlight/`, readAuthor, deps, isOld);
  }
  // A built page wins. "Unavailable" is no answer, so an archive author can still have one.
  if (response.status !== 404 && response.status !== 503) return response;
  try {
    const copy = await stored;
    let author: ArchiveAuthor | MovedAuthor | null;
    if (copy) {
      author = await copy.json<ArchiveAuthor | MovedAuthor>();
      if (isOld(copy)) deps.waitUntil(refresh().catch(() => {}));
    } else author = await refresh();
    if (author && "moved" in author) {
      if (!AUTHOR_PATH.test(author.moved)) throw new Error("Invalid author address");
      return new Response(null, {
        status: author.temporary ? 302 : 301,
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

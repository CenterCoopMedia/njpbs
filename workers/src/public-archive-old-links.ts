import { withUnavailableReason } from "./public-unavailable-reason";
import { SECURITY_HEADER_BASELINE } from "../../packages/content-core/src/public-security-headers";
import { archiveOrganization } from "../../packages/content-core/src/archive-authors";
import { oldStoryPath } from "../../packages/content-core/src/spotlight-archive-paths";
import { oldFileKeys } from "../../packages/content-core/src/spotlight-old-files";
import { oldListPath, oldPageStandIn } from "../../packages/content-core/src/spotlight-old-lists";

interface OldLinkReaders {
  /** The origin of the Boardwalk that belongs to this site. */
  boardwalk: string;
  /** The slug of the story that had this path. */
  storyAt(path: string): Promise<string | null>;
  /** The present address of the file that had this path. */
  fileAt(path: string): Promise<string | null>;
  /** The address name of the topic page for an old tag. */
  topicOfTag(tag: string): Promise<string | null>;
  /** The author page at this path, or the address that it moved to. */
  readAuthor(path: string): Promise<unknown>;
  /** What this site answers for the page at this path. */
  readPage(path: string): Promise<Response>;
}

/** The sign-in and admin screens of the old site, and not what its pages load in the background. */
const OLD_STAFF_PATH = /^\/(?:wp-login\.php|wp-admin(?:\/(?:(?!admin-(?:ajax|post)\.php$)[a-z0-9-]+\.php)?)?)$/;

/** Addresses that the old site sent to another of its stories, with the address of that story. */
const SENT_ON = new Map([
  [
    "/2020/08/court-rules-on-murphy-borrowing-plan/",
    "/2020/08/nj-supreme-court-oks-murphy-administration-to-borrow-billions-without-voter-approval-some-limitations/",
  ],
  ["/2020/08/nj-gas-tax-jumps-to-over-50-cents-a-gallon/", "/2020/08/gas-tax-50-cents-gallon-increase/"],
  [
    "/2020/09/the-forging-of-ras-baraka-how-he-was-made-for-this-fight/",
    "/2020/08/newark-mayor-ras-baraka-poet-amiri-cops-arrests-protests-street-activist/",
  ],
  ["/2020/09/tracking-the-coronavirus-in-new-jersey/", "/2023/06/live-updates-tracking-the-coronavirus-in-new-jersey/"],
]);

const SHORT_SPECIAL = /^\/((?:[\w-]+_)?roundtable|ets_symposium|christie_reading-[\w-]+|([\w-]+?)[_-]video\d+)\/?$/;

/** The pages and videos of old roundtables also had an address without the folders before their name. */
export function specialPaths(pathname: string): string[] {
  const [, name, series] = SHORT_SPECIAL.exec(pathname) ?? [];
  if (!name) return [];
  const folders = series ? ["", `${series}_roundtable/`, `${series}_symposium/`, `${series}/`] : [""];
  return folders.map((folder) => `/special/${folder}${name}/`);
}

async function newPath(
  pathname: string,
  { storyAt, fileAt, topicOfTag, readAuthor, readPage }: OldLinkReaders,
): Promise<string | null> {
  if (oldFileKeys(pathname).length) return fileAt(pathname);
  for (const path of specialPaths(pathname)) {
    const slug = await storyAt(path);
    if (slug) return `/njspotlight/${slug}/`;
  }
  // Each section and tag of the old site had a feed below its own address.
  const [, section] = /^(.+)\/feed\/?$/.exec(pathname) ?? [];
  const storyPath = oldStoryPath(pathname);
  if (storyPath) {
    const slug = await storyAt(SENT_ON.get(storyPath) ?? storyPath);
    // The feed of the podcasts and the list of a day look like the address of a story.
    if (slug) return `/njspotlight/${slug}/`;
  }
  // A tag can have the name "feed" itself.
  const whole = oldListPath(pathname);
  let list = whole ?? (section ? oldListPath(section) : null);
  // The list of podcasts has its own page here, and its old feed held the stories of the topic.
  if (!whole && list && "page" in list) list = oldListPath(`/category${section}`);
  const isFeed = !whole;
  if (!list || (isFeed && !("topic" in list || "tag" in list))) return null;
  if ("page" in list) {
    // A redirect that leads to "not found" is worse than none, so the page must answer first.
    // A page that staff renamed answers with its new address.
    for (const page of [list.page, oldPageStandIn(list.page)]) {
      const { status, headers } = await readPage(page);
      // While the CMS gives no answer, a page that is newer than the build shows as a pending 404.
      if (status >= 500 || (status === 404 && headers.get("x-njpbs-publication-refresh") === "pending"))
        throw new Error("The page gives no answer");
      // A page that is too busy for this visitor exists.
      if (status < 400 || status === 429) return page;
    }
    return null;
  }
  if ("author" in list) {
    const path = `/authors/${list.author}/`;
    const author = (await readAuthor(path)) as { moved?: string; temporary?: true } | null;
    // A temporary move belongs to a staff page, which answers at its own address.
    if (author) return author.temporary ? path : (author.moved ?? path);
    // An organization has no page. The search finds its name in the bylines.
    const name = archiveOrganization(list.author);
    return name ? `/search/spotlight-archive/?q=${encodeURIComponent(`"${name}"`)}` : null;
  }
  const topic = "topic" in list ? list.topic : await topicOfTag(list.tag);
  return topic && `/njspotlight/topics/${topic}/${isFeed ? "feed/" : ""}`;
}

/**
 * An address of the old NJ Spotlight site that finds no page here leads to the same story, topic or
 * author on this site, and an old staff address leads to Boardwalk. Development only until management approves the move (#1395).
 */
export async function oldLinkResponse(
  request: Request,
  response: Response,
  readers: OldLinkReaders,
): Promise<Response | null> {
  if (response.status !== 404 || !["GET", "HEAD"].includes(request.method)) return null;
  const { pathname, search } = new URL(request.url);
  const headers = new Headers({ ...SECURITY_HEADER_BASELINE, "cache-control": "public, max-age=0, must-revalidate" });
  if (OLD_STAFF_PATH.test(pathname)) {
    // The old query can hold a sign-in token or an address to return to, so it stays behind.
    headers.set("cache-control", "no-store");
    // Boardwalk shows a line about the move on its sign-in screen for this marker.
    headers.set("location", `${readers.boardwalk}/?from=njspotlight`);
    return new Response(null, { status: 302, headers });
  }
  try {
    const path = await newPath(pathname, readers);
    if (!path) return null;
    headers.set("location", `${path}${path.includes("?") ? search.replace("?", "&") : search}`);
    return new Response(null, { status: 301, headers });
  } catch {
    // The page may exist, so a "not found" answer would be wrong.
    headers.set("cache-control", "no-store");
    headers.set("retry-after", "30");
    headers.set("content-type", "text/plain; charset=utf-8");
    const text = request.method === "HEAD" ? null : "This page cannot be shown right now. Please try again later.";
    return withUnavailableReason(new Response(text, { status: 503, headers }), "spotlight-archive-unavailable");
  }
}

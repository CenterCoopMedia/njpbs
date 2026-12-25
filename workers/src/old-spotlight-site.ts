import type { PublicContentEntrypoint } from "../../cms-api/src/index";
import { oldFileKeys } from "../../packages/content-core/src/spotlight-old-files";
import { oldListPath, oldPageStandIn } from "../../packages/content-core/src/spotlight-old-lists";

export interface OldSiteEnv {
  /** The public Worker of this site. It knows the stories, topics, authors and files behind old paths. */
  SITE: Fetcher;
  SITE_ORIGIN: string;
  CMS_API: Pick<Service<typeof PublicContentEntrypoint>, "getSpotlightStoryWithOldNumber">;
}

const FEED = /^\/(?:feed(?:\/(?:rss2?|atom|rdf))?|rss2?|atom)\/?$/;
const SITEMAP = /^\/[\w-]*sitemap[\w-]*\.xml$/;
/** What the programs of WordPress and its pages asked for in the background. */
const SYSTEM =
  /^\/(?:wp-(?:json|includes|content(?!\/uploads\/)|cron\.php|admin\/admin-(?:ajax|post)\.php)|xmlrpc\.php)/;
/** The query of a sign-in address can hold a token. */
const STAFF = /^\/wp-(?:admin|login\.php)/;
/** An old path leads to its new address in one or two steps on this site. */
const STEPS = 4;

/** The paths on this site that can take the readers of an old address, the best one first. */
async function candidates({ pathname, searchParams }: URL, env: OldSiteEnv): Promise<string[]> {
  const number = searchParams.get("p") ?? "";
  if (/^[1-9]\d{0,9}$/.test(number)) {
    const slug = await env.CMS_API.getSpotlightStoryWithOldNumber(Number(number));
    return slug ? [`/njspotlight/${slug}/`] : [];
  }
  if (FEED.test(pathname) || (pathname === "/" && searchParams.has("feed"))) return ["/njspotlight/feed/"];
  if (SITEMAP.test(pathname)) return ["/njspotlight/sitemap.xml"];
  if (pathname === "/") return [searchParams.has("s") ? "/search/spotlight-archive/" : "/njspotlight/"];
  // This site has pages of its own at some of these addresses, so the old meaning comes first.
  const list = oldListPath(pathname);
  if (list && "topic" in list) return [`/njspotlight/topics/${list.topic}/`];
  if (list && "page" in list) return [list.page, oldPageStandIn(list.page)];
  return [
    pathname.endsWith("/") || /\.\w+$/.test(pathname) || oldFileKeys(pathname).length ? pathname : `${pathname}/`,
  ];
}

/** The last address that this site sends the readers of a path to, or null when it shows no page there. */
async function finalAddress(path: string, request: Request, env: OldSiteEnv) {
  // This site counts some reads for each visitor.
  const visitor = request.headers.get("cf-connecting-ip");
  const headers = new Headers(visitor ? { "cf-connecting-ip": visitor } : undefined);
  let url = new URL(path, env.SITE_ORIGIN);
  let permanent = true;
  for (let step = 0; step < STEPS; step++) {
    const answer = await env.SITE.fetch(new Request(url, { method: "HEAD", headers, redirect: "manual" }));
    // The site can be unsure, or this visitor asked too often. Then the page can exist or not.
    const unsure = answer.headers.get("x-njpbs-publication-refresh") === "pending" || answer.status === 429;
    if (answer.status < 300 || answer.status === 429) return { url, permanent: permanent && !unsure };
    // No other page can take the place of this one for good.
    if (answer.status >= 500 || unsure) throw new Error("The page gives no answer");
    const location = answer.headers.get("location");
    if (answer.status >= 400 || !location) return null;
    permanent &&= answer.status === 301 || answer.status === 308;
    url = new URL(location, url);
    // A file is on the media host, and Boardwalk has a host of its own.
    if (url.origin !== env.SITE_ORIGIN) return { url, permanent };
  }
  return null;
}

const sendTo = (url: URL, permanent: boolean) =>
  new Response(null, {
    status: permanent ? 301 : 302,
    headers: { location: url.href, "cache-control": permanent ? "public, max-age=3600" : "no-store" },
  });

/**
 * Answers for the hosts of the old NJ Spotlight site after the move (#1406). Each old address leads to
 * its page on this site in one step. An address without a page, or one that gets no answer now, leads for
 * the moment to the same path on this site, which tells the reader what happened.
 */
export default {
  async fetch(request: Request, env: OldSiteEnv): Promise<Response> {
    const url = new URL(request.url);
    // One slash at the start, so that no path can name another host or pass the rules below.
    url.pathname = url.pathname.replace(/^\/+/, "/");
    const asked = new URL(url);
    if (!["GET", "HEAD"].includes(request.method))
      return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
    // Search engines must be able to read each redirect.
    if (url.pathname === "/robots.txt")
      return new Response("User-agent: *\nAllow: /\n", { headers: { "content-type": "text/plain; charset=utf-8" } });
    if (SYSTEM.test(url.pathname))
      return new Response(null, { status: 410, headers: { "cache-control": "public, max-age=3600" } });

    const search = url.searchParams.get("s");
    // The old numbers of stories and searches mean nothing here. Other parameters, such as campaign names, stay.
    for (const name of ["p", "s", "feed", "post_type", "paged"]) url.searchParams.delete(name);
    const staff = STAFF.test(url.pathname);
    const complete = (target: URL) => {
      // The address of a file on the media host takes no parameters.
      if (staff || target.origin !== env.SITE_ORIGIN) return target;
      for (const [name, value] of url.searchParams) target.searchParams.append(name, value);
      if (search && target.pathname === "/search/spotlight-archive/") target.searchParams.set("q", search);
      return target;
    };
    // The old home page is the section page here.
    const same = new URL(env.SITE_ORIGIN);
    same.pathname = url.pathname.replace(/^\/$/, "/njspotlight/");
    try {
      for (const path of await candidates(asked, env)) {
        const found = await finalAddress(path, request, env);
        if (found) return sendTo(complete(found.url), found.permanent);
      }
    } catch {
      // The site or the story database gives no answer.
    }
    return sendTo(complete(same), false);
  },
} satisfies ExportedHandler<OldSiteEnv>;

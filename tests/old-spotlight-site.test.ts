import { expect, it, vi } from "vitest";
import oldSite, { type OldSiteEnv } from "../workers/src/old-spotlight-site";
import { oldLinkResponse } from "../workers/src/public-archive-old-links";

const SITE_ORIGIN = "https://site.example.org";
const media = "https://media.example.org/cms-media/rail.jpg";
const pages = new Set([
  "/njspotlight/",
  "/njspotlight/feed/",
  "/njspotlight/sitemap.xml",
  "/njspotlight/rail-road/",
  "/search/spotlight-archive/",
  "/njspotlight/topics/politics/",
  "/njspotlight/topics/water/",
  "/authors/first-person/",
  "/watch/",
  "/contact/",
  "/feed/",
  "/politics/",
]);
const missing = () => new Response("Not found", { status: 404 });

/** The public site with one story, one tag, one author and one photo. */
async function site(request: Request): Promise<Response> {
  const { pathname, origin } = new URL(request.url);
  expect([origin, request.method, request.redirect]).toEqual([SITE_ORIGIN, "HEAD", "manual"]);
  if (pages.has(pathname)) return new Response(null);
  if (pathname === "/wp-login.php")
    return new Response(null, {
      status: 302,
      headers: { location: "https://boardwalk.example.org/?from=njspotlight" },
    });
  const old = await oldLinkResponse(request, missing(), {
    storyAt: async (path) => (path === "/2024/05/rail/" ? "rail-road" : null),
    fileAt: async (path) => (path.endsWith("/rail.jpg") ? media : null),
    topicOfTag: async (tag) => (tag === "water" ? "water" : null),
    readAuthor: async (path) => (path === "/authors/first-person/" ? {} : null),
    readPage: async (path) => (pages.has(path) ? new Response(null) : missing()),
  });
  return old ?? missing();
}
const env = {
  SITE_ORIGIN,
  SITE: { fetch: site },
  CMS_API: { getSpotlightStoryWithOldNumber: async (number: number) => (number === 62 ? "rail-road" : null) },
} as unknown as OldSiteEnv;
const visit = async (path: string, init?: RequestInit, bindings = env) => {
  const { status, headers } = await oldSite.fetch(
    new Request(`https://www.njspotlightnews.org${path}`, init),
    bindings,
  );
  return `${status} ${headers.get("location")?.replace(SITE_ORIGIN, "") ?? ""}`.trim();
};

it("leads each kind of old address to its page in one step", async () => {
  const known = {
    "/": "/njspotlight/",
    "/?utm_source=mail": "/njspotlight/?utm_source=mail",
    "/2024/05/rail": "/njspotlight/rail-road/",
    "/2024/05/rail/?utm_source=mail": "/njspotlight/rail-road/?utm_source=mail",
    "/?p=62": "/njspotlight/rail-road/",
    "/?post_type=njt_video&p=62": "/njspotlight/rail-road/",
    "/news/?p=62": "/njspotlight/rail-road/",
    "/?s=clean+water": "/search/spotlight-archive/?q=clean+water",
    // This site has its own page or feed at these three.
    "/politics/": "/njspotlight/topics/politics/",
    "/feed/": "/njspotlight/feed/",
    "/?feed=rss2": "/njspotlight/feed/",
    "/tag/water/": "/njspotlight/topics/water/",
    "/author/first-person/": "/authors/first-person/",
    "/video/": "/watch/",
    "/about/team/": "/contact/",
    "/sitemap_index.xml": "/njspotlight/sitemap.xml",
    "/wp-content/uploads/sites/123/2024/05/rail.jpg?w=300": media,
  };
  for (const [path, target] of Object.entries(known))
    expect(`${path} ${await visit(path)}`).toBe(`${path} 301 ${target}`);
});

it("leads an address without a page, or without an answer, to the same path for the moment", async () => {
  expect(await visit("/2024/05/unknown/?a=1")).toBe("302 /2024/05/unknown/?a=1");
  expect(await visit("/wp-content/uploads/2024/05/other.jpg")).toBe("302 /wp-content/uploads/2024/05/other.jpg");
  // A story number that nobody knows must not become a lasting address of the section page.
  expect(await visit("/?p=63")).toBe("302 /njspotlight/");
  // No path can name another host.
  expect(await visit("//evil.example/path/")).toBe("302 /evil.example/path/");
  for (const fetch of [
    async () => new Response(null, { status: 503 }),
    async () => Promise.reject(new Error("No answer")),
  ]) {
    const down = { ...env, SITE: { fetch } } as unknown as OldSiteEnv;
    expect(await visit("/2024/05/rail/", undefined, down)).toBe("302 /2024/05/rail/");
  }
  // The section page gives no answer, so the search page must not take its place for good.
  const partly = {
    ...env,
    SITE: {
      fetch: async (request: Request) =>
        new URL(request.url).pathname === "/njspotlight/" ? new Response(null, { status: 503 }) : site(request),
    },
  };
  expect(await visit("/weather/", undefined, partly as unknown as OldSiteEnv)).toBe("302 /weather/");
  const loop = {
    ...env,
    SITE: { fetch: async () => new Response(null, { status: 301, headers: { location: "/a/" } }) },
  };
  expect(await visit("/a/", undefined, loop as unknown as OldSiteEnv)).toBe("302 /a/");
});

it("leads staff to Boardwalk without the old query, and ends the addresses of the WordPress programs", async () => {
  expect(await visit("/wp-login.php?key=secret")).toBe("302 https://boardwalk.example.org/?from=njspotlight");
  expect(await visit("/wp-admin/post.php?key=secret")).toBe("302 /wp-admin/post.php");
  expect(await visit("//wp-admin/post.php?key=secret")).toBe("302 /wp-admin/post.php");
  expect(await visit("//xmlrpc.php")).toBe("410");
  for (const path of [
    "/wp-json/wp/v2/posts",
    "/xmlrpc.php",
    "/wp-includes/a.js",
    "/wp-content/plugins/a.js",
    "/wp-admin/admin-ajax.php",
  ])
    expect(await visit(path)).toBe("410");
  expect(await visit("/2024/05/rail/", { method: "POST" })).toBe("405");
  const robots = await oldSite.fetch(new Request("https://www.njspotlightnews.org/robots.txt"), env);
  expect(await robots.text()).toBe("User-agent: *\nAllow: /\n");
});

it("leads for the moment to a page that is too busy for this visitor", async () => {
  const busy = { ...env, SITE: { fetch: async () => new Response(null, { status: 429 }) } } as unknown as OldSiteEnv;
  expect(await visit("/politics/", undefined, busy)).toBe("302 /njspotlight/topics/politics/");
});

it("leads for the moment to a page that this site is not sure about", async () => {
  const headers = { "x-njpbs-publication-refresh": "pending" };
  const unsure = { ...env, SITE: { fetch: async () => new Response(null, { headers }) } } as unknown as OldSiteEnv;
  expect(await visit("/about/team/", undefined, unsure)).toMatch(/^302 /);
});

it("tells this site which visitor asks", async () => {
  const fetch = vi.fn<(request: Request) => Promise<Response>>(async () => new Response(null));
  await visit("/2024/05/rail/", { headers: { "cf-connecting-ip": "192.0.2.1", cookie: "a=b" } }, {
    ...env,
    SITE: { fetch },
  } as unknown as OldSiteEnv);
  expect([...fetch.mock.calls[0]![0].headers]).toEqual([["cf-connecting-ip", "192.0.2.1"]]);
});

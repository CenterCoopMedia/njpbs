import { describe, expect, it, vi } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { servePublicRequest } from "../workers/src/public-worker";
import { servePublicRssRoutes } from "../workers/src/public-rss-routes";
import { createRssIndex, type RssCatalog } from "../packages/content-core/src/rss-feed-packet";

describe("public RSS delivery", () => {
  it.each(["/rss.xml", "/feed", "/rss"])("redirects %s to the main feed", async path => {
    const fetchAsset = vi.fn();
    const response = await servePublicRequest(new Request(`https://njpbs.org${path}`), {
      fetchAsset, getPublishedPage: vi.fn(),
    });
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("https://njpbs.org/feeds/news.xml");
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it.each(["GET", "HEAD"])("serves RSS from a static fallback on %s", async method => {
    const response = await servePublicRequest(new Request("https://njpbs.org/feeds/news.xml", { method }), {
      fetchAsset: async () => new Response(method === "GET" ? "<rss/>" : null, {
        headers: { "content-type": "application/xml", etag: '"rss-fixture"' },
      }),
      getPublishedPage: vi.fn(),
    });
    expect(response.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
    expect(response.headers.get("etag")).toBe('"rss-fixture"');
    expect(await response.text()).toBe(method === "GET" ? "<rss/>" : "");
  });

  it("uses the published feed catalog for GET and HEAD and drops a removed feed", async () => {
    const row = { kind: "section", label: "Weather", title: "Weather | NJ PBS", summary: "Weather stories.",
      path: "/feeds/weather.xml", page: "/posts/?category=Weather", entries: [0] };
    let feeds = [row];
    let catalogAvailable = true;
    const publish = vi.fn(async (request: Request) => {
      if (new URL(request.url).pathname === row.path) return new Response(null, { status: 404 });
      expect(new URL(request.url).pathname).toBe("/feeds/_catalog.json");
      expect(request.method).toBe("GET");
      if (!catalogAvailable) return new Response(null, { status: 503 });
      return Response.json({ origin: "https://njpbs.org/", feeds, entries: [{
        xml: "<item><title>Storm warning</title></item>", url: "https://njpbs.org/posts/storm/", modifiedAt: "2026-12-16T12:00:00.000Z",
      }] });
    });
    const response = await servePublicRssRoutes(new Request("https://njpbs.org/feeds/weather.xml"), publish);
    expect(response.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
    expect(await response.text()).toContain("Storm warning");
    const head = await servePublicRssRoutes(new Request("https://njpbs.org/feeds/weather.xml", { method: "HEAD" }), publish);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    feeds = [];
    const removed = await servePublicRssRoutes(new Request("https://njpbs.org/feeds/weather.xml"), publish);
    expect(removed.status).toBe(404);
    catalogAvailable = false;
    const unavailable = await servePublicRssRoutes(new Request("https://njpbs.org/feeds/weather.xml"), publish);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("retry-after")).toBe("1");
  });

  it("serves the JSON twin of a derived feed with the same items in the same order", async () => {
    const item = (slug: string) => ({ id: `post:${slug}`, type: "post", url: `https://njpbs.org/posts/${slug}/`, title: slug,
      summary: `${slug} summary`, publishedAt: "2026-12-16T12:00:00.000Z", modifiedAt: "2026-12-16T12:00:00.000Z",
      categories: ["Weather"], tags: [] });
    const entries = ["storm", "flood", "unlisted"].map(slug => ({ url: `https://njpbs.org/posts/${slug}/`,
      modifiedAt: "2026-12-16T12:00:00.000Z", xml: `<item><title>${slug}</title></item>`, item: item(slug) }));
    let catalog: unknown = { origin: "https://njpbs.org/", entries, feeds: [{ kind: "topic", label: "Weather",
      title: "Weather | NJ PBS", summary: "NJ PBS stories about Weather.", path: "/feeds/topics/weather.xml",
      page: "/posts/?tag=Weather", entries: [1, 0] }] };
    const publish = vi.fn(async (request: Request) => {
      expect(new URL(request.url).pathname).toBe("/feeds/_catalog.json");
      return catalog ? Response.json(catalog) : new Response(null, { status: 503 });
    });
    const rss = await servePublicRssRoutes(new Request("https://njpbs.org/feeds/topics/weather.xml"), publish);
    const json = await servePublicRssRoutes(new Request("https://njpbs.org/api/v1/feeds/topics/weather.json"), publish);
    expect(json.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(json.headers.get("cache-control")).toBe("no-cache");
    const feed = await json.json();
    expect(feed).toMatchObject({ apiVersion: 1, kind: "topic", label: "Weather", title: "Weather | NJ PBS",
      description: "NJ PBS stories about Weather.", rssUrl: "https://njpbs.org/feeds/topics/weather.xml",
      selfUrl: "https://njpbs.org/api/v1/feeds/topics/weather.json", pageUrl: "https://njpbs.org/posts/?tag=Weather",
      contentApiUrl: "https://njpbs.org/api/v1/content.json", itemLimit: 50 });
    expect(feed.items).toEqual([item("flood"), item("storm")]);
    expect([...(await rss.text()).matchAll(/<item><title>(\w+)<\/title>/g)].map(match => match[1])).toEqual(["flood", "storm"]);
    const list = await (await servePublicRssRoutes(new Request("https://njpbs.org/api/v1/feeds.json"), publish)).json();
    expect(list.feeds).toEqual([{ kind: "topic", label: "Weather", title: "Weather | NJ PBS",
      jsonUrl: "https://njpbs.org/api/v1/feeds/topics/weather.json", rssUrl: "https://njpbs.org/feeds/topics/weather.xml",
      pageUrl: "https://njpbs.org/posts/?tag=Weather", itemCount: 2 }]);
    const head = await servePublicRssRoutes(new Request("https://njpbs.org/api/v1/feeds/topics/weather.json", { method: "HEAD" }), publish);
    expect([head.status, await head.text()]).toEqual([200, ""]);
    const unknown = await servePublicRssRoutes(new Request("https://njpbs.org/api/v1/feeds/topics/snow.json"), publish);
    expect(unknown.status).toBe(404);
    catalog = null;
    const unavailable = await servePublicRssRoutes(new Request("https://njpbs.org/api/v1/feeds/topics/weather.json"), publish);
    expect([unavailable.status, unavailable.headers.get("retry-after")]).toEqual([503, "1"]);
    const outside = vi.fn(async () => new Response("asset"));
    await servePublicRssRoutes(new Request("https://njpbs.org/api/v1/feeds/../content.json"), outside);
    await servePublicRssRoutes(new Request("https://njpbs.org/api/v1/feeds/Weather.json"), outside);
    expect(outside).toHaveBeenCalledTimes(2);
    expect(outside.mock.calls.map(([request]) => new URL((request as Request).url).pathname))
      .toEqual(["/api/v1/content.json", "/api/v1/feeds/Weather.json"]);
  });

  it("serves the Program renderer bytes and receipt headers intact", async () => {
    const request = new Request("https://njpbs.org/programs/garden-state-weekly/");
    const html = '<head><link rel="alternate" type="application/rss+xml" href="/feeds/programs/garden-state-weekly.xml"></head>';
    const read = vi.fn(async () => new Response(html, {
      headers: { "content-type": "text/html", "cache-control": "no-store", etag: '"program-source"' },
    }));
    const response = await servePublicRssRoutes(request, read);
    expect(read).toHaveBeenCalledExactlyOnceWith(request);
    expect(response.headers.get("etag")).toBe('"program-source"');
    expect(await response.text()).toBe(html);
  });
});

const htmlRewriterBundle = async () => (await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import { servePublicRssRoutes } from "./workers/src/public-rss-routes.ts";
    export default { async fetch(request, env) {
      const reads = [];
      const mode = request.headers.get("x-test-mode");
      const receipt = { "x-njpbs-background-renderer-sha": "a".repeat(40) };
      const response = await servePublicRssRoutes(request, async routed => {
        const { pathname } = new URL(routed.url);
        reads.push(pathname);
        if (pathname === "/feeds/_index.json") {
          if (mode === "published") return new Response(env.INDEX, { headers: receipt });
          if (mode === "assets") return new Response('{"feeds":[]}');
          if (mode === "error") throw new Error("Public authority unavailable");
          return new Response(null, { status: Number(mode) });
        }
        return new Response(env.SHELL, { headers: { "content-type": "text/html", etag: '"static"' } });
      });
      return Response.json({ reads, etag: response.headers.get("etag"), html: await response.text() });
    } };
  ` },
  bundle: true, write: false, format: "esm",
})).outputFiles[0].text;

it("names feeds from the published index and keeps the published page without one", async () => {
  const shell = "<html><head><title>Posts</title></head><body><div data-rss-directory>Earlier feed roster</div></body></html>";
  const entries = [{ url: "https://njpbs.org/posts/storm/", modifiedAt: "2026-12-16T12:00:00.000Z", xml: "<item/>", item: {} }];
  const row = (kind: string, label: string, path: string) => ({ kind, label, path, page: "/posts/", title: `${label} | NJ PBS`, summary: "Stories.", entries: [0] });
  const catalog = { origin: "https://njpbs.org/", entries, feeds: [row("section", "Weather", "/feeds/weather.xml"),
    row("topic", 'Storms & "floods"', "/feeds/topics/storms--1.xml")] } as unknown as RssCatalog;
  const runtime = new Miniflare({ workers: [{ config: {
    name: "rss-index", type: "worker", compatibilityDate: "2026-07-09",
    manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: await htmlRewriterBundle() } } },
    env: { SHELL: { type: "text", value: shell }, INDEX: { type: "text", value: JSON.stringify(createRssIndex(catalog)) } },
  } }] });
  try {
    const list = async (path: string, mode: string) =>
      await (await runtime.dispatchFetch(`https://njpbs.org${path}`, { headers: { "x-test-mode": mode } })).json() as { reads: string[]; etag: string | null; html: string };
    for (const [path, expected] of [["/posts/?category=weather", 'href="/feeds/weather.xml"'],
      [`/posts/?tag=${encodeURIComponent('storms & "floods"')}`, 'title="Storms &amp; &quot;floods&quot; | NJ PBS" href="/feeds/topics/storms--1.xml"'],
      ["/feeds/", '<a href="/feeds/weather.xml">Weather</a>'], ["/posts/?tag=unknown", "<title>Posts</title></head>"]]) {
      const page = path.split("?")[0];
      const published = await list(path, "published");
      expect(published.reads).toEqual([page, "/feeds/_index.json"]);
      expect(published.html).toContain(expected);
      if (page === "/feeds/") {
        expect(published.etag).toBeNull();
        expect(published.html).not.toContain("Earlier feed roster");
      }
      // No published index: missing, refused, unreadable, or only the older copy in the Worker's Assets.
      for (const mode of ["404", "503", "error", "assets"])
        expect(await list(path, mode)).toEqual({ html: shell, etag: '"static"', reads: [page, "/feeds/_index.json"] });
    }
    expect((await list("/posts/", "published")).reads).toEqual(["/posts/"]);
  } finally {
    await runtime.dispose();
  }
});

import { describe, expect, it, vi } from "vitest";
import { servePublicRequest } from "../workers/src/public-worker";
import { servePublicRssRoutes } from "../workers/src/public-rss-routes";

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

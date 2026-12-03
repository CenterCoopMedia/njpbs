import { describe, expect, it, vi } from "vitest";
import { servePublicRequest } from "../workers/src/public-worker";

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
});

import { describe, expect, it } from "vitest";
import {
  CONTENT_READ_CALLS_PER_MINUTE, createContentReadBudget, pluginContentList, publicContentReader,
  type PublicContentPageReader,
} from "../packages/content-core/src/plugin-content";
import type { PluginPermission } from "../packages/content-core/src/plugins";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const post = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `post:${n}`, type: "post", sourceId: `p${n}`, sourceVersion: 3, url: `https://njpbs.org/posts/${n}/`, locale: "en-US",
  title: `Story ${n}`, summary: `Summary ${n}`, contentHtml: `<p>Body ${n}</p>`,
  publishedAt: new Date(NOW - n * 3_600_000).toISOString(), modifiedAt: new Date(NOW - n * 3_600_000).toISOString(),
  authors: [{ name: "Staff Writer" }], categories: [n % 2 ? "Politics" : "Health"], tags: ["nj"], ...extra,
});
const pages = (...items: unknown[][]): PublicContentPageReader => async page => {
  const list = items[page - 1];
  if (!list) throw new Error("404");
  return { apiVersion: 1, page, items: list, nextUrl: page < items.length ? `https://njpbs.org/api/v1/content/${page + 1}.json` : null };
};
const call = (permissions: PluginPermission[], params: unknown, readPage: PublicContentPageReader, budget = createContentReadBudget(() => NOW)) =>
  pluginContentList({ manifest: { id: "election-tracker", permissions }, params, readPage, budget, now: () => NOW });

describe("content.list for plugin screens", () => {
  it("returns only the public fields of published items with content:read", async () => {
    const reply = await call(["content:read", "screens"], { type: "post", category: "Politics", limit: 5 },
      pages(Array.from({ length: 20 }, (_, i) => post(i + 1))));
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.result.items.map(item => item.id)).toEqual(["post:1", "post:3", "post:5", "post:7", "post:9"]);
    expect(Object.keys(reply.result.items[0]).sort()).toEqual(
      ["categories", "id", "modifiedAt", "publishedAt", "summary", "tags", "title", "type", "url"]);
  });

  it("gives nothing and reads nothing without content:read", async () => {
    let reads = 0;
    const reply = await call(["datasets:read", "screens"], {}, async () => { reads += 1; return { items: [post(1)] }; });
    expect(reply).toEqual({ ok: false, error: { code: "forbidden", message: expect.any(String) } });
    expect(reads).toBe(0);
  });

  it("never returns drafts, scheduled, member-only or malformed items, or fields outside the list", async () => {
    const reply = await call(["content:read"], { limit: 20 }, pages([
      post(1, { status: "draft", publishedAt: "not a date" }),
      post(2, { publishedAt: new Date(NOW + 60_000).toISOString() }),
      { ...post(3), type: "program", memberOnly: true },
      { ...post(4), type: "page" },
      post(5, { status: "published", staffNotes: "private", authorEmail: "someone@example.org" }),
    ]));
    expect(reply.ok && reply.result.items.map(item => item.id)).toEqual(["post:5"]);
    expect(JSON.stringify(reply)).not.toMatch(/private|someone@|draft|Body 5/);
  });

  it("walks pages until it has enough and stops at the last page", async () => {
    const reply = await call(["content:read"], { category: "Health", limit: 3 }, pages([post(1), post(2)], [post(3), post(4)], [post(6)]));
    expect(reply.ok && reply.result.items.map(item => item.id)).toEqual(["post:2", "post:4", "post:6"]);
  });

  it("refuses bad params, an unreachable site and calls over the budget", async () => {
    const read = pages([post(1)]);
    for (const params of [{ limit: 21 }, { limit: 0 }, { type: "page" }, { category: "" }, { section: "x" }, []]) {
      const reply = await call(["content:read"], params, read);
      expect(reply.ok || reply.error.code).toBe("invalid");
    }
    const down = await call(["content:read"], {}, async () => { throw new Error("offline"); });
    expect(down.ok || down.error.code).toBe("unavailable");
    const budget = createContentReadBudget(() => NOW);
    for (let i = 0; i < CONTENT_READ_CALLS_PER_MINUTE; i += 1) expect((await call(["content:read"], {}, read, budget)).ok).toBe(true);
    const limited = await call(["content:read"], {}, read, budget);
    expect(limited.ok || limited.error.code).toBe("rate-limited");
  });

  it("reads the public content API on the public site without credentials", async () => {
    const seen: Array<[string, RequestInit | undefined]> = [];
    const fake = (async (url: URL, init?: RequestInit) => {
      seen.push([url.toString(), init]);
      return new Response(JSON.stringify({ items: [] }));
    }) as typeof fetch;
    await publicContentReader("https://njpbs.org", fake)(2);
    expect(seen).toEqual([["https://njpbs.org/api/v1/content/2.json", { credentials: "omit" }]]);
  });
});

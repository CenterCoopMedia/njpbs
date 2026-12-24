import { describe, expect, it, vi } from "vitest";
import { pageLinksHtml, shownPages } from "../packages/content-core/src/page-links";
import { postIndexView } from "../packages/content-core/src/posts-index-view";
import { postsPageHtml, servePostsPage } from "../workers/src/public-posts-pages";

const card = (n: number, category = n % 2 ? "News" : "Arts &amp; Culture") =>
  `<li class="post" data-post-index-item data-post-categories="[&quot;${category}&quot;]" data-post-tags="[&#34;Tag ${n}&#34;]" data-post-credits="[&#34;Sam O&#39;Neil&#34;]"><a href="/post-${n}/">Post ${n}</a><img loading="${n < 3 ? "eager" : "lazy"}"></li>`;
const list = (total: number) => `<html><head><title>Posts — NJ PBS</title><link rel="canonical" href="https://njpbs.org/posts/"><meta property="og:title" content="Posts — NJ PBS"><meta property="og:url" content="https://njpbs.org/posts/"></head><body><section class="post-index" data-post-index data-archive-layout="{}"><script>1</script><section data-posts-browse><a>Browse</a></section><details data-post-index-section="bylines"><a>Bylines</a></details><p data-post-index-count>${total} Posts</p><ol class="posts">${Array.from({ length: total }, (_, index) => card(index + 1)).join("")}</ol></section><footer>End</footer></body></html>`;
const shown = (html: string) => [...html.matchAll(/href="\/post-(\d+)\/"/g)].map(([, n]) => Number(n));
const html = (total: number, address: string, page?: number) => {
  const view = postIndexView(new URL(address, "https://example.org").searchParams);
  const result = postsPageHtml(list(total), { ...view, page: page ?? view.page });
  if (!result || result === "missing") throw new Error(`no page: ${result}`);
  return result.html;
};
const serve = async (path: string, init: RequestInit = {}, total = 85) => {
  const read = vi.fn(async (request: Request) =>
    new URL(request.url).pathname === "/posts/"
      ? new Response(request.method === "HEAD" ? null : list(total), { headers: { "content-type": "text/html; charset=utf-8", etag: '"list"', "x-njpbs-html-sha256": "a".repeat(64), "cache-control": "public, max-age=15" } })
      : new Response("Not found", { status: 404 }));
  return { read, response: await servePostsPage(new Request(`https://example.org${path}`, init), read) };
};

describe("one page of the Post list", () => {
  it("shows 40 Posts, the total and the place in the list", () => {
    const first = html(85, "/posts/");
    expect(shown(first)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
    expect(first).toContain("<p data-post-index-count>1–40 of 85 Posts</p>");
    expect(first).toContain("data-post-index data-post-index-counted");
    expect(first).toContain("Browse</a>");
    expect(first).toContain('rel="next" href="/posts/page/2/">Older Posts</a>');
    expect(first).not.toContain('rel="prev"');
    expect(first).toContain('rel="canonical" href="https://njpbs.org/posts/"');
    const last = html(85, "/posts/", 3);
    expect(shown(last)).toEqual([81, 82, 83, 84, 85]);
    expect(last).toContain("81–85 of 85 Posts");
    expect(last).not.toContain('rel="next"');
    expect(last.endsWith("</section><footer>End</footer></body></html>")).toBe(true);
  });

  it("gives page 2 its own title and address, without the browse panels", () => {
    const second = html(85, "/posts/", 2);
    expect(second).toContain("<title>Posts, page 2 — NJ PBS</title>");
    expect(second).toContain('property="og:title" content="Posts, page 2 — NJ PBS"');
    expect(second).toContain('rel="canonical" href="https://njpbs.org/posts/page/2/"');
    expect(second).toContain('property="og:url" content="https://njpbs.org/posts/page/2/"');
    expect(second).toContain('rel="prev" href="/posts/">Newer Posts</a>');
    expect(second).not.toMatch(/Browse<|Bylines</);
    expect(second.match(/loading="eager"/g)).toHaveLength(2);
  });

  it("pages a category, tag or byline and keeps the address of the whole list", () => {
    const second = html(170, "/posts/?category=arts+%26+culture&page=2");
    expect(shown(second)).toEqual(Array.from({ length: 40 }, (_, index) => 82 + index * 2));
    expect(second).toContain("41–80 of 85 Posts");
    expect(second).toContain('href="/posts/?category=arts+%26+culture&amp;page=3"');
    expect(second).toContain('rel="prev" href="/posts/?category=arts+%26+culture"');
    expect(second).toContain('rel="canonical" href="https://njpbs.org/posts/"');
    const tag = html(85, "/posts/?tag=TAG%207");
    expect(shown(tag)).toEqual([7]);
    expect(tag).toContain(">1 Post</p>");
    expect(tag).not.toContain("page-links");
    expect(html(85, "/posts/?by=Sam%20O'Neil")).toContain("1–40 of 85 Posts");
    const none = html(85, "/posts/?category=None");
    expect(shown(none)).toEqual([]);
    expect(none).toContain(">0 Posts</p>");
  });

  it("leaves a short list, and a list in another form, whole", () => {
    expect(postsPageHtml(list(40), { page: 1 })).toBeNull();
    expect(postsPageHtml(list(85).replace("data-post-index-count", ""), { page: 1 })).toBeNull();
    expect(postsPageHtml(list(40), { page: 2 })).toBe("missing");
    expect(postsPageHtml(list(0), { page: 2 })).toBe("missing");
  });
});

describe("the addresses of the Post list", () => {
  it("reads the complete list for each page and drops its checksum", async () => {
    const { read, response } = await serve("/posts/page/2/?from=mail", { headers: { "if-none-match": '"list"', cookie: "a=b" } });
    const inner = read.mock.calls[0][0];
    expect(inner.url).toBe("https://example.org/posts/");
    expect(inner.headers.get("if-none-match")).toBeNull();
    expect(inner.headers.get("cookie")).toBe("a=b");
    expect(response.headers.get("etag")).toBeNull();
    expect(response.headers.get("x-njpbs-html-sha256")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("public, max-age=15");
    expect(shown(await response.text())[0]).toBe(41);
  });

  it("answers page 1, a page past the end and other addresses", async () => {
    const one = await serve("/posts/page/1/");
    expect([one.response.status, one.response.headers.get("location")]).toEqual([301, "https://example.org/posts/"]);
    expect((await serve("/posts/page/1/?category=News")).response.headers.get("location")).toBe("https://example.org/posts/?category=News");
    const past = await serve("/posts/page/4/");
    expect(past.response.status).toBe(404);
    expect(past.read.mock.lastCall![0].url).toBe("https://example.org/posts/page/4/");
    expect((await serve("/posts/?tag=Tag+1&page=2")).response.status).toBe(404);
    for (const path of ["/posts/page/02/", "/posts/page/two/", "/posts/one-post/", "/about/"]) {
      const { read } = await serve(path);
      expect(read.mock.calls.map(([request]) => request.url), path).toEqual([`https://example.org${path}`]);
    }
  });

  it("gives a release proof the answer of the publisher, and a HEAD the headers of its page", async () => {
    const proof = await serve("/posts/?cms-code=abc");
    expect(await proof.response.text()).toBe(list(85));
    expect(proof.response.headers.get("etag")).toBe('"list"');
    expect(proof.response.headers.get("x-njpbs-html-sha256")).toBe("a".repeat(64));
    for (const path of ["/posts/", "/posts/page/2/"]) {
      const { response } = await serve(path, { method: "HEAD" });
      expect([response.status, await response.text(), response.headers.get("etag")]).toEqual([200, "", null]);
    }
    expect((await serve("/posts/page/9/", { method: "HEAD" })).response.status).toBe(404);
  });

  it("passes an error of the list to the reader", async () => {
    const response = await servePostsPage(new Request("https://example.org/posts/page/2/"), async () => new Response("later", { status: 503 }));
    expect([response.status, await response.text()]).toEqual([503, "later"]);
  });
});

it("links the first page, the last page and the pages next to this one", () => {
  expect(shownPages(5, 9)).toEqual([1, 4, 5, 6, 9]);
  const nav = pageLinksHtml({ page: 5, pages: 9, href: (page) => `/p/${page}/`, previous: "Newer", next: "Older" });
  expect(nav.match(/page-links__gap/g)).toHaveLength(2);
  expect(nav).toContain('aria-current="page" href="/p/5/"');
  expect(pageLinksHtml({ page: 1, pages: 1125, href: String, previous: "", next: "" })).toContain("1,125</a>");
  expect(pageLinksHtml({ page: 1, pages: 1, href: String, previous: "", next: "" })).toBe("");
});

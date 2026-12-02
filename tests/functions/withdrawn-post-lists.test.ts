import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { publicationTarget } from "../../functions/lib/publication-target";
import { createTransitionalPostReadWorker } from "../../workers/src/transitional-post-read-worker";

const production = publicationTarget("production");
const rendererSha = "a".repeat(40);
const aclu = "aclu-sues-over-inhumane-conditions-at-delaney-hall";
const gas = "nj-to-ring-in-the-new-year-with-a-small-cut-in-the-state-gas-tax";
// Extracts of the live lists of Dec. 2, 2026: the first three Posts of each.
const saved = (name: string) => readFileSync(new URL(`../fixtures/public-lists/${name}`, import.meta.url), "utf8");
const json = JSON.stringify({ apiVersion: 1, items: [{ url: `https://njpbs.org/posts/${aclu}/`, title: "Story" }] });

function list(copy: BodyInit, options: { slugs?: string[]; absent?: () => Promise<boolean>; catalog?: () => Promise<Set<string>>; target?: typeof production } = {}) {
  const target = options.target ?? production;
  const asked: string[] = [];
  const worker = createTransitionalPostReadWorker({ target, rendererSha, rendererReady: true, waitUntil() {}, authorityScope: {},
    render: async () => "", cache: { async match() { return undefined; }, async put() {} },
    readWithdrawal: async () => null,
    readWithdrawnSlugs: options.catalog ?? (async () => new Set(options.slugs ?? [])),
    readAbsence: async path => { asked.push(path); return (options.absent ?? (async () => true))(); },
    // The list reader refuses a list from before the removal.
    getDecision: async () => ({ kind: "background", status: 503, bytes: "", headers: {} }),
    fetchAsset: async () => new Response(copy, { headers: { etag: '"release"' } }) } as never);
  return { asked, read: async (path: string, init?: RequestInit) => (await worker.fetch(new Request(`${target.origin}${path}`, init)))! };
}

describe("a release-time list copy after an unpublish", () => {
  it.each([
    ["/posts/", "posts.html", gas, aclu],
    ["/authors/john-reitmeyer/", "author.html", gas, "njs-pension-portfolio-nvidia-and-other-big-tech"],
    ["/feeds/news.xml", "feed.xml", aclu, "supreme-court-gun-case-giving-tuesday"],
    ["/sitemap-0.xml", "sitemap.xml", aclu, "500m-newark-school-lease"],
  ])("removes only the withdrawn Post from %s", async (path, file, withdrawn, kept) => {
    const copy = saved(file);
    expect(copy).toContain(`/posts/${withdrawn}/`);
    const { read, asked } = list(copy, { slugs: [withdrawn, "never-listed"] });
    const response = await read(path, { headers: { "if-none-match": '"release"' } });
    const body = await response.text();
    expect([response.status, response.headers.get("etag"), response.headers.get("cache-control")]).toEqual([200, null, "no-store"]);
    expect(body).not.toContain(withdrawn);
    expect(body).toContain(`/posts/${kept}/`);
    expect(asked).toEqual([`/posts/${withdrawn}/`]);
    const removed = copy.length - body.length;
    expect(removed).toBeGreaterThan(0);
    expect(removed).toBeLessThan(copy.length * 0.7);
  });

  it.each([
    ["/api/v1/content/1.json", json],
    ["/search/meaning-index.json", json],
    ["/pagefind/fragment/en_1.pf_fragment", gzipSync(`pagefind_dcd${json}`)],
    ["/posts/", `<p><a href="/posts/${aclu}/">Story</a></p>`],
  ])("refuses %s when it names the withdrawn Post outside a removable entry", async (path, copy) => {
    const refused = await list(copy as BodyInit, { slugs: [aclu] }).read(path);
    expect([refused.status, refused.headers.get("cache-control"), refused.headers.get("x-njpbs-unavailable-reason")])
      .toEqual([503, "no-store", "list-names-withdrawn-post"]);
    expect((await list(copy as BodyInit, { slugs: [aclu] }).read(path, { method: "HEAD" })).status).toBe(503);
    const served = await list(copy as BodyInit, { slugs: [gas] }).read(path);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(Buffer.from(copy as never));
  });

  it("keeps a published story that links to the withdrawn one, and the other language of the withdrawn story", async () => {
    const link = `<content:encoded><![CDATA[<a href="https://njpbs.org/posts/${aclu}/">Earlier story</a>`;
    const feed = saved("feed.xml").replace("<content:encoded><![CDATA[", () => link);
    const items = (text: string) => text.match(/<item>/g)!.length;
    const body = await (await list(feed, { slugs: [aclu] }).read("/feeds/news.xml")).text();
    expect(items(body)).toBe(items(feed) - 1);
    expect(body).toContain("Earlier story");
    const api = JSON.stringify({ items: [{ url: "https://njpbs.org/posts/other/", contentHtml: `<a href="/posts/${aclu}/">Earlier</a>` }] });
    expect((await list(api, { slugs: [aclu] }).read("/api/v1/content/1.json")).status).toBe(200);

    // A custom link to another site does not name this site's Post.
    const card = `<ol><li><article class="post-card"><a href="https://example.org/posts/${aclu}/">Partner story</a></article></li></ol>`;
    for (const path of ["/posts/", "/authors/reporter/"]) expect(await (await list(card, { slugs: [aclu] }).read(path)).text()).toBe(card);
    const partner = JSON.stringify({ items: [{ url: `https://example.org/posts/${aclu}/` }] });
    expect((await list(partner, { slugs: [aclu] }).read("/api/v1/content/1.json")).status).toBe(200);

    const url = (path: string, other: string) => `<url><loc>https://njpbs.org${path}</loc><xhtml:link rel="alternate" hreflang="es" href="https://njpbs.org${other}"/></url>`;
    const sitemap = `<urlset>${url("/posts/story/", "/es/posts/story/")}${url("/es/posts/story/", "/posts/story/")}</urlset>`;
    const { read, asked } = list(sitemap, { slugs: ["story"] });
    expect(await (await read("/sitemap-0.xml")).text()).toBe(`<urlset><url><loc>https://njpbs.org/es/posts/story/</loc></url></urlset>`);
    expect(asked).toEqual(["/posts/story/"]);
    const spanish = list(sitemap, { slugs: ["es/story"] });
    expect(await (await spanish.read("/sitemap-0.xml")).text()).toBe(`<urlset><url><loc>https://njpbs.org/posts/story/</loc></url></urlset>`);
    expect(spanish.asked).toEqual(["/es/posts/story/"]);
  });

  it.each([["/feeds/news.xml", "feed.xml"], ["/sitemap-0.xml", "sitemap.xml"]])("finds the public address in a development copy of %s", async (path, file) => {
    const body = await (await list(saved(file), { slugs: [aclu], target: publicationTarget("development") }).read(path)).text();
    expect(body).not.toContain(aclu);
    expect(body).toContain("https://njpbs.org/posts/");
  });

  it.each(["/pagefind/pagefind.js", "/pagefind/wasm.en.pagefind", "/sitemap-index.xml"])("serves %s when the catalog is unreadable", async path => {
    const served = await list("asset", { catalog: async () => { throw new Error("R2 outage"); } }).read(path);
    expect([served.status, await served.text()]).toEqual([200, "asset"]);
  });

  it("keeps a republished Post, and keeps the removal when the owner or the catalog is unreadable", async () => {
    const copy = saved("posts.html");
    expect(await (await list(copy, { slugs: [aclu], absent: async () => false }).read("/posts/")).text()).toBe(copy);
    expect(await (await list(copy, { slugs: [aclu], absent: async () => { throw new Error("CMS outage"); } }).read("/posts/")).text())
      .not.toContain(aclu);
    const unknown = await list(copy, { catalog: async () => { throw new Error("R2 outage"); } }).read("/posts/");
    expect([unknown.status, unknown.headers.get("x-njpbs-unavailable-reason")]).toEqual([503, "list-withdrawal-unknown"]);
  });
});

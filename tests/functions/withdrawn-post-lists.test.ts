// Functions test group: unit
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { publicationTarget } from "../../functions/lib/publication-target";
import { createTransitionalPostReadWorker } from "../../workers/src/transitional-post-read-worker";
import type { NoBuildPostReadOptions, NoBuildPostReply } from "../../cms-api/src/index";
import type { WithdrawnSlugs } from "../../workers/src/durable-post-withdrawals";
import { extractPassages } from "../../site/src/search/passages";

const production = publicationTarget("production");
const rendererSha = "a".repeat(40);
const aclu = "aclu-sues-over-inhumane-conditions-at-delaney-hall";
const gas = "nj-to-ring-in-the-new-year-with-a-small-cut-in-the-state-gas-tax";
// Extracts of the live lists of Dec. 2, 2026: the first three Posts of each.
const saved = (name: string) => readFileSync(new URL(`../fixtures/public-lists/${name}`, import.meta.url), "utf8");
const json = JSON.stringify({ apiVersion: 1, items: [{ url: `https://njpbs.org/posts/${aclu}/`, title: "Story" }] });

/** A Pagefind result file, as the search build writes it. */
const resultFile = (url: string, source: string | null = url) => gzipSync(`pagefind_dcd${JSON.stringify({
  url, content: "Story words", word_count: 2, filters: {}, meta: { title: "Story", ...(source ? { source } : {}) }, anchors: [] })}`);
async function resultOf(response: Response) {
  const text = await response.text();
  expect(text.startsWith("pagefind_dcd")).toBe(true);
  const { url, content, meta } = JSON.parse(text.slice(12));
  return { url, content, meta };
}

function list(copy: BodyInit, options: {
  slugs?: string[]; absent?: (path: string) => Promise<boolean>; catalog?: () => Promise<WithdrawnSlugs>;
  target?: typeof production; reply?: NoBuildPostReply | (() => NoBuildPostReply); purge?: boolean; assetStatus?: number;
  now?: () => number; retained?: NoBuildPostReply;
} = {}) {
  const target = options.target ?? production;
  const asked: string[] = [];
  const requests: (NoBuildPostReadOptions | undefined)[] = [];
  let assetReads = 0;
  const cached = new Map<string, Response>();
  const worker = createTransitionalPostReadWorker({ target, rendererSha, rendererReady: true, waitUntil() {}, authorityScope: {}, now: options.now,
    render: async () => "", recordRendererReady: true, cache: {
      async match(request: Request) { return cached.get(request.url)?.clone(); },
      async put(request: Request, response: Response) {
        if (!options.purge) cached.set(request.url, response.clone());
      },
    },
    readWithdrawal: async () => null,
    readWithdrawnSlugs: options.catalog ?? (async () => ({ withdrawalRevision: 0, postSlugsById: new Map(), slugs: new Set(options.slugs ?? []) })),
    readAbsence: async path => { asked.push(path); return options.absent ? options.absent(path) : !path.startsWith("/authors/"); },
    getDecision: async (_path: string, _method: string, parameters?: NoBuildPostReadOptions) => {
      requests.push(parameters);
      if (parameters && "retainedAggregate" in parameters) return options.retained ?? { kind: "pass" };
      return (typeof options.reply === "function" ? options.reply() : options.reply) ??
        { kind: "background", status: 503, bytes: "", headers: {} };
    },
    fetchAsset: async (request: Request) => {
      if (new URL(request.url).pathname === "/404/") return new Response("Page not found", { headers: { "content-type": "text/html" } });
      assetReads++;
      return new Response(request.method === "HEAD" ? null : copy, { status: options.assetStatus, headers: { etag: '"release"' } });
    } } as never);
  return { asked, requests, assetReads: () => assetReads, purge: () => cached.clear(),
    read: async (path: string, init?: RequestInit) => (await worker.fetch(new Request(`${target.origin}${path}`, init)))! };
}

it.each(["/sitemap-0.xml", "/sitemap-index.xml", "/posts/", "/feeds/news.xml", "/api/v1/content.json",
  "/programs/njpbs-news/", "/search/meaning-index.json"])("serves the last qualified copy of %s across an undeclared withdrawal", async path => {
  const priorCopy = "Last qualified aggregate";
  const ready = (body: string): NoBuildPostReply => ({ kind: "background", status: 200, bytes: Buffer.from(body).toString("base64"), headers: {
    "x-njpbs-background-renderer-sha": rendererSha, "x-njpbs-admission-revision": "1",
  } });
  let reply = ready(priorCopy);
  const worker = list("Code release copy", { reply: () => reply, retained: ready(priorCopy),
    // The content record confirms that the Program itself is public.
    absent: async () => false,
    catalog: async () => { throw new Error("Withdrawal catalog unavailable"); } });
  expect(await (await worker.read(path)).text()).toBe(priorCopy);

  // The origin's receipt covers revision 88; the declarations for 90 and 91
  // cannot cover missing revision 89.
  reply = { kind: "background", status: 503, bytes: "", headers: { "x-njpbs-unavailable-reason": "background-withdrawal-unverified" } };
  worker.purge();
  const response = await worker.read(path);
  const head = await worker.read(path, { method: "HEAD" });
  expect([response.status, head.status, await head.text()]).toEqual([200, 200, ""]);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-njpbs-publication-refresh")).toBe("pending");
  expect(await response.text()).toBe(priorCopy);
  expect(worker.requests).toContainEqual({ retainedAggregate: true, withdrawnAddresses: true, withdrawnRecords: true, withdrawnLinks: true,
    ...(path === "/search/meaning-index.json" ? { meaningWithdrawalSources: true } : {}) });
  expect(worker.assetReads()).toBe(0);

  reply = ready("Replacement receipt");
  worker.purge();
  const replacement = await worker.read(path);
  expect(replacement.headers.get("x-njpbs-publication-refresh")).toBeNull();
  expect(await replacement.text()).toBe("Replacement receipt");
});

describe("an older copy of an author page", () => {
  const page = (bytes: string, status = 200): NoBuildPostReply => ({ kind: "background", status, bytes: Buffer.from(bytes).toString("base64"),
    headers: status === 200 ? { "x-njpbs-background-renderer-sha": rendererSha, "x-njpbs-admission-revision": "1" }
      : { "x-njpbs-unavailable-reason": "background-withdrawal-unverified" } });
  const blocked = page("", 503);
  const read = async (worker: ReturnType<typeof list>, method = "GET") => {
    const response = await worker.read("/authors/reporter/", { method });
    return [response.status, await response.text()];
  };

  it.each([["kept", page("Kept profile")], ["release", undefined]])(
    "answers 404 in place of the %s copy when the profile is unpublished", async (_name, retained) => {
    const worker = list("Release profile", { reply: blocked, retained, absent: async () => true });
    expect(await read(worker)).toEqual([404, "Page not found"]);
    expect(await read(worker, "HEAD")).toEqual([404, ""]);
    expect(worker.asked).toEqual(["/authors/reporter/", "/authors/reporter/"]);
    expect((await worker.read("/authors/reporter/")).headers.get("cache-control")).toBe("no-store");
  });

  it("answers 404 when the CMS gives no page and only the release copy is left", async () => {
    expect(await read(list("Release profile", { absent: async () => true }))).toEqual([404, "Page not found"]);
  });

  it("keeps the copy of a published profile, and the copy that is left when nobody can read the profile", async () => {
    for (const absent of [async () => false, async () => { throw new Error("Authority unavailable"); }])
      expect(await read(list("Release profile", { reply: blocked, retained: page("Kept profile"), absent }))).toEqual([200, "Kept profile"]);
  });

  it("does not read the profile for a page that the CMS prepared", async () => {
    const worker = list("Release profile", { reply: page("Prepared profile"), absent: async () => true });
    expect(await read(worker)).toEqual([200, "Prepared profile"]);
    expect(worker.asked).toEqual([]);
  });
});

describe("withdrawal coverage for the last verified background list", () => {
  const covered = (withdrawalRevision = 2) => ({ withdrawalRevision, postSlugsById: new Map([["withdrawn-a", aclu]]), slugs: new Set([aclu]) });
  const body = saved("posts.html") + '<li><article><a href="/posts/newer-story/">New story</a></article></li>' +
    '<section class="posts-browse" data-posts-browse><a href="#posts-topic-news"><img src="/withdrawn-cover.jpg"></a></section>';
  const reply: NoBuildPostReply = { kind: "background", status: 200, bytes: Buffer.from(body).toString("base64"), headers: {
    "x-njpbs-background-withdrawal-revision": "2", "x-njpbs-background-renderer-sha": rendererSha,
    "x-njpbs-admission-revision": "1",
  } };

  it("fences a card with a custom link because the catalog cannot identify its Post", async () => {
    const bytes = Buffer.from('<li><article><a href="https://example.org/story">Partner story</a></article></li>').toString("base64");
    const worker = list("release copy", { reply: { ...reply, bytes }, catalog: async () => covered() });
    expect(await (await worker.read("/posts/")).text()).toBe("release copy");
    expect(worker.assetReads()).toBe(1);
  });

  it.each([1, 2])("prefers the filtered list when the catalog covers revision %i", async revision => {
    const worker = list("release copy", { reply, catalog: async () => covered(revision) });
    const get = await worker.read("/posts/");
    const head = await worker.read("/posts/", { method: "HEAD" });
    expect([get.status, head.status, await head.text()]).toEqual([200, 200, ""]);
    if (revision === 2) {
      const served = await get.text();
      expect(served).toContain("/posts/newer-story/");
      expect(served).not.toContain(aclu);
      expect(served).not.toContain("withdrawn-cover.jpg");
    } else expect(await get.text()).toBe("release copy");
    expect(worker.requests).toContainEqual({ withdrawalCatalog: true, withdrawnAddresses: true, withdrawnRecords: true, withdrawnLinks: true });
    expect(worker.assetReads()).toBe(revision < 2 ? 2 : 0);
  });

  const outside = "https://example.org/story?a=1&b=2";
  const anchor = `<a class="cms-link" href="${outside.replaceAll("&", "&amp;")}" target="_blank" rel="noopener noreferrer">Partner story<span class="sr-only"> (opens in new tab)</span></a>`;
  const other = '<a href="https://example.org/story?a=1&amp;b=23">Other story</a>';
  const linkReply = (copy: string): NoBuildPostReply => ({ ...reply, bytes: Buffer.from(copy).toString("base64"),
    withdrawn: { revision: 2, posts: [], pages: [], links: [outside] } } as NoBuildPostReply);
  const customPost = '<li><article><a href="https://example.org/custom-post">Post with a custom link</a></article></li>';
  const browse = '<section class="posts-browse" data-posts-browse><a href="#posts-topic-news">News</a></section>';
  const article = (link: string) => JSON.stringify({ items: [{ type: "post", id: "urn:njpbs:content:post:live-b",
    url: outside, contentHtml: `<p>Read ${link} and ${other}.</p>` }] });
  const rss = (link: string) => `<rss><channel><item><link>https://njpbs.org/posts/newer-story/</link>` +
    `<guid isPermaLink="false">urn:njpbs:content:post:live-b</guid><content:encoded><![CDATA[<p>Read ${link}</p>]]></content:encoded></item></channel></rss>`;
  it.each([
    ["/posts/", `<nav><ul><li class="menu"> ${anchor}</li><li>${other}</li></ul></nav>${customPost}${browse}`,
      `<nav><ul><li>${other}</li></ul></nav>${customPost}${browse}`],
    ["/programs/kept/", `<main><p>Read ${anchor}.</p>${other}</main>`, `<main><p>Read Partner story.</p>${other}</main>`],
    ["/feeds/news.xml", rss(anchor), rss("Partner story")],
    ["/api/v1/content/1.json", article(anchor), article("Partner story")],
  ])("removes only the links to a withdrawn custom-link Page from %s", async (path, copy, expected) => {
    const worker = list("release copy", { reply: linkReply(copy) });
    const response = await worker.read(path);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(expected);
    expect(worker.assetReads()).toBe(0);
    const unchanged = list("release copy", { reply: linkReply(expected) });
    expect(await (await unchanged.read(path)).text()).toBe(expected);
  });

  it("still drops Post tiles and an unnamed card when a Post is withdrawn with the custom-link Page", async () => {
    const withPost = (copy: string) => ({ ...linkReply(copy), withdrawn: { revision: 2,
      posts: [{ postId: "withdrawn-a", slugs: [aclu] }], pages: [], links: [outside] } } as NoBuildPostReply);
    const kept = '<li><article><a href="/posts/newer-story/">New story</a></article></li>';
    const gone = `<li><article><a href="/posts/${aclu}/">Gone</a></article></li>`;
    const worker = list("release copy", { reply: withPost(gone + kept + browse + `<p>${anchor}</p>`) });
    expect(await (await worker.read("/posts/")).text()).toBe(`${kept}<p>Partner story</p>`);
    const unnamed = list("release copy", { reply: withPost(customPost + kept) });
    expect(await (await unnamed.read("/posts/")).text()).toBe("release copy");
  });

  it("refuses a declaration with an invalid outside address", async () => {
    const worker = list("release copy", { reply: { ...linkReply(anchor), withdrawn: { revision: 2, posts: [], pages: [], links: ["javascript:x"] } } as NoBuildPostReply });
    expect(await (await worker.read("/posts/")).text()).toBe("release copy");
  });

  const program = { type: "program", url: "https://njpbs.org/programs/kept/" };
  const story = { type: "post", id: "urn:njpbs:content:post:live-b", url: "https://njpbs.org/posts/newer-story/",
    image: { url: "https://example.org/image.jpg" },
    authors: [{ url: "https://njpbs.org/authors/reporter/" }] };
  it.each([
    ["/api/v1/content.json", JSON.stringify({ pages: [{ url: "/api/v1/content/1.json" }] })],
    ["/api/v1/content/1.json", JSON.stringify({ items: [program, story] })],
    ["/feeds/_catalog.json", JSON.stringify({ entries: [{ item: program }, { item: story }] })],
    ["/feeds/_index.json", JSON.stringify({ feeds: [{ kind: "topic", label: "ACLU", path: "/feeds/topics/aclu.xml", title: "ACLU | NJ PBS" }] })],
    ["/feeds/news.xml", '<item><link>https://njpbs.org/programs/kept/</link><guid isPermaLink="false">urn:njpbs:content:program:kept</guid></item>'],
  ])("does not mistake the other URLs on %s for a Post's custom link", async (path, copy) => {
    const bytes = Buffer.from(copy).toString("base64");
    const worker = list("release copy", { reply: { ...reply, bytes }, catalog: async () => covered() });
    expect(await (await worker.read(path)).text()).toBe(copy);
    expect(worker.assetReads()).toBe(0);
  });

  it.each([true, false])("uses the Post's own current owner for a custom RSS link (absent: %s)", async absent => {
    const item = (guid: string, title: string) => `<item><title>${title}</title><link>${story.url}</link><guid isPermaLink="false">${guid}</guid></item>`;
    const kept = item(story.id, "Live Post");
    const copy = item("urn:njpbs:content:post:withdrawn-a", "Earlier Post") + kept;
    const bytes = Buffer.from(copy).toString("base64");
    const worker = list("release copy", { reply: { ...reply, bytes }, catalog: async () => covered(), absent: async () => absent });
    const response = await worker.read("/feeds/news.xml");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(absent ? kept : copy);
    expect(worker.asked).toEqual([`/posts/${aclu}/`]);
    expect(worker.assetReads()).toBe(0);
  });

  const withdrawn = { ...story, id: "urn:njpbs:content:post:withdrawn-a" };
  const feeds = (weather: number[], housing: number[]) =>
    [{ path: "/feeds/topics/weather.xml", entries: weather }, { path: "/feeds/topics/housing.xml", entries: housing }];
  it.each([
    ["/api/v1/content/1.json", { items: [withdrawn, story] }, { items: [story] }],
    // A feed names its stories by position, so each position must still give the same story.
    ["/feeds/_catalog.json", { entries: [{ item: withdrawn }, { item: story }], feeds: feeds([0], [0, 1]) },
      { entries: [{ item: story }], feeds: feeds([], [0]) }],
  ])("checks the matched Post's current owner before returning retained %s", async (path, copy, current) => {
    const body = JSON.stringify(copy);
    const bytes = Buffer.from(body).toString("base64");
    for (const absent of [true, false]) {
      const worker = list("release copy", { reply: { ...reply, bytes }, catalog: async () => covered(), absent: async () => absent });
      const response = await worker.read(path);
      expect(response.status).toBe(200);
      expect(JSON.parse(await response.text())).toEqual(absent ? current : copy);
      expect(worker.asked).toEqual([`/posts/${aclu}/`]);
      expect(worker.assetReads()).toBe(0);
    }
  });

  it.each(["/_astro/previous.js", "/pagefind/pagefind.js", "/sitemap-index.xml"])("serves retained %s with the same catalog proof", async path => {
    const bytes = Buffer.from("retained dependency").toString("base64");
    const worker = list("release copy", { reply: { ...reply, bytes }, assetStatus: 404, catalog: async () => covered() });
    expect(await (await worker.read(path)).text()).toBe("retained dependency");
    expect(worker.requests).toContainEqual({ withdrawalCatalog: true, withdrawnAddresses: true, withdrawnRecords: true, withdrawnLinks: true,
      ...(path.startsWith("/pagefind/") ? { meaningWithdrawalSources: true } : {}) });
  });

  it.each([true, false])("filters known removals from the fallback (verified origin receipt: %s)", async fromReceipt => {
    const retained: NoBuildPostReply | undefined = fromReceipt ? { ...reply, bytes: Buffer.from(saved("posts.html")).toString("base64"),
      headers: { "x-njpbs-background-renderer-sha": rendererSha, "x-njpbs-admission-revision": "1" } } : undefined;
    const worker = list(saved("posts.html"), { slugs: [aclu], retained, reply: { kind: "background", status: 503, bytes: "", headers: {
      "x-njpbs-unavailable-reason": "background-withdrawal-unverified",
    } } });
    const response = await worker.read("/posts/");
    expect([response.status, response.headers.get("x-njpbs-publication-refresh")]).toEqual([200, "pending"]);
    const body = await response.text();
    expect(body).not.toContain(aclu);
    expect(body).toContain(gas);
    expect(worker.assetReads()).toBe(fromReceipt ? 0 : 1);
  });

  it.each([
    ["/feeds/news.xml", '<rss><channel><item><title>Earlier</title><link>https://example.org/story</link>' +
      '<guid>urn:njpbs:content:post:withdrawn-a</guid></item></channel></rss>'],
    ["/api/v1/content/1.json", JSON.stringify({ items: [{ id: "urn:njpbs:content:post:withdrawn-a", type: "post",
      title: "Earlier", url: "https://example.org/story" }] })],
  ])("filters custom links from the retained %s by stable Post ID", async (path, body) => {
    const retained = { ...reply, bytes: Buffer.from(body).toString("base64"), headers: {
      "x-njpbs-background-renderer-sha": rendererSha, "x-njpbs-admission-revision": "1" } };
    const worker = list("release copy", { reply: { kind: "background", status: 503, bytes: "", headers: {
      "x-njpbs-unavailable-reason": "background-withdrawal-unverified" } }, retained, catalog: async () => covered() });
    const response = await worker.read(path);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("Earlier");
    expect(worker.assetReads()).toBe(0);
  });

  it("retains an observed withdrawal fence when its cache witness is purged", async () => {
    const worker = list("release copy", { reply, purge: true });
    expect(await (await worker.read("/posts/")).text()).toBe("release copy");
    expect(worker.assetReads()).toBe(1);
  });
});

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
    expect(asked).toEqual([`/posts/${withdrawn}/`, ...(path.startsWith("/authors/") ? [path] : [])]);
    const removed = copy.length - body.length;
    expect(removed).toBeGreaterThan(0);
    expect(removed).toBeLessThan(copy.length * 0.7);
  });

  it.each([
    ["/search/meaning-index.json", json],
    ["/posts/", `<p><a href="/posts/${aclu}/">Story</a></p>`],
  ])("uses the withdrawal policy for %s when the withdrawn Post is outside a removable entry", async (path, copy) => {
    const refused = await list(copy as BodyInit, { slugs: [aclu] }).read(path);
    expect([refused.status, refused.headers.get("cache-control"), refused.headers.get("x-njpbs-unavailable-reason")])
      .toEqual([503, "no-store", "list-names-withdrawn-post"]);
    expect((await list(copy as BodyInit, { slugs: [aclu] }).read(path, { method: "HEAD" })).status).toBe(503);
    const served = await list(copy as BodyInit, { slugs: [gas] }).read(path);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(Buffer.from(copy as never));
  });

  it("answers a deployed search result file of a withdrawn Post with a withdrawn result", async () => {
    const path = "/pagefind/fragment/en_1.pf_fragment";
    const copy = resultFile(`/posts/${aclu}/`);
    expect(await resultOf(await list(copy, { slugs: [aclu] }).read(path))).toEqual({ url: "/", content: "", meta: { withdrawn: "true" } });
    const kept = await list(copy, { slugs: [gas] }).read(path);
    expect(Buffer.from(await kept.arrayBuffer())).toEqual(copy);
    // A current owner shows that the Post was published again after the catalog entry.
    const republished = await list(copy, { slugs: [aclu], absent: async () => false }).read(path);
    expect(Buffer.from(await republished.arrayBuffer())).toEqual(copy);
  });

  it("removes known withdrawals from a deployed API page and a source-stamped meaning index", async () => {
    const url = `/posts/${aclu}/`;
    const kept = `/posts/${gas}/`;
    const index = { version: 1, withdrawalSources: 1, passages: [{ url: "/copied/", sourcePath: url }, { url: kept, sourcePath: kept }] };
    const api = await list(json, { slugs: [aclu] }).read("/api/v1/content/1.json");
    expect(api.status).toBe(200);
    expect((await api.json()).items).toEqual([]);
    const meaning = await list(JSON.stringify(index), { slugs: [aclu] }).read("/search/meaning-index.json");
    expect(meaning.status).toBe(200);
    expect((await meaning.json()).passages).toEqual([{ url: kept, sourcePath: kept }]);
  });

  it("keeps republished passages in a retained meaning index during an origin outage", async () => {
    const republished = { url: "/copied/", sourcePath: "/es/posts/republished/index.html#excerpt" };
    const direct = { url: "/es/posts/republished/", sourcePath: "/es/posts/republished/" };
    const withdrawn = { url: "/posts/withdrawn/", sourcePath: "/home-copy/" };
    const unknown = { url: "/copied/", sourcePath: "/posts/unknown/" };
    const body = JSON.stringify({ version: 1, withdrawalSources: 1, passages: [republished, direct, withdrawn, unknown] });
    const worker = list("release copy", {
      reply: { kind: "background", status: 503, bytes: "", headers: { "x-njpbs-unavailable-reason": "background-withdrawal-unverified" } },
      retained: { kind: "background", status: 200, bytes: Buffer.from(body).toString("base64"), headers: {
        "x-njpbs-background-renderer-sha": rendererSha, "x-njpbs-admission-revision": "1",
      } },
      slugs: ["es/republished", "withdrawn", "unknown", "not-in-index"],
      absent: async path => {
        if (path === "/posts/unknown/") throw new Error("Owner unavailable");
        return path !== "/es/posts/republished/";
      },
    });
    const response = await worker.read("/search/meaning-index.json");
    expect([response.status, response.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect((await response.json()).passages).toEqual([republished, direct]);
    expect(worker.asked.sort()).toEqual(["/es/posts/republished/", "/posts/unknown/", "/posts/withdrawn/"]);
    expect(worker.assetReads()).toBe(0);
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

describe("the withdrawals the CMS names with background bytes that predate them (#1097)", () => {
  const page = "/about-us/";
  // The R2 catalog lags each unpublish until the publisher's next run.
  const lagging = async () => ({ withdrawalRevision: 0, postSlugsById: new Map(), slugs: new Set<string>() });
  const declared = (body: string, withdrawn: NoBuildPostReply["withdrawn"], revision = "3"): NoBuildPostReply => ({
    kind: "background", status: 200, bytes: Buffer.from(body).toString("base64"), withdrawn, headers: {
      "x-njpbs-background-withdrawal-revision": revision, "x-njpbs-background-renderer-sha": rendererSha, "x-njpbs-admission-revision": "1" } });
  const pageOnly = { revision: 3, posts: [], pages: [page] };
  const postAndPage = { revision: 3, posts: [{ postId: "withdrawn-a", slugs: [aclu] }], pages: [page] };

  it("serves the sitemap without a listed Page's address", async () => {
    const copy = saved("sitemap.xml").replace("</urlset>", `<url><loc>https://njpbs.org${page}</loc></url></urlset>`);
    const worker = list("release copy", { reply: declared(copy, pageOnly), catalog: lagging });
    const response = await worker.read("/sitemap-0.xml");
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).not.toContain(page);
    expect(body).toContain(`/posts/${aclu}/`);
    expect(worker.requests).toContainEqual({ withdrawalCatalog: true, withdrawnAddresses: true, withdrawnRecords: true, withdrawnLinks: true });
    expect(worker.assetReads()).toBe(0);
  });

  it("tries the deployed stamped index after the first two copies cannot remove a withdrawn Page", async () => {
    const copy = JSON.stringify({ version: 1, passages: [{ id: "p", url: page, title: "About", text: "Withdrawn Page text" },
      { id: "h", url: "/", title: "Home", text: "About: the withdrawn Page's description in the Home hero" }] });
    const kept = { sourcePath: "/kept/", url: "/kept/", text: "Published Page text" };
    const deployed = JSON.stringify({ version: 1, withdrawalSources: 1, passages: [kept,
      { sourcePath: page, url: "/copied/", text: "Withdrawn Page text" }] });
    const worker = list(deployed, { reply: declared(copy, postAndPage), retained: declared(copy, postAndPage), catalog: lagging });
    const response = await worker.read("/search/meaning-index.json");
    expect([response.status, response.headers.get("x-njpbs-publication-refresh")]).toEqual([200, "pending"]);
    expect((await response.json()).passages).toEqual([kept]);
    expect(worker.assetReads()).toBe(1);
  });

  it.each([pageOnly, postAndPage])("filters a proven meaning index with a lagging withdrawal catalog", async withdrawals => {
    const post = `/posts/${aclu}/`;
    const kept = `/posts/${gas}/`;
    const passages = (path: string, text: string, source?: string) => extractPassages(
      `<main data-pagefind-body ${source ? `data-meaning-search-source="${source}"` : ""}><h1>${text}</h1><p>${text}</p></main>`,
      path, "public");
    const copy = JSON.stringify({ version: 1, withdrawalSources: 1, passages: [
      ...passages(page, "Withdrawn Page description", page),
      ...passages("/", "Withdrawn Page description"),
      ...passages(post, "Post excerpt", post),
      ...passages("/posts/", "Post excerpt"),
      ...passages("/another-page/", "Copied Post excerpt", post),
      ...passages(kept, "Current story", kept),
    ] });
    const worker = list("release copy", { reply: declared(copy, withdrawals), catalog: lagging });
    const get = await worker.read("/search/meaning-index.json");
    const head = await worker.read("/search/meaning-index.json", { method: "HEAD" });
    expect([get.status, head.status, await head.text()]).toEqual([200, 200, ""]);
    const result = await get.json() as { passages: { url: string }[] };
    expect(result.passages.map(passage => passage.url)).toEqual(withdrawals.posts.length ? [kept] : [post, "/another-page/", kept]);
    expect(worker.requests).toContainEqual({ withdrawalCatalog: true, withdrawnAddresses: true, withdrawnRecords: true, withdrawnLinks: true, meaningWithdrawalSources: true });
    expect(worker.assetReads()).toBe(0);
  });

  it("serves the Post list without the withdrawn Post before the catalog reaches its revision", async () => {
    const response = await list("release copy", { reply: declared(saved("posts.html"), postAndPage), catalog: lagging }).read("/posts/");
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).not.toContain(aclu);
    expect(body).toContain(`/posts/${gas}/`);
  });

  it.each([
    { loss: "a purge", replacement: true },
    { loss: "authority expiry", replacement: true },
    { loss: "a purge", replacement: false },
  ])("rechecks the filtered aggregate after $loss (qualified replacement: $replacement)", async ({ loss, replacement }) => {
    const reply = declared(saved("posts.html"), postAndPage);
    let lostAuthority = false;
    let now = Date.now();
    const worker = list(saved("posts.html"), {
      now: () => now,
      reply: () => lostAuthority && !replacement ? { kind: "pass" } : reply,
      catalog: lagging,
      absent: async () => {
        if (!lostAuthority) {
          if (loss === "a purge") worker.purge();
          else now += 41_000;
          lostAuthority = true;
        }
        return true;
      },
    });
    const response = await worker.read("/posts/");
    expect(response.status).toBe(200);
    expect(worker.requests).toHaveLength(replacement ? 2 : 3);
    expect(worker.assetReads()).toBe(replacement ? 0 : 1);
    if (replacement) {
      const body = await response.text();
      expect(body).not.toContain(aclu);
      expect(body).toContain(`/posts/${gas}/`);
    } else {
      expect(response.headers.get("x-njpbs-publication-refresh")).toBe("pending");
      const body = await response.text();
      expect(body).not.toContain(aclu);
      expect(body).toContain(`/posts/${gas}/`);
    }
  });

  it.each([
    ["the withdrawn Page", page, page, true],
    ["the withdrawn Post", `/posts/${aclu}/`, `/posts/${aclu}/`, true],
    ["another address of the withdrawn Post's text", "/copied/", `/posts/${aclu}/`, true],
    ["a page that can hold copied text", "/", null, true],
    ["another Post", `/posts/${gas}/`, `/posts/${gas}/`, false],
  ])("keeps keyword search during a withdrawal and handles the result file of %s", async (_name, url, source, withdrawn) => {
    const file = resultFile(url, source);
    const worker = list("release copy", { reply: declared(file, postAndPage), catalog: lagging });
    const path = "/pagefind/fragment/en_2.pf_fragment";
    const response = await worker.read(path);
    const head = await worker.read(path, { method: "HEAD" });
    expect([response.status, head.status, await head.text(), response.headers.get("cache-control")]).toEqual([200, 200, "", "no-store"]);
    if (withdrawn) expect(await resultOf(response)).toEqual({ url: "/", content: "", meta: { withdrawn: "true" } });
    else expect(Buffer.from(await response.arrayBuffer())).toEqual(file);
    expect(worker.requests[0]).toEqual({ withdrawalCatalog: true, meaningWithdrawalSources: true, withdrawnAddresses: true, withdrawnRecords: true, withdrawnLinks: true });
    expect(worker.assetReads()).toBe(0);
  });

  it.each(["/pagefind/pagefind.js", "/pagefind/index/en_1.pf_index"])("serves the retained %s during a withdrawal", async path => {
    const response = await list("release copy", { reply: declared("index bytes", postAndPage), catalog: lagging }).read(path);
    expect([response.status, await response.text()]).toEqual([200, "index bytes"]);
  });

  it("asks again for a result file when a purge arrives during the check", async () => {
    let purged = false;
    const worker = list("release copy", { reply: declared(resultFile(`/posts/${aclu}/`), postAndPage), catalog: lagging,
      absent: async () => { if (!purged) { purged = true; worker.purge(); } return true; } });
    const response = await worker.read("/pagefind/fragment/en_3.pf_fragment");
    expect(response.status).toBe(200);
    expect((await resultOf(response)).meta).toEqual({ withdrawn: "true" });
    expect(worker.requests).toHaveLength(2);
  });

  it("still refuses a copy that names a withdrawal outside a removable entry", async () => {
    const response = await list("release copy", { reply: declared(`{"url":"${page}","text":"Withdrawn"}`, pageOnly), catalog: lagging })
      .read("/pagefind/fragment/en_2.pf_fragment");
    expect([response.status, response.headers.get("x-njpbs-withdrawal-state")]).toEqual([503, "unknown"]);
  });

  it.each([["4", pageOnly], ["3", { ...pageOnly, pages: [42] }]])("refuses a declaration for revision %s that does not match", async (revision, withdrawn) => {
    const response = await list("release copy", { reply: declared(saved("sitemap.xml"), withdrawn as never, revision), catalog: lagging })
      .read("/sitemap-0.xml");
    expect([response.status, response.headers.get("x-njpbs-publication-refresh"), await response.text()]).toEqual([200, "pending", "release copy"]);
  });
});

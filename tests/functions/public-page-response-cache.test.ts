// Functions test group: unit
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createNoBuildPageWorker } from "../../workers/src/no-build-page-worker";
import { createPublicPageResponseCache, cacheablePageRequest } from "../../workers/src/public-page-response-cache";
import { publicationTarget } from "../../functions/lib/publication-target";
import type { NoBuildPageReply } from "../../cms-api/src/index";

const rendererSha = "a".repeat(40), initial = Date.parse("2026-10-17T12:00:00Z");
const target = publicationTarget("production");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
function decision(revision = 1): NoBuildPageReply {
  const contextDigest = sha(`njpbs-public-context-v1:${revision}`);
  return { kind: "context-page", decisionCacheUntil: initial + 60_000,
    contextReceipt: { rendererSha, contextRevision: revision, contextDigest, codeGeneration: 1, path: "/contact/", source: "site" },
    renderContext: { kind: "published-page-context", pageId: "contact", path: "/contact/", page: null,
      sourceSeal: { rendererSha, contextRevision: revision, contextDigest, codeGeneration: 1 },
      posts: [], assets: [], joinedRecords: [], settings: [], navigationPages: [] } };
}
function setup(environment = "production") {
  let time = initial, current = decision();
  const entries = new Map<string, Response>();
  const cache = { match: vi.fn(async (key: RequestInfo) => entries.get((key as Request).url)?.clone()),
    put: vi.fn(async (key: RequestInfo, response: Response) => { entries.set((key as Request).url, response.clone()); }) };
  const getDecision = vi.fn(async () => structuredClone(current));
  const renderContext = vi.fn(async () => `<!doctype html><html>Public revision ${current.contextReceipt?.contextRevision}</html>`);
  const render = vi.fn(async () => "<!doctype html><html>Published receipt Page</html>");
  const readWithdrawal = vi.fn(async () => null as any);
  const fetchAsset = vi.fn(async () => new Response("Assets fallback"));
  const worker = createNoBuildPageWorker({ target: publicationTarget(environment), rendererSha, rendererReady: true, cache,
    getDecision, renderContext, readWithdrawal, fetchAsset, render, now: () => new Date(time) });
  return { worker, entries, cache, getDecision, renderContext, render, readWithdrawal, fetchAsset,
    setDecision(value: NoBuildPageReply) { current = value; }, setTime(value: number) { time = value; } };
}
const request = (suffix = "", init?: RequestInit) => new Request(`${target.origin}/contact/${suffix}`, init);

it("uses two decisions cold and one fresh decision per warm public response", async () => {
  const s = setup();
  expect((await s.worker.fetch(request()))?.headers.get("x-njpbs-page-cache")).toBe("miss");
  expect(s.getDecision).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 10; i++) {
    const response = await s.worker.fetch(request());
    expect(await response!.text()).toContain("Public revision 1");
    expect(response!.headers.get("cache-control")).toBe("no-store");
    expect(response!.headers.get("x-njpbs-page-cache")).toBe("hit");
  }
  expect(s.getDecision).toHaveBeenCalledTimes(12); // Previously 22; every warm hit still validates authority.
  expect(s.renderContext).toHaveBeenCalledTimes(1);
  expect(s.cache.match).toHaveBeenCalledTimes(11);
  expect(s.cache.put).toHaveBeenCalledTimes(1);
  expect(s.readWithdrawal).toHaveBeenCalledTimes(12); // Cold context renders also fence durable withdrawal.
});

it("discovers completed responses in another isolate before checking fresh authority", async () => {
  const s = setup();
  await s.worker.fetch(request());
  vi.resetModules();
  const { createNoBuildPageWorker: freshWorker } = await import("../../workers/src/no-build-page-worker");
  const worker = freshWorker({ target, rendererSha, rendererReady: true, cache: s.cache,
    getDecision: s.getDecision, renderContext: s.renderContext, render: s.render,
    readWithdrawal: s.readWithdrawal, fetchAsset: s.fetchAsset, now: () => new Date(initial) });
  const response = (await worker.fetch(request()))!;
  expect(response.headers.get("x-njpbs-page-cache")).toBe("hit");
  expect(response.headers.get("x-njpbs-page-cache-revision")).toBeNull();
  expect(response.headers.get("x-njpbs-page-cache-until")).toBeNull();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toContain("Public revision 1");
  expect(s.getDecision).toHaveBeenCalledTimes(3);
  expect(s.renderContext).toHaveBeenCalledTimes(1);
});

it.each([
  ["x-njpbs-page-cache-revision", "invalid"],
  ["x-njpbs-page-cache-until", String(initial)],
  ["x-njpbs-page-cache-until", String(initial + 60_001)],
])("ignores unqualified stored metadata (%s: %s)", async (header, value) => {
  const s = setup();
  await s.worker.fetch(request());
  for (const [key, stored] of s.entries) if (key.includes("__public-page-response")) {
    const headers = new Headers(stored.headers);
    headers.set(header, value);
    s.entries.set(key, new Response(await stored.text(), { headers }));
  }
  expect((await s.worker.fetch(request()))!.headers.get("x-njpbs-page-cache")).toBe("miss");
  expect(s.getDecision).toHaveBeenCalledTimes(4);
});

it("keeps a different renderer from discovering a prior release's response", async () => {
  const s = setup();
  await s.worker.fetch(request());
  const next = createPublicPageResponseCache({ cache: s.cache, target, rendererSha: "b".repeat(40), now: () => initial });
  expect(await next.read("/contact/")).toBeUndefined();
  expect(await next.read("/about/")).toBeUndefined();
});

it("sees publication, withdrawal and origin refusal on the next request", async () => {
  const s = setup();
  await s.worker.fetch(request());
  s.setDecision(decision(2));
  expect(await (await s.worker.fetch(request()))!.text()).toContain("Public revision 2");
  expect(s.getDecision).toHaveBeenCalledTimes(4);
  s.setDecision({ ...decision(3), kind: "gone" });
  expect((await s.worker.fetch(request()))!.status).toBe(410);
  s.getDecision.mockRejectedValue(new Error("Authority unavailable"));
  expect(await (await s.worker.fetch(request()))!.text()).toBe("Assets fallback");
});

it("finishes cache reads before fresh authority and honors a new durable withdrawal", async () => {
  const s = setup();
  await s.worker.fetch(request());
  let withdrawing = false;
  s.cache.match.mockImplementation(async key => {
    withdrawing = true;
    return s.entries.get((key as Request).url)?.clone();
  });
  s.getDecision.mockImplementation(async () => {
    expect(withdrawing).toBe(true);
    return { ...decision(2), kind: "gone" };
  });
  expect((await s.worker.fetch(request()))!.status).toBe(410);
  s.getDecision.mockResolvedValue(decision());
  s.readWithdrawal.mockResolvedValue({ pageId: "contact", operationId: "A".repeat(20), sourceVersion: 7,
    revision: 3, ownedPaths: ["/contact/"], verifiedAt: initial });
  expect((await s.worker.fetch(request()))!.status).toBe(410);
});

it("rechecks withdrawal when a retry reuses a newer cached context", async () => {
  const s = setup();
  s.setDecision(decision(2));
  await s.worker.fetch(request());
  s.getDecision.mockReset().mockResolvedValueOnce(decision(1)).mockResolvedValue(decision(2));
  s.renderContext.mockClear().mockImplementationOnce(async () => "<!doctype html><html>Older context 1</html>");
  s.readWithdrawal.mockReset().mockResolvedValueOnce(null).mockResolvedValue({ pageId: "contact",
    operationId: "W".repeat(20), sourceVersion: 7, revision: 3, ownedPaths: ["/contact/"], verifiedAt: initial });
  const response = (await s.worker.fetch(request()))!;
  expect(response.status).toBe(410);
  expect(s.getDecision).toHaveBeenCalledTimes(2);
  expect(s.renderContext).toHaveBeenCalledTimes(1);
  expect(s.readWithdrawal).toHaveBeenCalledTimes(2);
  expect(s.fetchAsset).not.toHaveBeenCalled();
});

it("never extends the origin lease and ignores renewed transport metadata in the render fence", async () => {
  const s = setup();
  await s.worker.fetch(request());
  s.setTime(initial + 60_000);
  s.setDecision({ ...decision(), decisionCacheUntil: initial + 120_000 });
  expect((await s.worker.fetch(request()))!.headers.get("x-njpbs-page-cache")).toBe("miss");
  expect(s.getDecision).toHaveBeenCalledTimes(4);
  s.setDecision({ ...decision(), decisionCacheUntil: undefined });
  expect((await s.worker.fetch(request()))!.headers.get("x-njpbs-page-cache")).toBeNull();
  expect(s.getDecision).toHaveBeenCalledTimes(6);
});

it.each([{ headers: { authorization: "synthetic" } }, { headers: { range: "bytes=0-9" } }, { method: "HEAD" }])(
  "bypasses all page caches for private or HEAD requests (%j)", async init => {
    const s = setup();
    await s.worker.fetch(request());
    s.cache.match.mockClear(); s.cache.put.mockClear();
    await s.worker.fetch(request("", init));
    expect(s.cache.match).not.toHaveBeenCalled();
    expect(s.cache.put).not.toHaveBeenCalled();
  });

// Every reader who answered the consent notice sends a cookie, and a newsletter link has a referral query (#1651).
it("serves one copy to readers with a cookie or a referral query, and still asks the origin first", async () => {
  const s = setup();
  const readers = [
    request("", { headers: { cookie: "njpbs_consent=granted; _ga=GA1.1.1.1" } }),
    request("?utm_source=newsletter&fbclid=1"),
    request(),
  ];
  expect((await s.worker.fetch(readers[0]))!.headers.get("x-njpbs-page-cache")).toBe("miss");
  for (const reader of readers) {
    const response = (await s.worker.fetch(reader))!;
    expect(response.headers.get("x-njpbs-page-cache")).toBe("hit");
    expect(response.headers.has("set-cookie")).toBe(false);
  }
  expect(s.renderContext).toHaveBeenCalledTimes(1);
  expect([...s.entries.keys()].filter(key => key.includes("__public-page-response"))).toHaveLength(1);
  expect(s.getDecision).toHaveBeenCalledTimes(5);
  s.readWithdrawal.mockResolvedValue({ pageId: "contact", operationId: "A".repeat(20), sourceVersion: 7,
    revision: 3, ownedPaths: ["/contact/"], verifiedAt: initial });
  s.setDecision({ ...decision(2), kind: "gone" });
  for (const reader of readers) expect((await s.worker.fetch(reader))!.status).toBe(410);
});

// A reader can be signed in to Boardwalk or to a member account in the same browser.
it("keeps every personal value of a reader out of the shared copy, the origin and the renderer", async () => {
  const s = setup();
  const personal = "personal-marker";
  await s.worker.fetch(request(`?utm_source=${personal}`, { headers: { cookie: `session=${personal}`,
    referer: `https://admin.njpbs.org/${personal}`, "x-preview": personal } }));
  expect(s.cache.put).toHaveBeenCalled();
  for (const [key, stored] of s.entries)
    expect(JSON.stringify([key, [...stored.headers], await stored.clone().text()])).not.toContain(personal);
  expect(JSON.stringify([s.getDecision.mock.calls, s.renderContext.mock.calls])).not.toContain(personal);
  const other = (await s.worker.fetch(request()))!;
  expect(other.headers.get("x-njpbs-page-cache")).toBe("hit");
  expect(JSON.stringify([[...other.headers], await other.text()])).not.toContain(personal);
});

it("does not cache CMS checks, exports or preview origins", async () => {
  for (const path of ["/_schedule-sources.json", "/schedule/downloads/nj-pbs-schedule.pdf"]) {
    expect(cacheablePageRequest(new Request(`${target.origin}${path}`), path)).toBe(false);
  }
  const s = setup();
  await s.worker.fetch(request("?cms-receipt=1"));
  expect(s.cache.match).not.toHaveBeenCalled(); expect(s.cache.put).not.toHaveBeenCalled();
  const dev = createPublicPageResponseCache({ cache: s.cache, target: publicationTarget("development"), rendererSha, now: () => initial });
  await dev.store("/contact/", decision(), new Response("private")); await dev.read("/contact/");
  expect(s.cache.match).not.toHaveBeenCalled(); expect(s.cache.put).not.toHaveBeenCalled();
});

it("treats corrupt entries and cache failures as a miss", async () => {
  const s = setup();
  await s.worker.fetch(request());
  for (const [key, value] of s.entries) if (key.includes("__public-page-response")) s.entries.set(key, new Response("corrupt", { headers: value.headers }));
  expect((await s.worker.fetch(request()))!.headers.get("x-njpbs-page-cache")).toBe("miss");
  s.cache.match.mockRejectedValue(new Error("Cache unavailable"));
  s.cache.put.mockRejectedValue(new Error("Cache unavailable"));
  expect((await s.worker.fetch(request()))!.status).toBe(200);
});

// A 1.27 MB Schedule body can take longer than 100 ms to write or read back.
// Slow cache I/O is still a miss label on the write and a hit on identical input.
it("labels the miss and serves the hit when the cache answers slowly", async () => {
  const s = setup();
  const slow = <T>(value: T) => new Promise<T>(resolve => setTimeout(() => resolve(value), 150));
  const match = s.cache.match.getMockImplementation()!, put = s.cache.put.getMockImplementation()!;
  s.cache.match.mockImplementation(async key => slow(await match(key)));
  s.cache.put.mockImplementation(async (key, value) => slow(await put(key, value)));
  expect((await s.worker.fetch(request()))!.headers.get("x-njpbs-page-cache")).toBe("miss");
  expect((await s.worker.fetch(request()))!.headers.get("x-njpbs-page-cache")).toBe("hit");
  expect(s.renderContext).toHaveBeenCalledTimes(1);
  s.setDecision(decision(2));
  expect(await (await s.worker.fetch(request()))!.text()).toContain("Public revision 2");
  s.setDecision({ ...decision(3), kind: "gone" });
  expect((await s.worker.fetch(request()))!.status).toBe(410);
  s.setDecision(decision(2));
  s.readWithdrawal.mockResolvedValue({ pageId: "contact", operationId: "A".repeat(20), sourceVersion: 7,
    revision: 3, ownedPaths: ["/contact/"], verifiedAt: initial });
  expect((await s.worker.fetch(request()))!.status).toBe(410);
});

it("revalidates after cold cache writes when a withdrawal arrives during the write", async () => {
  const s = setup();
  const write = s.cache.put.getMockImplementation()!;
  s.cache.put.mockImplementation(async (key, value) => {
    await write(key, value);
    if ((key as Request).url.includes("__public-page-response")) {
      s.setDecision({ ...decision(2), kind: "gone" });
      s.readWithdrawal.mockResolvedValue({ pageId: "contact", operationId: "A".repeat(20), sourceVersion: 7,
        revision: 3, ownedPaths: ["/contact/"], verifiedAt: initial });
    }
  });
  expect((await s.worker.fetch(request()))!.status).toBe(410);
});


it("does not put private development responses in either page cache", async () => {
  const s = setup("development");
  const response = await s.worker.fetch(new Request("https://dev-public.example.org/contact/"));
  expect(response!.status).toBe(200);
  expect(s.cache.match).not.toHaveBeenCalled();
  expect(s.cache.put).not.toHaveBeenCalled();
});


function publishedDecision(revision = 1): NoBuildPageReply {
  const contextDigest = sha(`njpbs-public-context-v1:${revision}`);
  return { kind: "page", decisionCacheUntil: initial + 60_000,
    receipt: { schemaVersion: 1, pageId: "contact", rendererSha, operationId: "A".repeat(20),
      sourceVersion: 7, snapshotDigest: "b".repeat(64), contextDigest, path: "/contact/", ownedPaths: ["/contact/"],
      generation: 3, operationGeneration: 3, codeGeneration: 1, visible: true, admissionRevision: 1 },
    published: { kind: "published-page", sourceSeal: { rendererSha, contextRevision: revision, contextDigest },
      page: { pageId: "contact", path: "/contact/", family: "article", template: "genericPage", title: "Published contact",
        contentMode: "published", sourceVersion: 7, publishedAt: "2026-10-12T12:00:00Z", blocks: [], assets: {} },
      posts: [], assets: [], joinedRecords: [], settings: [], navigationPages: [] } };
}
it.each([false, true])("keeps receipt-backed Page hits current (expiry race: %s)", async expiry => {
  const s = setup();
  s.setDecision(publishedDecision());
  const first = await s.worker.fetch(request());
  expect(first!.headers.get("x-njpbs-content-source")).toBe("cms-page-no-build");
  expect(first!.headers.get("x-njpbs-page-cache")).toBe("miss");
  const warm = await s.worker.fetch(request());
  expect(warm!.headers.get("x-njpbs-page-cache")).toBe("hit");
  expect(await warm!.text()).toContain("Published receipt Page");
  expect(s.getDecision).toHaveBeenCalledTimes(3);
  expect(s.render).toHaveBeenCalledTimes(1);
  if (expiry) {
    s.readWithdrawal.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      s.setTime(initial + 60_000); return null;
    });
    const response = await s.worker.fetch(request());
    expect(response!.status).toBe(200);
    expect(response!.headers.get("x-njpbs-page-cache")).toBeNull();
    expect(s.getDecision).toHaveBeenCalledTimes(5);
  } else {
    s.readWithdrawal.mockResolvedValueOnce(null).mockResolvedValue({ pageId: "contact", operationId: "B".repeat(20),
      sourceVersion: 8, revision: 4, ownedPaths: ["/contact/"], verifiedAt: initial });
    expect((await s.worker.fetch(request()))!.status).toBe(410);
    expect(s.getDecision).toHaveBeenCalledTimes(4);
  }
});

it("reuses the same publication across origin instances without extending its original expiry", async () => {
  const s = setup();
  await s.worker.fetch(request());
  s.setTime(initial + 10_000);
  s.setDecision({ ...decision(), decisionCacheUntil: initial + 55_000 });
  expect((await s.worker.fetch(request()))!.headers.get("x-njpbs-page-cache")).toBe("hit");
  expect(s.getDecision).toHaveBeenCalledTimes(3);
  s.setTime(initial + 60_000);
  s.setDecision({ ...decision(), decisionCacheUntil: initial + 120_000 });
  expect((await s.worker.fetch(request()))!.headers.get("x-njpbs-page-cache")).toBe("miss");
  expect(s.getDecision).toHaveBeenCalledTimes(5);
});


it("checks the original lease again after asynchronous digest work", async () => {
  let time = initial;
  const entries = new Map<string, Response>();
  const cache = { async match(key: RequestInfo) { return entries.get((key as Request).url)?.clone(); },
    async put(key: RequestInfo, value: Response) { entries.set((key as Request).url, value.clone()); } };
  const helper = createPublicPageResponseCache({ cache, target, rendererSha, now: () => time });
  const body = "<!doctype html><html>Public fixture</html>";
  await helper.store("/contact/", decision(), new Response(body, { headers: { "content-type": "text/html",
    "x-njpbs-content-source": "cms-page-context", "x-njpbs-html-sha256": sha(body) } }));
  const candidate = (await helper.read("/contact/"))!;
  const native = crypto.subtle.digest.bind(crypto.subtle);
  const spy = vi.spyOn(crypto.subtle, "digest").mockImplementation(async (...args) => {
    time = initial + 60_000; return native(...args);
  });
  try { expect(await helper.matches(candidate, decision())).toBe(false); }
  finally { spy.mockRestore(); }
});

// The Home lease uses the public fixtures and serialized Cache API responses;
// only the storage/network/clock boundaries are controlled here.
async function homeSetup() {
  const { publishedPageRead, retainedHomeSources } = await import("../../site/tests/fixtures/published-pages/fixtures");
  let time = initial, revision = 1;
  const entries = new Map<string, Response>();
  const cache = { match: vi.fn(async (key: Request) => entries.get(key.url)?.clone()),
    put: vi.fn(async (key: Request, response: Response) => { entries.set(key.url, response.clone()); }) };
  const getDecision = vi.fn(async (): Promise<NoBuildPageReply> => {
    const published = publishedPageRead("home", rendererSha);
    published.posts[0].document.published.metadata.title = `Public Home ${revision}`;
    return { kind: "page", published, homeSources: retainedHomeSources(rendererSha), decisionCacheUntil: initial + 60_000,
      receipt: { schemaVersion: 1, pageId: "home", operationId: "H".repeat(20), rendererSha,
        sourceVersion: published.page.sourceVersion, snapshotDigest: "b".repeat(64),
        contextDigest: published.sourceSeal.contextDigest, path: "/", ownedPaths: ["/", "/_home-sources.json"],
        generation: 5, operationGeneration: 5, codeGeneration: 5, visible: true, admissionRevision: 1,
        homeRefreshRevision: revision } };
  });
  const render = vi.fn(async (content: any) => `<!doctype html><html>${content.posts[0].title}</html>`);
  const readWithdrawal = vi.fn(async () => null as any);
  const worker = createNoBuildPageWorker({ target, rendererSha, rendererReady: true, cache, getDecision, render,
    readWithdrawal, now: () => new Date(time), fetchAsset: async () => new Response("Assets") });
  const purge = async () => {
    for (const [key, response] of entries) if (response.headers.get("Cache-Tag") === "njpbs-post-background") entries.delete(key);
  };
  return { worker, entries, cache, getDecision, readWithdrawal, render, purge,
    setTime(value: number) { time = value; }, publish() { revision++; } };
}
const homeRequest = (init?: RequestInit) => new Request("https://njpbs.org/", init);

it("serves ten witnessed Home hits without origin RPCs and revalidates at ten seconds", async () => {
  const s = await homeSetup();
  expect((await s.worker.fetch(homeRequest()))!.headers.get("x-njpbs-page-cache")).toBe("miss");
  for (let i = 0; i < 10; i++) {
    const response = (await s.worker.fetch(homeRequest()))!;
    expect(await response.text()).toContain("Public Home 1");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-njpbs-home-cache-fence")).toBeNull();
    expect(response.headers.get("Cache-Tag")).toBeNull();
  }
  expect(s.getDecision).toHaveBeenCalledTimes(2);
  s.setTime(initial + 10_000);
  await s.worker.fetch(homeRequest());
  expect(s.getDecision).toHaveBeenCalledTimes(3);
  expect(s.render).toHaveBeenCalledTimes(1);
});

it("uses the existing background purge to select newly published Home on the next GET", async () => {
  const s = await homeSetup();
  await s.worker.fetch(homeRequest());
  s.publish(); await s.purge();
  expect(await (await s.worker.fetch(homeRequest()))!.text()).toContain("Public Home 2");
  expect(s.getDecision).toHaveBeenCalledTimes(4);
});

it("cannot resurrect a Home lease when purge races a late cache fill", async () => {
  const s = await homeSetup();
  const write = s.cache.put.getMockImplementation()!;
  let purged = false;
  s.cache.put.mockImplementation(async (key, response) => {
    if (!purged && response.headers.has("x-njpbs-home-cache-fence")) {
      purged = true; s.publish(); await s.purge();
    }
    await write(key, response);
  });
  await s.worker.fetch(homeRequest());
  expect(purged).toBe(true);
  expect(await (await s.worker.fetch(homeRequest()))!.text()).toContain("Public Home 2");
  expect(s.getDecision).toHaveBeenCalledTimes(4);
});

it("honors explicit Home revalidation and durable withdrawals while the lease is warm", async () => {
  const s = await homeSetup();
  await s.worker.fetch(homeRequest()); s.publish();
  expect(await (await s.worker.fetch(homeRequest({ headers: { "cache-control": "no-cache" } })))!.text()).toContain("Public Home 2");
  await s.worker.fetch(homeRequest());
  s.readWithdrawal.mockResolvedValue({ pageId: "home", operationId: "W".repeat(20), sourceVersion: 99,
    revision: 99, ownedPaths: ["/"], verifiedAt: initial });
  expect((await s.worker.fetch(homeRequest()))!.status).toBe(410);
});

it("bounds Home freshness from the start of a slow origin request", async () => {
  const s = await homeSetup();
  const read = s.getDecision.getMockImplementation()!;
  s.getDecision.mockImplementation(async () => { s.setTime(initial + 11_000); return read(); });
  await s.worker.fetch(homeRequest());
  await s.worker.fetch(homeRequest());
  expect(s.getDecision).toHaveBeenCalledTimes(3);
});

// Reuse after the lease: the origin names a digest and the last time at which the page may serve.
const MINUTE = 60_000;
function reuseSetup() {
  const s = setup();
  let digest = "d".repeat(64), until = initial + 10 * MINUTE, time = initial, revision = 1;
  const behind: Promise<unknown>[] = [];
  const isDecisionCurrent = vi.fn(async (asked: string) => asked === digest);
  // The origin's own lease ends at the clock change too.
  s.getDecision.mockImplementation(async () => ({ ...decision(revision), decisionCacheUntil: Math.min(time + MINUTE, until),
    decisionDigest: digest, decisionReuseUntil: until }));
  s.renderContext.mockImplementation(async () => `<!doctype html><html>Public revision ${revision}</html>`);
  const worker = (waitUntil: ((task: Promise<unknown>) => void) | undefined = task => { behind.push(task); }) =>
    createNoBuildPageWorker({ target, rendererSha, rendererReady: true, cache: s.cache, getDecision: s.getDecision,
      isDecisionCurrent, renderContext: s.renderContext, render: s.render, readWithdrawal: s.readWithdrawal,
      fetchAsset: s.fetchAsset, now: () => new Date(time), waitUntil });
  const read = async (from = worker()) => {
    const response = (await from.fetch(request()))!;
    return [response.status, response.headers.get("x-njpbs-page-cache"), (await response.text()).match(/revision \d+/)?.[0]];
  };
  return { ...s, worker, read, isDecisionCurrent,
    settle: async () => { await Promise.all(behind.splice(0)); },
    behind: () => behind.length,
    setTime(value: number) { time = value; }, setUntil(value: number) { until = value; },
    /** A public edit, a take-down or a release: new content under a new digest. */
    change() { revision++; digest = String(revision).repeat(64); } };
}

it("serves a stored page at once after its lease and runs the full check behind the reply", async () => {
  const s = reuseSetup();
  expect(await s.read()).toEqual([200, "miss", "revision 1"]);
  expect(s.getDecision).toHaveBeenCalledTimes(2);
  // Inside the lease the small question replaces the full decision.
  expect(await s.read()).toEqual([200, "hit", "revision 1"]);
  expect([s.getDecision.mock.calls.length, s.isDecisionCurrent.mock.calls.length, s.behind()]).toEqual([2, 1, 0]);
  s.setTime(initial + 5 * MINUTE);
  s.setUntil(initial + 15 * MINUTE);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const decide = s.getDecision.getMockImplementation()!;
  s.getDecision.mockImplementation(async () => { await held; return decide(); });
  // Three visitors get the stored page while one full check still waits.
  for (let visitor = 0; visitor < 3; visitor++) expect(await s.read()).toEqual([200, "hit", "revision 1"]);
  expect([s.getDecision.mock.calls.length, s.behind()]).toEqual([3, 1]);
  release();
  await s.settle();
  expect(s.renderContext).toHaveBeenCalledTimes(2);
  // Only the reads behind the reply carry the mark.
  expect(s.getDecision.mock.calls.map(call => (call as unknown[])[3] === true)).toEqual([false, false, true, true]);
  // The check stored a new page, which counts from its own time.
  s.setTime(initial + 14 * MINUTE);
  expect(await s.read()).toEqual([200, "hit", "revision 1"]);
  await s.settle();
});

it.each([["inside the lease", 30_000], ["after the lease", 5 * MINUTE]])(
  "shows an edit on the next request %s", async (_name, later) => {
    const s = reuseSetup();
    await s.read();
    s.setTime(initial + later);
    s.change();
    expect(await s.read()).toEqual([200, "miss", "revision 2"]);
    expect(s.behind()).toBe(0);
  });

it.each([["inside the lease", 30_000], ["after the lease", 5 * MINUTE]])(
  "shows a take-down on the next request %s", async (_name, later) => {
    const s = reuseSetup();
    await s.read();
    s.setTime(initial + later);
    // The catalog names the page, although the digest still looks current.
    s.readWithdrawal.mockResolvedValue({ pageId: "contact", operationId: "A".repeat(20), sourceVersion: 7,
      revision: 3, ownedPaths: ["/contact/"], verifiedAt: initial });
    s.isDecisionCurrent.mockClear();
    expect((await s.read())[0]).toBe(410);
    expect(s.isDecisionCurrent).not.toHaveBeenCalled();
    // The catalog does not name it yet, but the take-down ended the digest.
    s.readWithdrawal.mockResolvedValue(null);
    s.change();
    s.getDecision.mockResolvedValue({ ...decision(3), kind: "gone" });
    expect((await s.read())[0]).toBe(410);
  });

it.each([["inside the lease", 30_000], ["after the lease", 5 * MINUTE]])(
  "shows a take-down that comes while the origin answers %s", async (_name, later) => {
    const s = reuseSetup();
    await s.read();
    s.setTime(initial + later);
    s.isDecisionCurrent.mockImplementation(async () => {
      s.readWithdrawal.mockResolvedValue({ pageId: "contact", operationId: "A".repeat(20), sourceVersion: 7,
        revision: 3, ownedPaths: ["/contact/"], verifiedAt: initial });
      s.getDecision.mockResolvedValue({ ...decision(3), kind: "gone" });
      return true;
    });
    expect((await s.read())[0]).toBe(410);
    expect(s.behind()).toBe(0);
  });

// An edit elsewhere (another Page, a Post, a setting) ends the digest of every Page (#1651).
function renewableSetup() {
  const s = reuseSetup();
  let removal = "f".repeat(64);
  const decide = s.getDecision.getMockImplementation()!;
  s.getDecision.mockImplementation(async () => {
    const { contextReceipt, decisionCacheUntil, decisionDigest, decisionReuseUntil } = await decide();
    return { ...publishedDecision(contextReceipt!.contextRevision), decisionCacheUntil, decisionDigest, decisionReuseUntil,
      decisionRemovalDigest: removal } as never;
  });
  s.render.mockImplementation(async () =>
    `<!doctype html><html>Public revision ${(await decide()).contextReceipt!.contextRevision}</html>`);
  s.isDecisionCurrent.mockImplementation((async (asked: string, asks?: { digest: string; pageId: string }) =>
    asked === (await decide()).decisionDigest ? true
      : asks?.digest === removal && asks.pageId === "contact" ? "renewable" : false) as never);
  return { ...s, remove() { removal = "0".repeat(64); s.change(); } };
}

it.each([["inside the lease", 30_000], ["after the lease", 5 * MINUTE]])(
  "serves the stored page once more after an edit elsewhere %s, then the new one", async (_name, later) => {
    const s = renewableSetup();
    expect(await s.read()).toEqual([200, "miss", "revision 1"]);
    s.setTime(initial + later);
    s.change();
    s.getDecision.mockClear();
    expect(await s.read()).toEqual([200, "stale", "revision 1"]);
    expect(s.behind()).toBe(1);
    await s.settle();
    expect(s.getDecision.mock.calls.every(call => (call as unknown[])[3] === true)).toBe(true);
    expect(await s.read()).toEqual([200, "hit", "revision 2"]);
  });

it.each(["a withdrawal, a pause or a publication of this Page", "a take-down in the catalog", "a reload",
  "a clock change", "no way to work behind the reply"])("waits for the new page after an edit with %s", async reason => {
  const s = renewableSetup();
  await s.read();
  s.setTime(initial + 5 * MINUTE);
  s.change();
  if (reason.startsWith("a withdrawal")) s.remove();
  if (reason === "a clock change") s.setTime(initial + 10 * MINUTE);
  if (reason === "a clock change") s.setUntil(initial + 20 * MINUTE);
  if (reason === "a take-down in the catalog") {
    const answer = s.isDecisionCurrent.getMockImplementation()!;
    s.isDecisionCurrent.mockImplementation(async (...asked) => {
      s.readWithdrawal.mockResolvedValue({ pageId: "contact", operationId: "A".repeat(20), sourceVersion: 7,
        revision: 9, ownedPaths: ["/contact/"], verifiedAt: initial });
      return answer(...asked);
    });
    expect((await s.read())[0]).toBe(410);
  } else {
    const worker = reason.startsWith("no way")
      ? createNoBuildPageWorker({ target, rendererSha, rendererReady: true, cache: s.cache, getDecision: s.getDecision,
        isDecisionCurrent: s.isDecisionCurrent, renderContext: s.renderContext, render: s.render,
        readWithdrawal: s.readWithdrawal, fetchAsset: s.fetchAsset, now: () => new Date(initial + 5 * MINUTE) })
      : s.worker();
    const reply = (await worker.fetch(request("", reason === "a reload" ? { headers: { "cache-control": "max-age=0" } } : {})))!;
    expect(reply.headers.get("x-njpbs-page-cache")).toBe("miss");
    expect(await reply.text()).not.toContain("revision 1");
  }
  expect(s.behind()).toBe(0);
});

it("never serves a stored page past its clock change", async () => {
  const s = reuseSetup();
  s.setUntil(initial + 90_000);
  await s.read();
  s.setTime(initial + 90_000 - 1);
  expect(await s.read()).toEqual([200, "hit", "revision 1"]);
  await s.settle();
  // A Post or banner starts now. No document changed, so the digest is the same.
  s.setTime(initial + 90_000);
  s.setUntil(initial + 90_000 + 10 * MINUTE);
  s.getDecision.mockClear();
  s.isDecisionCurrent.mockClear();
  expect(await s.read()).toEqual([200, "miss", "revision 1"]);
  expect([s.getDecision.mock.calls.length, s.isDecisionCurrent.mock.calls.length]).toEqual([2, 0]);
});

it("runs the full check when the clock change comes during the question", async () => {
  const s = reuseSetup();
  s.setUntil(initial + 90_000);
  await s.read();
  s.setTime(initial + 89_999);
  s.isDecisionCurrent.mockImplementation(async () => {
    s.setTime(initial + 90_000);
    s.setUntil(initial + 90_000 + 10 * MINUTE);
    return true;
  });
  s.getDecision.mockClear();
  expect((await s.read())[1]).toBe("miss");
  expect(s.getDecision).toHaveBeenCalled();
});

it.each(["no", "an error", "a wrong answer", "an unreadable withdrawal catalog", "no way to work behind the reply"])(
  "runs the full check first after %s", async reason => {
    const s = reuseSetup();
    await s.read();
    s.setTime(initial + 5 * MINUTE);
    s.getDecision.mockClear();
    if (reason === "no") s.isDecisionCurrent.mockResolvedValue(false);
    if (reason === "an error") s.isDecisionCurrent.mockRejectedValue(new Error("Origin unavailable"));
    if (reason === "a wrong answer") s.isDecisionCurrent.mockResolvedValue("yes" as never);
    if (reason === "an unreadable withdrawal catalog") s.readWithdrawal.mockRejectedValue(new Error("Catalog unavailable"));
    const worker = reason.startsWith("no way")
      ? createNoBuildPageWorker({ target, rendererSha, rendererReady: true, cache: s.cache, getDecision: s.getDecision,
        isDecisionCurrent: s.isDecisionCurrent, renderContext: s.renderContext, render: s.render,
        readWithdrawal: s.readWithdrawal, fetchAsset: s.fetchAsset, now: () => new Date(initial + 5 * MINUTE) })
      : s.worker();
    expect(await s.read(worker)).toEqual([200, "miss", "revision 1"]);
    expect(s.getDecision).toHaveBeenCalledTimes(2);
  });

it("ends the wait for an answer after two seconds", async () => {
  const s = reuseSetup();
  await s.read();
  s.isDecisionCurrent.mockImplementation(() => new Promise(() => {}));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const reply = s.read();
    while (!s.isDecisionCurrent.mock.calls.length) await new Promise(resolve => setImmediate(resolve));
    s.getDecision.mockClear();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await reply).toEqual([200, "hit", "revision 1"]);
    expect(s.getDecision).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it("keeps a failed check behind the reply away from the visitor and tries again", async () => {
  const s = reuseSetup();
  await s.read();
  s.setTime(initial + 5 * MINUTE);
  s.getDecision.mockRejectedValueOnce(new Error("Origin unavailable"));
  expect(await s.read()).toEqual([200, "hit", "revision 1"]);
  await s.settle();
  expect(await s.read()).toEqual([200, "hit", "revision 1"]);
  expect(s.behind()).toBe(1);
  await s.settle();
});

it.each([["x-njpbs-page-cache-digest", "invalid"], ["x-njpbs-page-cache-reuse-until", String(initial + 16 * MINUTE)],
  ["x-njpbs-page-cache-reuse-until", "soon"]])("ignores unqualified reuse metadata (%s: %s)", async (header, value) => {
  const s = reuseSetup();
  await s.read();
  for (const [key, stored] of s.entries) {
    const headers = new Headers(stored.headers);
    headers.set(header, value);
    s.entries.set(key, new Response(await stored.text(), { headers }));
  }
  s.setTime(initial + 5 * MINUTE);
  expect((await s.read())[1]).toBe("miss");
  expect(s.isDecisionCurrent).not.toHaveBeenCalled();
});

it("keeps the reuse metadata out of the public reply", async () => {
  const s = reuseSetup();
  for (let index = 0; index < 2; index++) {
    const response = (await s.worker().fetch(request()))!;
    expect([...response.headers.keys()].filter(name => /digest|reuse/.test(name))).toEqual([]);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
});

it("starts a new ten-second Home lease after a confirmed digest", async () => {
  const s = await homeSetup();
  const isDecisionCurrent = vi.fn(async () => true);
  const decide = s.getDecision.getMockImplementation()!;
  s.getDecision.mockImplementation(async () => ({ ...(await decide()), decisionDigest: "d".repeat(64),
    decisionReuseUntil: initial + 10 * MINUTE }));
  let time = initial;
  const worker = createNoBuildPageWorker({ target, rendererSha, rendererReady: true, cache: s.cache,
    getDecision: s.getDecision, isDecisionCurrent, render: s.render, readWithdrawal: s.readWithdrawal,
    now: () => new Date(time), waitUntil: () => {}, fetchAsset: async () => new Response("Assets") });
  const read = async () => (await worker.fetch(homeRequest()))!.headers.get("x-njpbs-page-cache");
  expect(await read()).toBe("miss");
  time = initial + 10_000;
  expect(await read()).toBe("hit");
  time = initial + 19_000;
  expect(await read()).toBe("hit");
  expect([s.getDecision.mock.calls.length, isDecisionCurrent.mock.calls.length]).toEqual([2, 1]);
  // A publication purges the witness, so the next request asks the origin again.
  await s.purge();
  expect(await read()).toBe("miss");
});

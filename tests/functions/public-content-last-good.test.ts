// Functions test group: unit
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPublicContentLastGood, lastGoodObjectKey, reportLastGoodRetentionFailure } from "../../workers/src/public-content-last-good";
import { createNoBuildPageWorker } from "../../workers/src/no-build-page-worker";
import { publicationTarget } from "../../functions/lib/publication-target";
import { createTransitionalPostReadWorker } from "../../workers/src/transitional-post-read-worker";
import type { NoBuildPageReply, NoBuildPostReply } from "../../cms-api/src/index";
import { now, publishedPageRead } from "../../site/tests/fixtures/published-pages/fixtures";
import postFixture from "../../site/tests/fixtures/shadow-posts/post.json";
import type { Withdrawal } from "../../workers/src/durable-post-withdrawals";
import type { RecordWithdrawal } from "../../workers/src/durable-record-withdrawals";

const target = publicationTarget("production"), rendererSha = "a".repeat(40);
const html = "<!doctype html><html><body>Verified public Page</body></html>";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const request = (init?: RequestInit) => new Request(`${target.origin}/contact/`, init);
function response(text = html, headers: Record<string, string> = {}) {
  return new Response(text, { headers: { "content-type": "text/html; charset=utf-8",
    "x-njpbs-content-source": "cms-page-no-build", "x-njpbs-renderer-sha": rendererSha, "x-njpbs-code-generation": "1",
    "x-njpbs-html-sha256": sha(text), "x-njpbs-publication-operation": "A".repeat(20), ...headers } });
}
function setup() {
  const entries = new Map<string, { bytes: Uint8Array; metadata: Record<string, string>; etag: string }>();
  let writes = 0;
  const store = {
    async head(key: string) {
      const value = entries.get(key);
      return value ? { size: value.bytes.length, customMetadata: value.metadata, etag: value.etag } : null;
    },
    async put(key: string, bytes: Uint8Array, options: R2PutOptions) {
      const condition = options.onlyIf;
      if (condition && !(condition instanceof Headers)) {
        const before = entries.get(key);
        if (condition.etagMatches && condition.etagMatches !== before?.etag ||
            condition.etagDoesNotMatch === "*" && before) return;
      }
      entries.set(key, { bytes: bytes.slice(), metadata: { ...options.customMetadata }, etag: String(++writes) });
    },
    async get(key: string) {
      const value = entries.get(key);
      return value ? { size: value.bytes.length, customMetadata: value.metadata,
        body: new Response(value.bytes).body! } : null;
    },
  };
  return { entries, store, lastGood: createPublicContentLastGood({ store, target, rendererSha }) };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("retains the complete copy when the viewer consumes the response before R2 metadata arrives", async () => {
  const { lastGood, store } = setup();
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  store.head = async () => { await barrier; return null; };
  const viewer = response();
  const retention = lastGood.store(request(), viewer);
  expect(await viewer.text()).toBe(html);
  release();
  await retention;
  expect(await (await lastGood.read(request(), 1))!.text()).toBe(html);
});

it("skips unchanged HTML without replacing its object, then retains changed verified bytes", async () => {
  const { lastGood, entries } = setup();
  await lastGood.store(request(), response());
  const first = [...entries.values()][0].etag;
  await lastGood.store(request(), response());
  expect([...entries.values()][0].etag).toBe(first);
  const changed = "<!doctype html><html>Changed verified copy</html>";
  await lastGood.store(request(), response(changed));
  expect([...entries.values()][0].etag).not.toBe(first);
  expect(await (await lastGood.read(request(), 1))!.text()).toBe(changed);
});

it("does not overwrite a copy that changed during retention", async () => {
  const { lastGood, store } = setup();
  await lastGood.store(request(), response());
  const head = store.head;
  const concurrent = "<!doctype html><html>Concurrent verified copy</html>";
  let injected = false;
  store.head = async key => {
    const before = await head(key);
    if (!injected) { injected = true; await lastGood.store(request(), response(concurrent)); }
    return before;
  };
  await lastGood.store(request(), response("<!doctype html><html>Earlier verified copy</html>"));
  expect(await (await lastGood.read(request(), 1))!.text()).toBe(concurrent);
});

it("returns verified bytes without expiry or editorial proof and keeps HEAD bodyless", async () => {
  const { lastGood } = setup();
  await lastGood.store(request(), response());
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2040-01-01T00:00:00Z"));
  const retained = await lastGood.read(request(), 1);
  expect(await retained!.text()).toBe(html);
  expect(retained!.headers.get("x-njpbs-content-source")).toBe("r2-last-good");
  expect(retained!.headers.get("cache-control")).toBe("no-store");
  expect(retained!.headers.get("x-njpbs-publication-refresh")).toBe("pending");
  for (const name of ["x-njpbs-publication-operation", "x-njpbs-html-sha256", "x-njpbs-renderer-sha"])
    expect(retained!.headers.has(name)).toBe(false);
  expect(await (await lastGood.read(request({ method: "HEAD" }), 1))!.text()).toBe("");
});

it.each(["body", "digest", "path", "renderer", "schema", "generation"])("refuses a %s mismatch in retained bytes", async change => {
  const { lastGood, entries } = setup();
  await lastGood.store(request(), response());
  const object = [...entries.values()][0];
  if (change === "body") object.bytes = new TextEncoder().encode("<!doctype html><html>Different bytes</html>");
  if (change === "digest") object.metadata.bodyDigest = "b".repeat(64);
  if (change === "path") object.metadata.path = "/about/";
  if (change === "renderer") object.metadata.rendererSha = "b".repeat(40);
  if (change === "schema") object.metadata.schemaVersion = "2";
  if (change === "generation") object.metadata.codeGeneration = "2";
  expect(await lastGood.read(request(), 1)).toBeNull();
});

it.each([
  { method: "POST" }, { headers: { authorization: "synthetic" } }, { headers: { range: "bytes=0-10" } },
])("does not retain or read unsafe requests (%j)", async init => {
  const { lastGood, entries } = setup();
  await lastGood.store(request(init), response());
  expect(entries.size).toBe(0);
  await lastGood.store(request(), response());
  expect(await lastGood.read(request(init), 1)).toBeNull();
});

it.each(["https://preview.example.test/contact/", `${target.origin}/contact/?preview=1`, `${target.origin}/posts/private/`])(
  "does not share storage with an unsafe address: %s", async url => {
    const { lastGood, entries } = setup();
    await lastGood.store(new Request(url), response());
    expect(entries.size).toBe(0);
    expect(await lastGood.read(new Request(url), 1)).toBeNull();
  });

// Consent and analytics cookies and referral queries do not change a public page (#1771).
it("gives readers with a cookie or a referral query the copy, under the plain address", async () => {
  const { lastGood, entries } = setup();
  const campaign = () => new Request(`${target.origin}/contact/?utm_source=newsletter`, { headers: { cookie: "_ga=GA1.1.1.1" } });
  await lastGood.store(campaign(), response());
  expect([...entries.keys()]).toEqual([lastGoodObjectKey(target, rendererSha, 1, "/contact/")]);
  expect(await (await lastGood.read(campaign(), 1))!.text()).toBe(html);
  expect(await (await lastGood.read(request(), 1))!.text()).toBe(html);
});

it("gives such a reader the copy of a Post in an outage, and no copy of a withdrawn one", async () => {
  const { lastGood } = setup();
  await seedPost(lastGood);
  const read = async (options = {}) => (await postWorker(lastGood, options).worker.fetch(
    new Request(`${target.origin}${postPath}?utm_source=newsletter`, { headers: { cookie: "_ga=GA1.1.1.1" } })))!;
  const kept = await read();
  expect([kept.status, kept.headers.get("x-njpbs-content-source")]).toEqual([200, "r2-last-good"]);
  const withdrawn = await read({ readWithdrawal: async () => postMarker });
  expect([withdrawn.status, withdrawn.headers.get("x-njpbs-content-source")]).toEqual([503, null]);
});

it("keeps routes and renderer releases in separate storage identities", async () => {
  const { lastGood, store } = setup();
  await lastGood.store(request(), response());
  expect(await lastGood.read(new Request(`${target.origin}/about/`), 1)).toBeNull();
  const other = createPublicContentLastGood({ store, target, rendererSha: "b".repeat(40) });
  expect(await other.read(request(), 1)).toBeNull();
});

it.each([
  { "content-type": "application/json" }, { "content-range": "bytes 0-10/20" }, { "set-cookie": "synthetic=1" },
  { "x-njpbs-content-source": "assets" }, { "x-njpbs-renderer-sha": "b".repeat(40) },
])("refuses a response without a valid public HTML proof (%j)", async headers => {
  const { lastGood, entries } = setup();
  await lastGood.store(request(), response(html, headers));
  expect(entries.size).toBe(0);
});

it.each([
  ['<script type="module" src="/asset.js"></script>', true],
  ['\n<script type="module" src="/one.js"></script>\n<script type="module" src="/two.js"></script>\n', true],
  ['<script type="module" src="/asset.js">', false],
  ['<script>alert("unexpected inline trailer")</script>', false],
  ['<div>Unexpected trailing markup</div>', false],
  ['<script type="module" src="/asset.js"></script>'.repeat(17), false],
  ['<script type="module" src="/' + 'a'.repeat(64 * 1024) + '"></script>', false],
])("accepts only complete bounded Astro module trailers (%#)", async (trailer, valid) => {
  const { lastGood, entries } = setup();
  const storing = lastGood.store(request(), response(html + trailer));
  if (valid) {
    await storing;
    expect(await (await lastGood.read(request(), 1))!.text()).toBe(html + trailer);
  } else {
    await expect(storing).rejects.toThrow("unsupported-html-trailer");
    expect(entries.size).toBe(0);
  }
});

it("refuses a valid document whose trailer differs from the authority's full-body digest", async () => {
  const { lastGood, entries } = setup();
  await expect(lastGood.store(request(), response(html + '<script type="module" src="/asset.js"></script>',
    { "x-njpbs-html-sha256": sha(html) }))).rejects.toThrow("digest-mismatch");
  expect(entries.size).toBe(0);
});

it("keeps the module trailer intact after Unicode text whose lowercase form changes length", async () => {
  const { lastGood } = setup();
  const complete = '<!doctype html><html><body>İzmir</body></HTML>' +
    '<script type="module" src="/layout.js"></script>';
  await lastGood.store(request(), response(complete));
  expect(await (await lastGood.read(request(), 1))!.text()).toBe(complete);
});

it("logs the bounded rejection cause and excludes provider exception text", async () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { lastGood } = setup();
  try { await lastGood.store(request(), response(html + "Unexpected trailer")); }
  catch (error) { reportLastGoodRetentionFailure("page-store", error); }
  expect(log).toHaveBeenLastCalledWith("public-last-good-retention", {
    outcome: "failed", stage: "page-store", reason: "unsupported-html-trailer",
  });
  reportLastGoodRetentionFailure("post-store", new Error("SYNTHETIC-CREDENTIAL-MUST-NOT-LOG"));
  expect(log).toHaveBeenLastCalledWith("public-last-good-retention", {
    outcome: "failed", stage: "post-store", reason: "unavailable",
  });
});

it("never lets HEAD, partial HTML, an error or an oversized body replace a verified copy", async () => {
  const { lastGood } = setup();
  await lastGood.store(request(), response());
  await lastGood.store(request({ method: "HEAD" }), response());
  await lastGood.store(request(), new Response("Error", { status: 503 }));
  await lastGood.store(request(), new Response(html, { status: 206, headers: response().headers }));
  await expect(lastGood.store(request(), response("<!doctype html><html>Truncated"))).rejects.toThrow("incomplete-html");
  await expect(lastGood.store(request(), response("x".repeat(4 * 1024 * 1024 + 1)))).rejects.toThrow("oversized-html");
  expect(await (await lastGood.read(request(), 1))!.text()).toBe(html);
});

function outageWorker(lastGood: ReturnType<typeof setup>["lastGood"],
  readWithdrawal: Parameters<typeof createNoBuildPageWorker>[0]["readWithdrawal"] = async () => null,
  publication = async () => Response.json({ schemaVersion: 1, commitSha: rendererSha, generation: 1 })) {
  return createNoBuildPageWorker({ target, rendererSha, rendererReady: true, lastGood, readWithdrawal,
    cache: { async match() {}, async put() {} }, render: async () => "",
    getDecision: async () => { throw new Error("CMS RPC unavailable"); },
    fetchAsset: async request => new URL(request.url).pathname === "/_publication.json"
      ? publication() : new Response("Assets copy") });
}

it("serves the stored copy before Assets during an authority outage", async () => {
  const { lastGood } = setup();
  await lastGood.store(request(), response());
  expect(await (await outageWorker(lastGood).fetch(request()))!.text()).toBe(html);
});

it("keeps copies separate when a new artifact generation uses the same renderer source", async () => {
  const { lastGood } = setup();
  await lastGood.store(request(), response());
  expect(await lastGood.read(request(), 2)).toBeNull();
  const current = "<!doctype html><html>Current generation copy</html>";
  await lastGood.store(request(), response(current, { "x-njpbs-code-generation": "2" }));
  expect(await (await lastGood.read(request(), 2))!.text()).toBe(current);
  expect(await (await lastGood.read(request(), 1))!.text()).toBe(html);
});

it.each([
  { schemaVersion: 1, commitSha: rendererSha, generation: 2 },
  { schemaVersion: 1, commitSha: "b".repeat(40), generation: 1 },
  { schemaVersion: 2, commitSha: rendererSha, generation: 1 },
  { schemaVersion: 1, commitSha: rendererSha, generation: 0 },
  null,
])("keeps current Assets when retained artifact identity is different or unknown (%j)", async identity => {
  const { lastGood } = setup();
  await lastGood.store(request(), response());
  const worker = outageWorker(lastGood, undefined, async () => Response.json(identity));
  expect(await (await worker.fetch(request()))!.text()).toBe("Assets copy");
});

it.each(["unavailable", "malformed", "oversized"])("keeps Assets when its publication identity is %s", async failure => {
  const { lastGood } = setup();
  await lastGood.store(request(), response());
  const worker = outageWorker(lastGood, undefined, async () => {
    if (failure === "unavailable") throw new Error("Assets publication unavailable");
    return new Response(failure === "oversized" ? "x".repeat(64 * 1024 + 1) : "bad JSON");
  });
  expect(await (await worker.fetch(request()))!.text()).toBe("Assets copy");
});

it("bounds a stalled artifact identity read before falling back to Assets", async () => {
  const { lastGood } = setup();
  await lastGood.store(request(), response());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let started!: () => void;
  const barrier = new Promise<void>(resolve => { started = resolve; });
  const worker = outageWorker(lastGood, undefined, async () => {
    started(); return new Promise<Response>(() => {});
  });
  const pending = worker.fetch(request());
  await barrier;
  await vi.advanceTimersByTimeAsync(501);
  expect(await (await pending)!.text()).toBe("Assets copy");
});

it.each(["", "0", "01", "NaN", "9007199254740992"])("refuses an invalid retained code generation: %s", async generation => {
  const { lastGood, entries } = setup();
  await lastGood.store(request(), response(html, { "x-njpbs-code-generation": generation }));
  expect(entries.size).toBe(0);
});

it.each(["before", "during"])("keeps durable withdrawal ahead of stored HTML (%s storage read)", async when => {
  const { lastGood, store } = setup();
  await lastGood.store(request(), response());
  const marker = { pageId: "contact", operationId: "A".repeat(20), sourceVersion: 7,
    revision: 3, ownedPaths: ["/contact/"], verifiedAt: 1234 };
  let withdrawn = when === "before";
  const get = store.get;
  store.get = async key => { const object = await get(key); withdrawn = true; return object; };
  const worker = outageWorker(lastGood, async () => withdrawn ? marker : null);
  const result = await worker.fetch(request());
  expect(result!.status).toBe(503);
  expect(await result!.text()).toBe("Page unavailable");
});

it("refuses static copies when withdrawal state is unknown and keeps Assets when only last-good storage fails", async () => {
  const { lastGood, store } = setup();
  await lastGood.store(request(), response());
  const worker = outageWorker(lastGood, async () => { throw new Error("Withdrawal storage unavailable"); });
  const unknown = (await worker.fetch(request()))!;
  expect(unknown.status).toBe(503);
  expect(await unknown.text()).toBe("Page unavailable");
  store.get = async () => { throw new Error("R2 unavailable"); };
  expect(await (await outageWorker(lastGood).fetch(request()))!.text()).toBe("Assets copy");
});

it.each(["stable", "drift", "storage failure"])("retains only a finally verified Page without delaying the response (%s)", async mode => {
  const { lastGood, entries, store } = setup();
  const pending: Promise<unknown>[] = [];
  const contextDigest = sha("njpbs-public-context-v1:1");
  const decision = { kind: "context-page" as const,
    contextReceipt: { rendererSha, contextRevision: 1, contextDigest, codeGeneration: 1, path: "/contact/", source: "site" as const },
    renderContext: { kind: "published-page-context" as const, pageId: "contact", path: "/contact/", page: null,
      sourceSeal: { rendererSha, contextRevision: 1, contextDigest, codeGeneration: 1 },
      posts: [], assets: [], joinedRecords: [], settings: [], navigationPages: [] } };
  let reads = 0;
  if (mode === "storage failure") store.put = async () => { throw new Error("R2 unavailable"); };
  const worker = createNoBuildPageWorker({ target, rendererSha, rendererReady: true, lastGood,
    waitUntil: task => pending.push(task), readWithdrawal: async () => null,
    cache: { async match() {}, async put() {} }, render: async () => "", renderContext: async () => html,
    getDecision: async () => {
      if (++reads > 1 && mode === "drift") throw new Error("CMS RPC changed during rendering");
      return decision;
    }, fetchAsset: async () => new Response("Assets copy") });
  const result = await worker.fetch(request());
  expect(result!.status).toBe(200);
  expect(await result!.text()).toBe(mode === "drift" ? "Assets copy" : html);
  await Promise.all(pending);
  expect(entries.size).toBe(mode === "stable" ? 1 : 0);
  if (mode === "stable") expect(await (await lastGood.read(request(), 1))!.text()).toBe(html);
});

function postWorker(lastGood: ReturnType<typeof setup>["lastGood"],
  overrides: Partial<Parameters<typeof createTransitionalPostReadWorker>[0]> = {}) {
  const pending: Promise<unknown>[] = [];
  const worker = createTransitionalPostReadWorker({ target, rendererSha, lastGood,
    // A Cache API outage must not prevent fresh CMS authority or R2 fallback.
    cache: { async match() { throw new Error("Cache unavailable"); }, async put() { throw new Error("Cache unavailable"); } },
    render: async () => html, waitUntil: task => pending.push(task),
    readWithdrawal: async () => null, readRecordAuthority: async () => ({ owned: true, withdrawal: null }),
    recordRendererReady: true,
    getDecision: async () => { throw new Error("CMS unavailable"); },
    fetchAsset: async request => new URL(request.url).pathname === "/_publication.json"
      ? Response.json({ schemaVersion: 1, commitSha: rendererSha, generation: 7 }) : new Response("Assets copy"),
    ...overrides });
  return { worker, pending };
}
const postPath = "/posts/shadow-fixture/";
const postReceipt = { schemaVersion: 1 as const, postId: postFixture.document.id, operationId: "A".repeat(20),
  rendererSha, sourceVersion: 7, slug: "shadow-fixture", ownedSlugs: ["shadow-fixture", "old-fixture"],
  generation: 999, visible: true, contextDigest: "b".repeat(64), admissionRevision: 1 };
const postMarker: Withdrawal = { postId: postFixture.document.id, operationId: "B".repeat(20),
  sourceVersion: 8, revision: 1000, ownedSlugs: postReceipt.ownedSlugs, verifiedAt: 1 };
const healthyPostDecision = async (path: string): Promise<NoBuildPostReply> => path === "/_publication.json"
  ? { kind: "receipts", catalog: { schemaVersion: 1, rendererSha, generation: 999, contextDigest: "b".repeat(64),
    admissionRevision: 1, posts: [postReceipt] } }
  : { kind: "post", receipt: postReceipt, published: postFixture };

it("retains an actual Post response under its code artifact generation and serves it during an authority outage", async () => {
  const { lastGood, entries } = setup();
  let releaseIdentity!: () => void;
  const identityBarrier = new Promise<void>(resolve => { releaseIdentity = resolve; });
  const healthy = postWorker(lastGood, { getDecision: healthyPostDecision, fetchAsset: async () => {
    await identityBarrier;
    return Response.json({ schemaVersion: 1, commitSha: rendererSha, generation: 7 });
  } });
  const fetching = healthy.worker.fetch(new Request(target.origin + postPath));
  releaseIdentity();
  const original = await fetching;
  expect(original!.headers.get("x-njpbs-content-source")).toBe("cms-no-build");
  expect(original!.headers.get("x-njpbs-code-generation")).toBe("7");
  expect(await original!.text()).toBe(html);
  await Promise.all(healthy.pending);
  expect(entries.size).toBe(1);
  expect([...entries.values()][0].metadata.codeGeneration).toBe("7");
  expect(await lastGood.read(new Request(target.origin + postPath), 999)).toBeNull();
  const fallback = await postWorker(lastGood).worker.fetch(new Request(target.origin + postPath));
  expect(await fallback!.text()).toBe(html);
  expect(fallback!.headers.get("x-njpbs-content-source")).toBe("r2-last-good");
  expect(fallback!.headers.has("x-njpbs-publication-operation")).toBe(false);
});

it("labels the live Post artifact generation even without a retention binding", async () => {
  const { lastGood } = setup();
  const healthy = postWorker(lastGood, { getDecision: healthyPostDecision, lastGood: undefined });
  const original = await healthy.worker.fetch(new Request(target.origin + postPath));
  expect(original!.headers.get("x-njpbs-code-generation")).toBe("7");
  expect(original!.headers.get("x-njpbs-code-generation")).not.toBe(String(postReceipt.generation));
  expect(await original!.text()).toBe(html);
  await Promise.all(healthy.pending);
});

it("bounds a stalled Post artifact read and preserves HTML without a false warm certificate", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { lastGood, entries } = setup();
  let started!: () => void;
  const barrier = new Promise<void>(resolve => { started = resolve; });
  const healthy = postWorker(lastGood, { getDecision: healthyPostDecision, fetchAsset: async () => {
    started(); return new Promise<Response>(() => {});
  } });
  const fetching = healthy.worker.fetch(new Request(target.origin + postPath));
  await barrier;
  await vi.advanceTimersByTimeAsync(501);
  const original = await fetching;
  expect(original!.headers.has("x-njpbs-code-generation")).toBe(false);
  expect(await original!.text()).toBe(html);
  await Promise.all(healthy.pending);
  expect(entries.size).toBe(0);
  expect(log).toHaveBeenCalledWith("public-last-good-retention", {
    outcome: "failed", stage: "artifact-identity", reason: "unavailable",
  });
});

it.each(["unavailable", "different"])("keeps a receipt-derived code Post generation when Assets is %s", async mode => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { lastGood, entries } = setup();
  const healthy = postWorker(lastGood, { getDecision: async () => ({ kind: "pass" }),
    readCodePost: async () => response(html, { "x-njpbs-content-source": "cms-code-post-context",
      "x-njpbs-code-generation": "7", "x-njpbs-code-receipt-sha256": "c".repeat(64) }),
    fetchAsset: async request => {
      if (new URL(request.url).pathname === "/_content-status.json") return Response.json({
        schemaVersion: 1, commitSha: rendererSha, generation: 7, buildBatchId: "cms-" + "A".repeat(20),
        routes: [{ path: postPath, source: "cms", recordContext: true, contentKey: "b".repeat(64), sourceVersion: 7 }],
      });
      if (mode === "unavailable") throw new Error("Fixture identity unavailable");
      return Response.json({ schemaVersion: 1, commitSha: rendererSha, generation: 8 });
    } });
  const original = await healthy.worker.fetch(new Request(target.origin + postPath));
  expect(original!.headers.get("x-njpbs-content-source")).toBe("cms-code-post-context");
  expect(original!.headers.get("x-njpbs-code-generation")).toBe("7");
  expect(original!.headers.get("x-njpbs-code-receipt-sha256")).toBe("c".repeat(64));
  expect(await original!.text()).toBe(html);
  await Promise.all(healthy.pending);
  expect(entries.size).toBe(0);
  expect(log).toHaveBeenCalledWith("public-last-good-retention", {
    outcome: "failed", stage: "artifact-identity", reason: mode === "different" ? "identity-mismatch" : "unavailable",
  });
});

it.each(["programs", "shows", "events"])("retains verified %s detail bytes with the original publisher unchanged", async familyPath => {
  const { lastGood, entries } = setup();
  const path = `/${familyPath}/existing-record/`, family = familyPath === "events" ? "events" : "programs";
  const healthy = postWorker(lastGood, { getDecision: async () => ({ kind: "background", status: 200,
    bytes: Buffer.from(html).toString("base64"), headers: { "content-type": "text/html; charset=utf-8",
      "x-njpbs-background-renderer-sha": rendererSha, "x-njpbs-background-context-sha256": "b".repeat(64),
      "x-njpbs-background-state": "current", "x-njpbs-public-context-revision": "1",
      "x-njpbs-record-id": "existing-record", "x-njpbs-record-family": family,
      "x-njpbs-record-generation": "999", "x-njpbs-record-visible": "true" } }) });
  const original = await healthy.worker.fetch(new Request(target.origin + path));
  expect(original!.status).toBe(200);
  expect(original!.headers.get("x-njpbs-html-sha256")).toBe(sha(html));
  expect(await original!.text()).toBe(html);
  await Promise.all(healthy.pending);
  expect(entries.size).toBe(1);
  const fallback = await postWorker(lastGood).worker.fetch(new Request(target.origin + path));
  expect(await fallback!.text()).toBe(html);
  expect(fallback!.headers.get("x-njpbs-content-source")).toBe("r2-last-good");
  expect(fallback!.headers.has("x-njpbs-record-id")).toBe(false);
});

async function seedPost(lastGood: ReturnType<typeof setup>["lastGood"]) {
  await lastGood.store(new Request(target.origin + postPath), response(html, {
    "x-njpbs-content-source": "cms-no-build", "x-njpbs-code-generation": "7" }));
}

const routeHtml = "<!doctype html><html><body>Route version</body></html>";
function routeAt(sourceVersion: number): NoBuildPostReply {
  const published = structuredClone(postFixture);
  published.document.published.sourceVersion = sourceVersion;
  return { kind: "post", receipt: { ...postReceipt, sourceVersion }, published };
}
// #1061: when the whole-site catalog read fails, the Post's own decision
// answers, but never with an older version than R2 and never for an unpublished Post.
it.each([
  ["a newer route", routeAt(8), routeHtml],
  ["an equal route", routeAt(7), routeHtml],
  ["an older route", routeAt(6), html],
  ["a copy of unknown version", routeAt(8), html, null],
  ["an unowned route", { kind: "pass" }, html],
  ["a refused owner", null, html],
  ["an unpublished Post", { kind: "gone", receipt: { ...postReceipt, visible: false } }, ""],
] as [string, NoBuildPostReply | null, string, string | null | undefined][])("arbitrates %s with R2 while the catalog is unavailable", async (_, reply, body, retained = "7") => {
  const { lastGood } = setup();
  await lastGood.store(new Request(target.origin + postPath), response(html, {
    "x-njpbs-content-source": "cms-no-build", "x-njpbs-code-generation": "7", ...(retained ? { "x-njpbs-source-version": retained } : {}) }));
  const { worker } = postWorker(lastGood, { render: async () => routeHtml, getDecision: async path => {
    if (path === "/_publication.json" || !reply) throw new Error("CMS unavailable");
    return structuredClone(reply);
  } });
  const result = await worker.fetch(new Request(target.origin + postPath));
  expect(result!.status).toBe(reply?.kind === "gone" ? 410 : 200);
  expect(await result!.text()).toBe(body);
  expect(result!.headers.get("x-njpbs-content-source")).toBe(body === html ? "r2-last-good" : "cms-no-build");
});

it("lets a fresh Post decision answer when the catalog and withdrawal reads both fail", async () => {
  const { lastGood } = setup();
  await lastGood.store(new Request(target.origin + postPath), response(html, {
    "x-njpbs-content-source": "cms-no-build", "x-njpbs-code-generation": "7", "x-njpbs-source-version": "7" }));
  const { worker } = postWorker(lastGood, { render: async () => routeHtml,
    readWithdrawal: async () => { throw new Error("Withdrawal storage unavailable"); },
    getDecision: async path => {
      if (path === "/_publication.json") throw new Error("CMS unavailable");
      return routeAt(8);
    } });
  const result = await worker.fetch(new Request(target.origin + postPath));
  expect(result!.status).toBe(200);
  expect(await result!.text()).toBe(routeHtml);
});

it("keeps a verified republish redirect from the withdrawal recheck during a catalog outage", async () => {
  const { lastGood } = setup();
  await lastGood.store(new Request(target.origin + postPath), response(html, {
    "x-njpbs-content-source": "cms-no-build", "x-njpbs-code-generation": "7", "x-njpbs-source-version": "7" }));
  const renamed = { ...postReceipt, slug: "renamed-fixture", ownedSlugs: [...postReceipt.ownedSlugs, "renamed-fixture"],
    sourceVersion: 9, generation: postMarker.revision + 1 };
  let routeReads = 0, withdrawalReads = 0;
  const { worker } = postWorker(lastGood, { render: async () => routeHtml,
    // A withdrawal and a renaming republish land after the first marker read.
    readWithdrawal: async () => ++withdrawalReads > 1 ? postMarker : null,
    getDecision: async path => {
      if (path === "/_publication.json") throw new Error("CMS unavailable");
      return ++routeReads === 1 ? routeAt(8) : { kind: "alias", location: "/posts/renamed-fixture/", receipt: renamed };
    } });
  const result = await worker.fetch(new Request(target.origin + postPath));
  expect(result!.status).toBe(308);
  expect(result!.headers.get("location")).toContain("/posts/renamed-fixture/");
});

it("needs fresh Post authority when the withdrawal recheck fails during a catalog outage", async () => {
  const { lastGood } = setup();
  const entries = new Map<string, Response>();
  let clock = Date.parse("2026-12-03T12:00:00Z"), healthy = true, withdrawalReads = 0;
  const { worker, pending } = postWorker(lastGood, { now: () => clock,
    cache: { async match(key) { return entries.get((key as Request).url)?.clone(); },
      async put(key, value) { entries.set((key as Request).url, value.clone()); } },
    readWithdrawal: async () => {
      if (!healthy && ++withdrawalReads > 1) throw new Error("Withdrawal storage unavailable");
      return null;
    },
    getDecision: async path => {
      if (healthy) return healthyPostDecision(path);
      throw new Error("CMS unavailable");
    } });
  expect((await worker.fetch(new Request(target.origin + postPath)))!.status).toBe(200);
  await Promise.all(pending.splice(0));
  // The stored route is past its fresh time and inside its stale window,
  // and the catalog read starts cold and fails.
  for (const key of entries.keys()) if (new URL(key).searchParams.get("kind") === "catalog") entries.delete(key);
  clock += 11_000;
  healthy = false;
  const result = await worker.fetch(new Request(target.origin + postPath));
  expect(result!.status).toBe(503);
  expect(await result!.text()).not.toBe(html);
});

it.each(["before", "during"])("keeps a durable Post withdrawal ahead of R2 (%s storage read)", async when => {
  const { lastGood, store } = setup();
  await seedPost(lastGood);
  let marker: Withdrawal | null = when === "before" ? postMarker : null;
  const get = store.get;
  store.get = async key => { const object = await get(key); marker = postMarker; return object; };
  const { worker } = postWorker(lastGood, { readWithdrawal: async () => marker });
  const result = await worker.fetch(new Request(target.origin + postPath));
  expect(result!.status).toBe(503);
  expect(result!.headers.get("x-njpbs-content-source")).toBeNull();
  expect(await result!.text()).toBe("Content is being updated.");
});

// #114: a copy answers for a Post that was withdrawn once only when the CMS confirmed the Post public again
// after its newest withdrawal. The copy names that withdrawal.
describe("a Post that was withdrawn once, while the CMS is silent", () => {
  const second: Withdrawal = { ...postMarker, operationId: "C".repeat(20), sourceVersion: 10, revision: 1002 };
  const page = (text: string) => `<!doctype html><html><body>${text}</body></html>`;
  const publicAt = (generation: number, sourceVersion: number): NoBuildPostReply => {
    const published = structuredClone(postFixture);
    published.document.published.sourceVersion = sourceVersion;
    return { kind: "post", receipt: { ...postReceipt, generation, sourceVersion }, published };
  };
  function story(overrides: Parameters<typeof postWorker>[1] = {}) {
    const { lastGood, entries, store } = setup();
    const state = { marker: null as Withdrawal | null, reply: null as NoBuildPostReply | null, text: "" };
    const { worker, pending } = postWorker(lastGood, {
      render: async () => page(state.text), readWithdrawal: async () => state.marker,
      getDecision: async path => {
        if (!state.reply) throw new Error("CMS unavailable");
        return path === "/_publication.json" ? healthyPostDecision(path) : structuredClone(state.reply);
      }, ...overrides });
    const read = async (next: Partial<typeof state>) => {
      Object.assign(state, next);
      const result = (await worker.fetch(new Request(target.origin + postPath)))!;
      const text = await result.text();
      await Promise.all(pending.splice(0));
      return { status: result.status, text, source: result.headers.get("x-njpbs-content-source") };
    };
    return { read, state, entries, store };
  }
  const refused = { status: 503, text: "Content is being updated.", source: null };
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); });

  it("shows the copy from after the republish, and refuses it after a new withdrawal", async () => {
    const { read } = story();
    expect(await read({ marker: postMarker, reply: publicAt(1001, 9), text: "Public again" }))
      .toEqual({ status: 200, text: page("Public again"), source: "cms-no-build" });
    expect(await read({ reply: null })).toEqual({ status: 200, text: page("Public again"), source: "r2-last-good" });
    expect(await read({ marker: second })).toEqual(refused);
  });

  it("refuses a copy from before the withdrawal, also after a republish with an edit that it did not read", async () => {
    const { read } = story();
    expect((await read({ reply: publicAt(999, 7), text: "Before" })).status).toBe(200);
    expect(await read({ marker: postMarker, reply: null })).toEqual(refused);
    // The first read of the edit replaces the old copy.
    expect((await read({ reply: publicAt(1001, 9), text: "Edited" })).text).toBe(page("Edited"));
    expect(await read({ reply: null })).toEqual({ status: 200, text: page("Edited"), source: "r2-last-good" });
  });

  it("names the withdrawal also when the republished bytes did not change", async () => {
    const { read, entries } = story();
    await read({ reply: publicAt(999, 7), text: "Same" });
    await read({ marker: postMarker, reply: publicAt(1001, 9) });
    expect([...entries.values()].map(({ metadata }) => metadata.republishedAfter)).toEqual([postMarker.operationId]);
    expect((await read({ reply: null })).source).toBe("r2-last-good");
  });

  it("refuses an answer from between two withdrawals that is stored after the second", async () => {
    const { read, state, store } = story();
    const put = store.put;
    store.put = async (...args) => { state.marker = second; await put(...args); };
    expect((await read({ marker: postMarker, reply: publicAt(1001, 9), text: "Between" })).status).toBe(200);
    // The CMS still gives the answer from between the two withdrawals.
    expect((await read({})).status).toBe(410);
    expect(await read({ reply: null })).toEqual(refused);
  });

  it("refuses the copy when the CMS reported the Post gone in a read that another publication ended", async () => {
    let ended = false;
    const { read } = story({ cache: { async match() {}, async put() { if (!ended) throw new Error("Cache unavailable"); } } });
    await read({ marker: postMarker, reply: publicAt(1001, 9), text: "Public again" });
    ended = true;
    // Every read now loses its fence. A public answer allows the copy; an absence does not.
    expect((await read({})).source).toBe("r2-last-good");
    expect(await read({ reply: { kind: "gone", receipt: { ...postReceipt, visible: false, generation: 1002 } } }))
      .toEqual(refused);
  });

  it("answers 410 when the content record says unpublished before the new withdrawal has its entry", async () => {
    let unpublished = false;
    const { read } = story({ readAbsence: async () => unpublished });
    await read({ marker: postMarker, reply: publicAt(1001, 9), text: "Public again" });
    expect((await read({ reply: null })).source).toBe("r2-last-good");
    unpublished = true;
    expect(await read({})).toEqual({ status: 410, text: "", source: "current-owner-withdrawal" });
  });

  it("shows the copy when the page of a public Post cannot be built", async () => {
    let broken = false;
    const { read } = story({ render: async () => { if (broken) throw new Error("Renderer failed"); return page("Public again"); } });
    await read({ marker: postMarker, reply: publicAt(1001, 9) });
    broken = true;
    expect((await read({})).source).toBe("r2-last-good");
    expect(await read({ marker: second })).toMatchObject({ status: 410 });
  });

  it("refuses the copy when a withdrawal arrives during its read", async () => {
    const { read, state, store } = story();
    await read({ marker: postMarker, reply: publicAt(1001, 9), text: "Public again" });
    const get = store.get;
    store.get = async key => { const object = await get(key); state.marker = second; return object; };
    expect(await read({ reply: null })).toEqual(refused);
  });
});

it.each(["new artifact", "HEAD", "query", "credential"])("keeps the Post fallback boundary: %s", async mode => {
  const { lastGood } = setup();
  await seedPost(lastGood);
  const { worker } = postWorker(lastGood, {
    ...(mode === "new artifact" ? { fetchAsset: async request => new URL(request.url).pathname === "/_publication.json"
      ? Response.json({ schemaVersion: 1, commitSha: rendererSha, generation: 8 }) : new Response("Assets copy") } : {}) });
  const result = await worker.fetch(new Request(target.origin + postPath + (mode === "query" ? "?preview=1" : ""), {
    method: mode === "HEAD" ? "HEAD" : "GET", ...(mode === "credential" ? { headers: { authorization: "synthetic" } } : {}) }));
  expect(await result!.text()).toBe(mode === "HEAD" ? "" : "Assets copy");
  expect(result!.headers.get("x-njpbs-content-source")).toBe(mode === "HEAD" ? "r2-last-good" : null);
});

it.each(["Post before", "Post during", "Record before", "Record during"])(
  "refuses Assets and last-good copies when withdrawal state is unknown (%s storage read)", async mode => {
  const { lastGood, store } = setup();
  await seedPost(lastGood);
  const recordPath = "/programs/existing-record/";
  await lastGood.store(new Request(target.origin + recordPath), response(html, { "x-njpbs-code-generation": "7",
    "x-njpbs-background-state": "current", "x-njpbs-background-renderer-sha": rendererSha,
    "x-njpbs-record-id": "existing-record", "x-njpbs-record-family": "programs", "x-njpbs-record-visible": "true" }));
  let unknown = mode.endsWith("before");
  const get = store.get;
  store.get = async key => { const object = await get(key); unknown = true; return object; };
  const assetPaths: string[] = [];
  const read = async () => { if (unknown) throw new Error("Durable withdrawal manifest is invalid"); return null; };
  const { worker } = postWorker(lastGood, {
    ...(mode.startsWith("Post") ? { readWithdrawal: read }
      : { readRecordAuthority: async () => { await read(); return { owned: true, withdrawal: null }; } }),
    fetchAsset: async request => {
      assetPaths.push(new URL(request.url).pathname);
      return new URL(request.url).pathname === "/_publication.json"
        ? Response.json({ schemaVersion: 1, commitSha: rendererSha, generation: 7 }) : new Response("Assets copy");
    } });
  for (const method of ["GET", "HEAD"]) {
    const result = await worker.fetch(new Request(target.origin + (mode.startsWith("Post") ? postPath : recordPath), { method }));
    expect(result!.status).toBe(503);
    expect(result!.headers.get("cache-control")).toBe("no-store");
    expect(await result!.text()).not.toContain(html);
  }
  expect(assetPaths.filter(path => path !== "/_publication.json")).toEqual([]);
});

it.each(["known", "unknown"])("does not return an old record when withdrawal arrives during the stored-copy read (%s final read)", async final => {
  const { lastGood, store } = setup();
  const path = "/programs/existing-record/";
  await lastGood.store(new Request(target.origin + path), response(html, { "x-njpbs-code-generation": "7",
    "x-njpbs-background-state": "current", "x-njpbs-background-renderer-sha": rendererSha,
    "x-njpbs-record-id": "existing-record", "x-njpbs-record-family": "programs", "x-njpbs-record-visible": "true" }));
  let marker: RecordWithdrawal | null = null;
  const get = store.get;
  store.get = async key => { const object = await get(key); marker = { recordId: "existing-record", family: "programs",
    operationId: "B".repeat(20), sourceVersion: 8, revision: 1000, ownedPaths: [path], verifiedAt: 1 }; return object; };
  let markerReads = 0;
  const { worker } = postWorker(lastGood, { readRecordAuthority: async () => {
    if (marker && ++markerReads > 1 && final === "unknown") throw new Error("Durable withdrawal manifest is invalid");
    return { owned: true, withdrawal: marker };
  } });
  const result = await worker.fetch(new Request(target.origin + path));
  // The CMS is silent, so the entry cannot say alone that the record is gone (#2429).
  expect(result!.status).toBe(503);
  expect(await result!.text()).not.toContain("Verified");
  if (final === "unknown") expect(markerReads).toBeGreaterThan(1);
});

describe.each(["Page", "Program"])("a %s that was withdrawn once, while the CMS is silent", kind => {
  const page = (text: string) => `<!doctype html><html><body>${text}</body></html>`;
  const path = kind === "Page" ? "/contact/" : "/programs/existing-record/";
  const marker = (operation: string, revision: number) => ({ pageId: "contact", recordId: "existing-record", family: "programs" as const,
    operationId: operation.repeat(20), sourceVersion: 8, revision, ownedPaths: [path], verifiedAt: 1 });
  const first = marker("B", 1000), second = marker("C", 1002);
  const answer = (generation: number, visible = true) => ({ generation, visible });
  type State = { marker: typeof first | null; reply: ReturnType<typeof answer> | null; text: string; lost?: boolean; };
  function harness(readAbsence?: (path: string) => Promise<boolean>) {
    const { lastGood, entries, store } = setup();
    const pending: Promise<unknown>[] = [];
    const state: State = { marker: null, reply: null, text: "" };
    let reads = 0;
    const cms = () => { if (!state.reply) throw new Error("CMS unavailable"); return state.reply; };
    const fetchAsset = async (asset: Request) => new URL(asset.url).pathname === "/_publication.json"
      ? Response.json({ schemaVersion: 1, commitSha: rendererSha, generation: 7 }) : new Response("Assets copy");
    const waitUntil = (task: Promise<unknown>) => { pending.push(task); };
    const create = (ready = true) => kind === "Page"
      ? createNoBuildPageWorker({ target, rendererSha, rendererReady: ready, lastGood, waitUntil, fetchAsset, readAbsence, now: () => now,
          cache: { async match() { return undefined; }, async put() {} }, readWithdrawal: async () => state.marker,
          render: async () => page(state.text),
          getDecision: async (): Promise<NoBuildPageReply> => {
            if (state.lost && ++reads % 2 === 0) throw new Error("CMS stopped during the read");
            const { generation, visible } = cms(), published = publishedPageRead("contact", rendererSha);
            return { kind: visible ? "page" : "gone", ...(visible ? { published } : {}), receipt: { schemaVersion: 1, pageId: "contact",
              operationId: "D".repeat(20), rendererSha, sourceVersion: published.page.sourceVersion, snapshotDigest: "b".repeat(64),
              contextDigest: published.sourceSeal.contextDigest, path, ownedPaths: [path], generation, operationGeneration: generation,
              codeGeneration: 7, visible, admissionRevision: 1 } };
          } })
      : postWorker(lastGood, { waitUntil, fetchAsset, readAbsence, recordRendererReady: ready, authorityScope: {},
          // With working writes and no reads, every answer loses its fence.
          ...(state.lost ? { cache: { async match() { return undefined; }, async put() {} } } : {}),
          readRecordAuthority: async () => ({ owned: true, withdrawal: state.marker }),
          getDecision: async (): Promise<NoBuildPostReply> => {
            const { generation, visible } = cms();
            return { kind: "background", status: visible ? 200 : 410, bytes: visible ? btoa(page(state.text)) : "", headers: {
              ...(visible ? { "content-type": "text/html; charset=utf-8", "x-njpbs-html-sha256": sha(page(state.text)) } : { "cache-control": "no-store" }),
              "x-njpbs-public-context-revision": "1", "x-njpbs-background-context-sha256": "b".repeat(64),
              "x-njpbs-background-renderer-sha": rendererSha, "x-njpbs-background-state": "current",
              "x-njpbs-background-purge-tag": "njpbs-post-background", "x-njpbs-record-id": "existing-record",
              "x-njpbs-record-family": "programs", "x-njpbs-record-generation": String(generation), "x-njpbs-source-version": "9",
              "x-njpbs-record-visible": String(visible) } };
          } }).worker;
    const read = async (next: Partial<State>, ready = true) => {
      Object.assign(state, next);
      // A new Worker each time: no decision from an earlier read counts.
      const result = (await create(ready).fetch(new Request(target.origin + path)))!;
      const text = await result.text();
      await Promise.all(pending.splice(0));
      return { status: result.status, text: text.replace("Page unavailable", "Content is being updated."),
        source: result.headers.get("x-njpbs-content-source") };
    };
    return { read, state, entries, store };
  }
  const refused = { status: 503, text: "Content is being updated.", source: null };
  const copyOf = (text: string) => ({ status: 200, text: page(text), source: "r2-last-good" });

  it("shows the copy from after the republish, and refuses it after a new withdrawal", async () => {
    const { read } = harness();
    expect(await read({ marker: first, reply: answer(1001), text: "Public again" })).toMatchObject({ status: 200, text: page("Public again") });
    expect(await read({ reply: null })).toEqual(copyOf("Public again"));
    // A Worker whose renderer does not match its release cannot ask the CMS either.
    expect(await read({}, false)).toEqual(copyOf("Public again"));
    expect(await read({ marker: second })).toEqual(refused);
    expect(await read({}, false)).toEqual(refused);
  });

  it("refuses a copy from before the withdrawal, and never uses Assets", async () => {
    const { read } = harness();
    expect((await read({ reply: answer(999), text: "Before" })).status).toBe(200);
    expect(await read({ reply: null })).toEqual(copyOf("Before"));
    expect(await read({ marker: first })).toEqual(refused);
  });

  it("answers 410 for a withdrawn one when the content record can be read", async () => {
    let unpublished = false;
    const { read } = harness(async () => unpublished);
    await read({ marker: first, reply: answer(1001), text: "Public again" });
    expect(await read({ reply: null })).toEqual(copyOf("Public again"));
    unpublished = true;
    expect(await read({})).toMatchObject({ status: 410, text: "" });
  });

  it("refuses the copy when the CMS said gone in a read that did not end", async () => {
    const { read } = harness();
    await read({ marker: first, reply: answer(1001), text: "Public again" });
    // A public answer allows the copy; an absence does not.
    expect(await read({ lost: true })).toEqual(copyOf("Public again"));
    expect(await read({ reply: answer(1002, false) })).toEqual(refused);
  });

  it("answers 410 when the CMS says gone, and when its answer is older than the withdrawal", async () => {
    const { read } = harness();
    await read({ marker: first, reply: answer(1001), text: "Public again" });
    expect((await read({ marker: second })).status).toBe(410);
    expect((await read({ reply: answer(1002, false) })).status).toBe(410);
  });

  it("refuses the copy when a withdrawal arrives during its read", async () => {
    const { read, state, store } = harness();
    await read({ marker: first, reply: answer(1001), text: "Public again" });
    const get = store.get;
    store.get = async key => { const object = await get(key); state.marker = second; return object; };
    expect(await read({ reply: null })).toEqual(refused);
  });
});

describe("a Program that the CMS called not public in an earlier read", () => {
  const path = "/programs/existing-record/", operationId = "B".repeat(20);
  const page = (text: string) => `<!doctype html><html><body>${text}</body></html>`;
  const reply = (generation: number, visible: boolean): NoBuildPostReply => ({ kind: "background", status: visible ? 200 : 410,
    bytes: visible ? btoa(page("Public again")) : "", headers: {
      ...(visible ? { "content-type": "text/html; charset=utf-8", "x-njpbs-html-sha256": sha(page("Public again")) } : { "cache-control": "no-store" }),
      "x-njpbs-public-context-revision": "1", "x-njpbs-background-context-sha256": "b".repeat(64),
      "x-njpbs-background-renderer-sha": rendererSha, "x-njpbs-background-state": "current",
      "x-njpbs-background-purge-tag": "njpbs-post-background", "x-njpbs-record-id": "existing-record", "x-njpbs-record-family": "programs",
      "x-njpbs-record-generation": String(generation), "x-njpbs-source-version": "9", "x-njpbs-record-visible": String(visible) } });
  function harness(readAbsence?: () => Promise<boolean>) {
    const { lastGood } = setup();
    const pending: Promise<unknown>[] = [], stored = new Map<string, Response>();
    const state = { reply: reply(1001, true) as NoBuildPostReply | null, clock: now.getTime(), onEdgeRead: () => {} };
    const fetchAsset = async (asset: Request) => new URL(asset.url).pathname === "/_publication.json"
      ? Response.json({ schemaVersion: 1, commitSha: rendererSha, generation: 7 }) : new Response("Assets copy");
    const { worker } = postWorker(lastGood, { fetchAsset, readAbsence, recordRendererReady: true, authorityScope: {}, now: () => state.clock,
      waitUntil: (task: Promise<unknown>) => { pending.push(task); },
      cache: { async match(key: Request) { if (key.url.includes("__background=")) state.onEdgeRead(); return stored.get(key.url)?.clone(); },
        async put(key: Request, value: Response) { stored.set(key.url, value); } },
      readRecordAuthority: async () => ({ owned: true, withdrawal: { recordId: "existing-record", family: "programs", operationId,
        sourceVersion: 8, revision: 1000, ownedPaths: [path], verifiedAt: 1 } }),
      getDecision: async () => { if (!state.reply) throw new Error("CMS unavailable"); return state.reply; } });
    const read = async () => {
      const result = (await worker.fetch(new Request(target.origin + path)))!;
      const text = await result.text();
      while (pending.length) await Promise.allSettled(pending.splice(0));
      return { status: result.status, text };
    };
    return { read, state, purge: () => stored.clear() };
  }

  it("shows no copy when another publication ends that read and the CMS stops", async () => {
    const { read, state, purge } = harness();
    expect(await read()).toEqual({ status: 200, text: page("Public again") });
    purge();
    state.reply = reply(1002, false);
    let ended = false;
    state.onEdgeRead = () => { if (state.reply) { ended = true; state.reply = null; purge(); } };
    expect((await read()).status).toBe(503);
    expect(ended).toBe(true);
  });

  it.each([[true, 410], [false, 503]])("answers from the content record while the read waits for its retry (unpublished: %s)", async (unpublished, status) => {
    const { read, state, purge } = harness(async () => unpublished);
    await read();
    purge();
    state.reply = reply(1002, false);
    expect((await read()).status).toBe(410);
    state.reply = null;
    state.clock += 11_000;
    await read();
    expect((await read()).status).toBe(status);
  });
});

it.each(["stale", "old renderer", "wrong family", "hidden"])("does not retain a record with %s proof", async mode => {
  const { lastGood, entries } = setup();
  await lastGood.store(new Request(target.origin + "/programs/existing-record/"), response(html, {
    "x-njpbs-background-state": mode === "stale" ? "stale" : "current",
    "x-njpbs-background-renderer-sha": mode === "old renderer" ? "b".repeat(40) : rendererSha,
    "x-njpbs-background-assets": "verified", "x-njpbs-record-id": "existing-record",
    "x-njpbs-record-family": mode === "wrong family" ? "events" : "programs",
    "x-njpbs-record-visible": mode === "hidden" ? "false" : "true" }));
  expect(entries.size).toBe(0);
});

it("keeps a current alias redirect without retaining its old route", async () => {
  const { lastGood, entries } = setup();
  const { worker, pending } = postWorker(lastGood, { getDecision: async (path): Promise<NoBuildPostReply> =>
    path === "/_publication.json" ? { kind: "receipts", catalog: { schemaVersion: 1, rendererSha, generation: 999,
      contextDigest: "b".repeat(64), admissionRevision: 1, posts: [postReceipt] } }
      : { kind: "alias", receipt: postReceipt, location: postPath } });
  const result = await worker.fetch(new Request(target.origin + "/posts/old-fixture/"));
  expect(result!.status).toBe(308);
  expect(result!.headers.get("location")).toBe(postPath);
  await Promise.all(pending);
  expect(entries.size).toBe(0);
});

it.each([
  ["Post", "/posts/story/", { "x-njpbs-content-source": "cms-no-build" }],
  ["record", "/programs/story/", { "x-njpbs-record-family": "programs", "x-njpbs-record-id": "story", "x-njpbs-record-visible": "true",
    "x-njpbs-background-state": "current", "x-njpbs-background-renderer-sha": rendererSha }],
  ["Page", "/contact/", {}],
])("the current owner decides before an older %s copy, and an unreadable owner keeps the outage copy", async (kind, path, headers) => {
  const { lastGood, entries } = setup();
  await lastGood.store(new Request(`${target.origin}${path}`), response(html, headers as Record<string, string>));
  expect(entries.size).toBe(1);
  let owner: () => Promise<boolean> = async () => false;
  const shared = { target, rendererSha, rendererReady: true, lastGood, readAbsence: (asked: string) => { expect(asked).toBe(path); return owner(); },
    cache: { async match() { return undefined; }, async put() {} }, readWithdrawal: async () => null, render: async () => "",
    // The publisher has not confirmed the removal, so no durable marker exists.
    getDecision: async () => { throw new Error("Public authority unavailable"); } };
  let assetsOnly = false;
  let buildCopy = async () => new Response("Build copy");
  const fetchAsset = async (asset: Request) => new URL(asset.url).pathname === "/_publication.json" && !assetsOnly
    ? Response.json({ schemaVersion: 1, commitSha: rendererSha, generation: 1 }) : buildCopy();
  const read = (method = "GET") => (kind === "Page" ? createNoBuildPageWorker({ ...shared, fetchAsset })
    : createTransitionalPostReadWorker({ ...shared, fetchAsset, waitUntil() {}, authorityScope: {}, recordRendererReady: true,
      readRecordAuthority: async () => ({ owned: true, withdrawal: null }) })).fetch(new Request(`${target.origin}${path}`, { method }));
  for (assetsOnly of [false, true]) {
    owner = async () => true;
    for (const method of ["GET", "HEAD"]) {
      const removed = (await read(method))!;
      expect([removed.status, await removed.text(), removed.headers.get("cache-control")]).toEqual([410, "", "no-store"]);
    }
    const copy = assetsOnly ? "Build copy" : html;
    owner = async () => false;
    expect(await (await read())!.text()).toBe(copy);
    owner = async () => { throw new Error("CMS outage"); };
    expect(await (await read())!.text()).toBe(copy);
  }
  // A late answer still decides, and a check that never answers shows no copy.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    for (const [answer, status] of [[true, 410], [false, 200], [null, 503]] as const) {
      const asked = Promise.withResolvers<void>();
      owner = () => {
        asked.resolve();
        return new Promise(resolve => { if (answer !== null) setTimeout(() => resolve(answer), 9_000); });
      };
      const reading = read();
      await asked.promise;
      await vi.advanceTimersByTimeAsync(answer === null ? 10_000 : 9_000);
      const late = (await reading)!;
      expect(late.status).toBe(status);
      expect(await late.text()).toBe(answer === false ? "Build copy" : "");
      expect(late.headers.get("x-njpbs-unavailable-reason")).toBe(answer === null ? "withdrawal-check-stalled" : null);
    }
    expect(warn).toHaveBeenCalledWith("public-absence-read-stalled", { path });
  } finally {
    warn.mockRestore();
    vi.useRealTimers();
  }
  // A known removal does not depend on the build copy.
  owner = async () => true;
  for (buildCopy of [async () => { throw new Error("Assets outage"); }, () => new Promise<Response>(() => {})])
    expect((await read())!.status).toBe(410);
});

import { expect, it, vi } from "vitest";
import { createTransitionalPostReadWorker } from "../workers/src/transitional-post-read-worker";
import { withoutWithdrawnPosts } from "../workers/src/withdrawn-post-lists";
import type { NoBuildPostReply } from "../cms-api/src/index";
import { recordAsset, recordRead } from "../site/tests/fixtures/published-records/fixtures";
import type { RecordRouteAuthority, RecordWithdrawal } from "../workers/src/durable-record-withdrawals";

const sha = "a".repeat(40), contextDigest = "b".repeat(64), origin = "https://njpbs.org";
const marker: RecordWithdrawal = { recordId: "program-one", family: "programs", operationId: "B".repeat(20),
  sourceVersion: 7, revision: 2, ownedPaths: ["/programs/example/", "/programs/former/", "/shows/example/"], verifiedAt: 1234 };
function harness(ready = true, lists = false, readAbsence?: () => Promise<boolean>) {
  const entries = new Map<string, Response>(), responses = new Set<Response>();
  const pending: Promise<unknown>[] = [];
  let authority: RecordRouteAuthority | null = { owned: true, withdrawal: null }, failed = false, unknown = false, calls = 0, authorityReads = 0;
  // A gated read waits until the test releases it.
  let gated = false;
  const waiting: ((release: () => void) => void)[] = [], started: (() => void)[] = [];
  let asset = () => new Response("Retained static Assets", { headers: { "content-type": "text/html" } });
  let afterDecision: (() => void) | undefined;
  let reply: NoBuildPostReply | undefined;
  let rendered = 0, listFails = false, liveReads = 0;
  let live: () => Promise<NoBuildPostReply> = async () => { throw new Error("No live list"); };
  let list: (titles: string, path: string) => string = titles => `<!doctype html><html><main>${titles}</main></html>`;
  const asked = new Map<string, unknown>();
  // The last prepared list, whatever its age.
  let retained: NoBuildPostReply = { kind: "background", status: 200, bytes: btoa("<!doctype html><html><main>Last prepared list</main></html>"),
    headers: { "content-type": "text/html; charset=utf-8", "x-njpbs-public-context-revision": "4",
      "x-njpbs-background-context-sha256": contextDigest, "x-njpbs-background-renderer-sha": sha, "x-njpbs-background-purge-tag": "njpbs-post-background" } };
  const body = '<!doctype html><html><main>Frozen Program output</main></html>';
  const worker = createTransitionalPostReadWorker({ rendererSha: sha, rendererReady: true, recordRendererReady: ready, readAbsence, authorityScope: {},
    cache: { async match(key) { const value = entries.get(String(key instanceof Request ? key.url : key));
      if (!value) return; const copy = value.clone(); responses.add(copy); return copy; },
    async put(key, value) { entries.set(String(key instanceof Request ? key.url : key), value); responses.add(value); } },
    readRecordAuthority: async path => {
      authorityReads++;
      if (gated) await new Promise<void>(release => { const take = waiting.shift(); if (take) take(release); else started.push(release); });
      if (unknown) throw new Error("Durable withdrawal manifest is invalid");
      return authority && ({ ...authority, withdrawal: marker.ownedPaths.includes(path) ? authority.withdrawal : null });
    },
    async getDecision(path, _method, options): Promise<NoBuildPostReply> {
      if (path === "/posts/" && options && "retainedAggregate" in options) return retained;
      if (path === "/posts/" && options && "liveRecords" in options) { liveReads++; return live(); }
      asked.set(path, options); calls++; if (failed) throw new Error("Authority unavailable"); afterDecision?.();
      if (reply) return reply;
      return { kind: "background", status: 200, bytes: btoa(body), headers: {
        "content-type": "text/html; charset=utf-8", "x-njpbs-public-context-revision": "1",
        "x-njpbs-background-context-sha256": contextDigest, "x-njpbs-background-renderer-sha": sha,
        "x-njpbs-background-purge-tag": "njpbs-post-background", "x-njpbs-record-id": "program-one", "x-njpbs-record-family": "programs",
        "x-njpbs-record-generation": "1", "x-njpbs-source-version": "7", "x-njpbs-record-visible": "true",
      } };
    },
    waitUntil: task => { pending.push(task); }, render: async () => { throw new Error("Record bytes need no Post render"); },
    renderRecord: async content => { rendered++; return `<!doctype html><html><main>${content.programs[0].title}</main></html>`; },
    renderPostIndex: async content => { rendered++; if (listFails) throw new Error("The list did not render");
      return list(content.posts.map(post => post.title).join(), content.target.pagePath); },
    ...(lists ? { readWithdrawnSlugs: async () => ({ withdrawalRevision: 0, slugs: [], postSlugsById: [] }) } : {}),
    fetchAsset: async () => asset(),
  });
  return { worker, body, options: (path: string) => asked.get(path), get rendered() { return rendered; }, get calls() { return calls; }, get authorityReads() { return authorityReads; },
    missingAsset() { asset = () => new Response("Page not found", { status: 404 }); }, setAuthority(value: typeof authority) { authority = value; },
    setReply(value: NoBuildPostReply) { reply = value; }, gateAuthority() { gated = true; }, openAuthority() { gated = false; started.splice(0).forEach(release => release()); },
    nextRead: () => new Promise<() => void>(resolve => { const release = started.shift(); if (release) resolve(release); else waiting.push(resolve); }),
    get liveReads() { return liveReads; }, setLive(value: typeof live) { live = value; }, renderList(value: typeof list) { list = value; },
    // The edge copy of a page ends; the CMS answer stays.
    expireEdge(path: string) { for (const key of entries.keys()) if (key.startsWith(`${origin}${path}?__background=`)) entries.delete(key); },
    // A publication removes each tagged entry.
    purge() { for (const [key, value] of entries) if (value.headers.has("cache-tag")) entries.delete(key); },
    failList() { listFails = true; }, setRetained(value: NoBuildPostReply) { retained = value; }, fail() { failed = true; }, unknown() { unknown = true; }, duringDecision(fn: typeof afterDecision) { afterDecision = fn; },
    request: (path = "/programs/example/", method = "GET") => worker.fetch(new Request(origin + path, { method })),
    async drain() { while (pending.length) await Promise.all(pending.splice(0)); } };
}

it.each(["/programs/", "/shows/", "/programs/example/", "/shows/example/", "/events/example/"])("keeps %s on exact Assets dispatch with zero RPC before activation or ownership", async path => {
  const off = harness(false);
  expect(await off.request(path)).toBeNull(); expect(off.calls).toBe(0);
  const unowned = harness(); unowned.setAuthority({ owned: false, withdrawal: null });
  expect(await unowned.request(path)).toBeNull(); expect(unowned.calls).toBe(0);
});
it("uses the existing authority and body caches for record views", async () => {
  const h = harness();
  const first = await h.request(); expect(first?.status).toBe(200); expect(await first!.text()).toBe(h.body); await h.drain();
  const reads = h.calls;
  const second = await h.request(); expect(await second!.text()).toBe(h.body); expect(h.calls).toBe(reads);
  expect(second!.headers.get("x-njpbs-background-cache")).toBe("HIT");
  expect(second!.headers.get("cache-control")).toBe("no-store");
});
it.each(marker.ownedPaths)("a durable withdrawal wins over cached bytes and static fallback at %s", async path => {
  const h = harness(); await (await h.request(path))!.text(); await h.drain();
  h.setAuthority({ owned: true, withdrawal: marker }); h.fail();
  const response = await h.request(path); expect(response?.status).toBe(410); expect(await response!.text()).toBe("");
  expect(response!.headers.get("x-njpbs-content-source")).toBe("durable-record-withdrawal");
  expect(response!.headers.get("x-njpbs-durable-withdrawal-operation")).toBe(marker.operationId);
  expect(response!.headers.get("x-njpbs-withdrawal-revision")).toBe(String(marker.revision));
});
it("shows no copy of a record that was withdrawn once with a disabled capability and no private RPC", async () => {
  const h = harness(false); h.setAuthority({ owned: true, withdrawal: marker });
  expect((await h.request())?.status).toBe(503); expect(h.calls).toBe(0);
});
it("observes a first durable withdrawal during an in-flight family read", async () => {
  const h = harness(); h.duringDecision(() => h.setAuthority({ owned: true, withdrawal: marker }));
  expect((await h.request())?.status).toBe(410);
});
it("uses existing backend authority when no withdrawal storage is bound", async () => {
  const h = harness(); h.setAuthority(null);
  const response = await h.request();
  expect(response?.status).toBe(200); expect(await response!.text()).toBe(h.body); expect(h.calls).toBeGreaterThan(0);
});
it.each([true, false])("refuses every Record answer when withdrawal state is unknown (renderer ready: %s)", async ready => {
  const h = harness(ready); h.unknown();
  for (const path of [...marker.ownedPaths.filter(path => !path.startsWith("/shows/")), "/events/example/"]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await h.request(path, method);
      expect(response?.status).toBe(503);
      expect(response!.headers.get("cache-control")).toBe("no-store");
      expect(await response!.text()).not.toContain("Retained static Assets");
    }
  }
  // Only the CMS can say that a record is missing; a disabled reader asks nothing.
  expect(h.calls > 0).toBe(ready);
});
it.each(["/programs/example/season/one/", "/shows/a/b", "/events/2025/gala/", "/programs/Not_A_Slug/"])(
  "leaves %s, which no record can own, to Assets without a withdrawal read", async path => {
  const h = harness(); h.unknown();
  expect(await h.request(path)).toBeNull();
  expect([h.authorityReads, h.calls]).toEqual([0, 0]);
});
const missingRecord: NoBuildPostReply = { kind: "background", status: 404, bytes: "", headers: {
  "cache-control": "no-store", "x-njpbs-public-context-revision": "1" } };
it.each([["no renderer", false, undefined], ["an unregistered family", true, { kind: "pass" }], ["a CMS 404", true, missingRecord]] as const)(
  "answers 404 for a missing record address with unknown withdrawal state and %s", async (_name, ready, reply) => {
  const h = harness(ready); h.unknown(); h.missingAsset();
  if (reply) h.setReply(reply as NoBuildPostReply);
  for (const method of ["GET", "HEAD"]) {
    const response = await h.request("/programs/missing/", method);
    expect([response?.status, response!.headers.get("cache-control")]).toEqual([404, "no-store"]);
    expect(await response!.text()).toBe(method === "GET" ? "Page not found" : "");
  }
});
it("answers 404 for a missing record address when withdrawal state fails after the CMS read", async () => {
  const h = harness(); h.missingAsset(); h.setReply(missingRecord);
  h.duringDecision(() => h.unknown());
  expect((await h.request("/programs/missing/"))?.status).toBe(404);
});
it.each(["a live record", "a failed CMS read", "a static copy"])("still answers 503 for unknown withdrawal state with %s", async mode => {
  const h = harness(); h.unknown();
  if (mode !== "a static copy") h.missingAsset(); else h.setReply(missingRecord);
  if (mode === "a failed CMS read") h.fail();
  const response = await h.request("/programs/missing/");
  expect([response?.status, response!.headers.get("x-njpbs-unavailable-reason")]).toEqual([503, "record-withdrawal-unknown"]);
});
// A publication rewrites the record catalog; a read of that key during the
// write is slow, not unknown (v2.5.1 dev probe, /programs/njpbs-news/).
it.each([["a live Program", "/programs/live-one/", 200], ["a withdrawn record", "/programs/example/", 410]] as const)(
  "waits for a slow withdrawal read and answers %s", async (_name, path, status) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const h = harness(); h.setAuthority({ owned: true, withdrawal: marker }); h.gateAuthority();
    const pending = h.request(path);
    const done = pending.then(() => null);
    // Hold each read (before and after the Program read) for 2 s, past the old 500 ms bound.
    for (let release = await Promise.race([h.nextRead(), done]); release; release = await Promise.race([h.nextRead(), done])) {
      await vi.advanceTimersByTimeAsync(2_000);
      release();
    }
    h.openAuthority();
    const response = await pending;
    expect(response?.status).toBe(status);
    if (status === 410) expect(response!.headers.get("x-njpbs-content-source")).toBe("durable-record-withdrawal");
    await h.drain();
  } finally { vi.useRealTimers(); }
});
it("normalizes retained route variants and keeps HEAD empty", async () => {
  const h = harness();
  const response = await h.request("/%2570rograms/example/index.html", "HEAD");
  expect(response?.status).toBe(200); expect(await response!.text()).toBe("");
  h.setAuthority({ owned: true, withdrawal: marker });
  expect((await h.request("/shows/example/index.html"))?.status).toBe(410);
});


it.each([2, 3])("stamps the R2 withdrawal identity on backend generation %s", async generation => {
  const h = harness(); h.setAuthority({ owned: true, withdrawal: marker });
  h.setReply({ kind: "background", status: 410, bytes: "", headers: {
    "cache-control": "no-store", "x-origin-proof": "backend-410",
    "x-njpbs-public-context-revision": "1", "x-njpbs-background-context-sha256": contextDigest,
    "x-njpbs-record-id": "program-one", "x-njpbs-record-family": "programs",
    "x-njpbs-record-generation": String(generation), "x-njpbs-source-version": "7", "x-njpbs-record-visible": "false",
  } });
  const response = await h.request();
  expect(response?.status).toBe(410); expect(await response!.text()).toBe("");
  expect(response!.headers.get("x-origin-proof")).toBe("backend-410");
  expect(response!.headers.get("x-njpbs-durable-withdrawal-operation")).toBe("B".repeat(20));
  expect(response!.headers.get("x-njpbs-withdrawal-revision")).toBe("2");
  await h.drain();
});

type LiveRead = { programKeyArt?: { original: { assetId: string } } };
const liveProgram = (metadata = {}): NoBuildPostReply => {
  const { id: assetId, ...art } = recordAsset(), read = recordRead("programs", sha);
  Object.assign(read.documents[0].published.metadata, metadata);
  return { kind: "record", status: 200, published: { ...read, kind: "published-program",
    programKeyArt: { programId: "program-one", sourceVersion: 6, original: { assetId, ...art }, content: art } }, headers: {
    "x-njpbs-public-context-revision": "4", "x-njpbs-background-purge-tag": "njpbs-post-background",
    "x-njpbs-record-id": "program-one", "x-njpbs-record-family": "programs", "x-njpbs-record-generation": "1",
    "x-njpbs-source-version": "7", "x-njpbs-record-visible": "true" } };
};
const livePath = "/programs/current-program-one/";
it("renders an accepted Program that is newer than its prepared output, and caches it like prepared bytes", async () => {
  const h = harness(); h.setReply(liveProgram({ title: "Edited title" }));
  const first = await h.request(livePath); expect(first?.status).toBe(200); expect(await first!.text()).toContain("Edited title"); await h.drain();
  expect(first!.headers.get("x-njpbs-record-generation")).toBe("1");
  // The publication proof needs this header, so it still waits for the prepared bytes.
  expect(first!.headers.get("x-njpbs-background-state")).toBeNull();
  expect((await h.request(livePath))!.headers.get("x-njpbs-background-cache")).toBe("HIT"); expect(h.rendered).toBe(1);
});
it("renders the list of accepted Programs that is newer than its prepared output", async () => {
  const { programKeyArt, ...read } = liveProgram({ title: "Edited title" }).published as { programKeyArt: unknown };
  const reply: NoBuildPostReply = { kind: "record", status: 200, published: { ...read, kind: "published-program-index", programGridArt: [programKeyArt] },
    headers: { "x-njpbs-public-context-revision": "4", "x-njpbs-background-purge-tag": "njpbs-post-background" } };
  const h = harness(); h.setReply(reply);
  const first = await h.request("/programs/"); expect(first?.status).toBe(200); expect(await first!.text()).toContain("Edited title"); await h.drain();
  expect(first!.headers.get("x-njpbs-background-state")).toBeNull();
  expect((await h.request("/programs/"))!.headers.get("x-njpbs-background-cache")).toBe("HIT"); expect(h.rendered).toBe(1);
  expect(h.options("/programs/")).toMatchObject({ liveRecords: true });
  // One Program's page never takes a list, and the other lists do not ask for one.
  const detail = harness(); detail.setReply({ ...reply, headers: { ...liveProgram().headers } });
  expect(await (await detail.request(livePath))!.text()).toBe("Retained static Assets"); expect(detail.rendered).toBe(0);
  const events = harness(); await events.request("/events/"); expect(events.options("/events/")).not.toHaveProperty("liveRecords");
});
const listDigest = (letter: string) => letter.repeat(64);
/** A prepared list that is older than the newest Post change, and the accepted Posts of that change. */
function listReplies(revision = "4", prepared = "c", title = "New Post") {
  const document = { id: "new-post", status: "published", publiclyVisible: true, deleted: false, publishAt: "2026-10-15T12:00:00.000Z",
    published: { sourceVersion: 1, publishedAt: "2026-10-15T12:00:00.000Z", metadata: { type: "post", slug: "new-post", previousSlugs: [],
      title, date: "2026-10-15", tags: [], locale: "en" }, blocks: [] } };
  const headers = { "x-njpbs-public-context-revision": revision, "x-njpbs-list-revision": revision, "x-njpbs-background-purge-tag": "njpbs-post-background" };
  const live: NoBuildPostReply = { kind: "record", status: 200, headers, published: { kind: "published-post-index", complete: true, documents: [document],
    assets: [], authors: [], partialAuthorIds: [], settings: [], navigationPages: [], sourceSeal: recordRead("programs", sha).sourceSeal } };
  const behind: NoBuildPostReply = { kind: "background", status: 200, bytes: btoa("<!doctype html><html><main>Prepared list</main></html>"),
    headers: { ...headers, "content-type": "text/html; charset=utf-8", "x-njpbs-background-context-sha256": listDigest(prepared),
      "x-njpbs-background-renderer-sha": sha, "x-njpbs-background-state": "stale" } };
  return { live, behind };
}
it("answers with the prepared list at once, and with the newer list when its background copy is ready (#1022)", async () => {
  const { live, behind } = listReplies(); const h = harness(true, true); h.setReply(behind);
  let release = () => {}; h.setLive(() => new Promise(resolve => { release = () => resolve(live); }));
  // The live read does not end, and the reader has the prepared list.
  for (const cache of ["MISS", "HIT"]) {
    const first = await h.request("/posts/"); expect(first?.status).toBe(200); expect(await first!.text()).toContain("Prepared list");
    expect(first!.headers.get("x-njpbs-background-cache")).toBe(cache); expect(first!.headers.get("x-njpbs-list-revision")).toBeNull();
  }
  expect(h.liveReads).toBe(1); expect(h.options("/posts/")).not.toHaveProperty("liveRecords");
  h.setLive(async () => live); release(); await h.drain(); expect(h.rendered).toBe(1);
  // The short edge copy of the prepared list ends, and the ready copy answers without another render.
  h.expireEdge("/posts/");
  for (const cache of ["MISS", "HIT"]) {
    const next = await h.request("/posts/"); expect(next?.status).toBe(200); expect(await next!.text()).toContain("New Post");
    expect(next!.headers.get("x-njpbs-background-cache")).toBe(cache);
    // The publication proof still waits for the prepared bytes.
    expect(next!.headers.get("x-njpbs-background-state")).toBeNull();
  }
  const head = await h.request("/posts/", "HEAD"); expect(head?.status).toBe(200); expect(await head!.text()).toBe("");
  await h.drain(); expect(h.rendered).toBe(1);
});
it("keeps the last ready list over the prepared list that it replaced, and drops it for a newer prepared list", async () => {
  const h = harness(true, true), first = listReplies(), text = async () => (await h.request("/posts/"))!.text();
  h.setReply(first.behind); h.setLive(async () => first.live); await text(); await h.drain();
  // A second Post change: the first ready copy answers until the second one is made.
  const second = listReplies("5", "c", "Second Post"); h.setReply(second.behind); h.setLive(async () => second.live); h.purge();
  expect(await text()).toContain("New Post"); await h.drain(); h.expireEdge("/posts/");
  expect(await text()).toContain("Second Post");
  // An author or menu change moves the public context and not the newest Post change. The copy answers and is renewed.
  const renamed = listReplies("6", "c", "Renamed Post");
  h.setReply({ ...renamed.behind, headers: { ...renamed.behind.headers, "x-njpbs-list-revision": "5" } }); h.setLive(async () => renamed.live); h.purge();
  expect(await text()).toContain("Second Post"); await h.drain(); h.expireEdge("/posts/"); expect(await text()).toContain("Renamed Post");
  // A newer prepared list that is still behind can hold more than the copy.
  const third = listReplies("7", "d"); h.setReply(third.behind); h.setLive(async () => { throw new Error("The read is slow"); }); h.purge();
  expect(await text()).toContain("Prepared list"); await h.drain();
  // The prepared list has the newest change.
  const headers = { ...third.behind.headers }; delete headers["x-njpbs-list-revision"]; h.setReply({ ...third.behind, headers }); h.purge();
  const reads = h.liveReads; expect(await text()).toContain("Prepared list"); await h.drain(); expect(h.liveReads).toBe(reads);
});
it("keeps the prepared list when the newer one cannot be made, and does not try again at once", async () => {
  const { live, behind } = listReplies();
  const broken = harness(true, true); broken.failList(); broken.setLive(async () => live);
  const damaged = harness(true, true); damaged.setLive(async () => ({ ...live, published: { ...(live.published as object), complete: false } }));
  const down = harness(true, true); down.setLive(async () => { throw new Error("Authority unavailable"); });
  const prepared = harness(true, true); prepared.setLive(async () => behind);
  for (const h of [broken, damaged, down, prepared]) {
    h.setReply(behind);
    for (let count = 0; count < 3; count++) {
      const response = await h.request("/posts/"); expect(response?.status).toBe(200); expect(await response!.text()).toContain("Prepared list");
      await h.drain(); h.expireEdge("/posts/");
    }
    expect(h.liveReads).toBe(1);
  }
});
it("makes the author pages with the newer list, and leaves the ones that it cannot make to the full build (#1022)", async () => {
  const { live, behind } = listReplies(); const h = harness(true, true); h.setReply(behind);
  const author = (authorId: string, slug: string) => ({ id: authorId, authorId, slug, displayName: slug, links: {}, photo: null, snapshotVersion: 1, previousSlugs: [], hiddenPostIds: [] });
  const id = (letter: string) => `au_${letter.repeat(32)}`;
  const people = [author(id("a"), "one"), author(id("b"), "broken"), author(id("c"), "archive"), author(id("d"), "two")];
  const read = structuredClone(live.published) as { documents: { published: { metadata: Record<string, unknown> } }[] } & Record<string, unknown>;
  read.documents[0].published.metadata.credits = people.map(({ authorId, slug, displayName }) => ({ kind: "registered", authorId, slug, displayName }));
  h.setLive(async () => ({ ...live, published: { ...read, authors: people, partialAuthorIds: [id("c")] } }));
  h.renderList((titles, path) => { if (path === "/authors/broken/") throw new Error("This page did not render"); return `<!doctype html><html><main>${path} ${titles}</main></html>`; });
  const text = async (path: string) => { const response = await h.request(path); expect(response?.status).toBe(200); return response!.text(); };
  // An author page starts the work too, and its reader does not wait.
  expect(await text("/authors/one/")).toContain("Prepared list"); await h.drain(); h.expireEdge("/authors/one/");
  const reads = h.liveReads; expect(h.rendered).toBe(4);
  expect(await text("/authors/one/")).toContain("/authors/one/ New Post");
  expect(await text("/authors/two/")).toContain("/authors/two/ New Post");
  expect(await text("/posts/")).toContain("/posts/ New Post");
  // A page that failed, an author with archive Posts, and a retired address keep the prepared bytes, and start no more reads.
  for (const slug of ["broken", "archive", "retired"]) expect(await text(`/authors/${slug}/`)).toContain("Prepared list");
  await h.drain(); expect(h.liveReads).toBe(reads); expect(h.rendered).toBe(4);
  // The next change takes the first author out of the byline: the copy with the Post ends, and the other page is renewed.
  const later = listReplies("5", "c", "Second title"), next = structuredClone(read);
  next.documents[0].published.metadata = { ...next.documents[0].published.metadata, title: "Second title",
    credits: (next.documents[0].published.metadata.credits as unknown[]).slice(1) };
  h.setReply(later.behind); h.setLive(async () => ({ ...later.live, published: { ...next, authors: people.slice(1), partialAuthorIds: [id("c")] } })); h.purge();
  expect(await text("/posts/")).toContain("/posts/ New Post"); await h.drain();
  expect(await text("/authors/one/")).toContain("Prepared list");
  expect(await text("/authors/two/")).toContain("/authors/two/ Second title");
});
it("removes a withdrawn Post from a ready list that is older than the withdrawal", async () => {
  const { live, behind } = listReplies(); const h = harness(true, true); h.setReply(behind); h.setLive(async () => live);
  h.renderList(() => '<!doctype html><html><body><ol><li><article><a href="/posts/new-post/">New</a></article></li><li><article><a href="/posts/kept/">Kept</a></article></li></ol></body></html>');
  await h.request("/posts/"); await h.drain();
  const later = listReplies("5").behind;
  h.setReply({ ...later, withdrawn: { revision: 5, posts: [{ postId: "new-post", slugs: ["new-post"] }], pages: [] },
    headers: { ...later.headers, "x-njpbs-background-withdrawal-revision": "5" } });
  h.setLive(async () => { throw new Error("The read is slow"); }); h.purge();
  const response = await h.request("/posts/"); expect(response?.status).toBe(200);
  const text = await response!.text(); expect(text).toContain("/posts/kept/"); expect(text).not.toContain("/posts/new-post/");
});
it("removes a Post card that links to a withdrawn Program from each prepared list (#1022, #1097)", async () => {
  const item = (slug: string, link = "") => `<li><article><a href="/posts/${slug}/">Entry</a>${link}</article></li>`;
  const prepared: NoBuildPostReply = { kind: "background", status: 200, bytes: btoa(`<ol>${item("names-it", '<a href="/programs/gone/">Gone</a>')}${item("kept")}</ol>`),
    withdrawn: { revision: 4, posts: [], pages: ["/programs/gone/"] }, headers: { "content-type": "text/html; charset=utf-8",
      "x-njpbs-public-context-revision": "4", "x-njpbs-background-withdrawal-revision": "4", "x-njpbs-background-context-sha256": contextDigest,
      "x-njpbs-background-renderer-sha": sha, "x-njpbs-background-purge-tag": "njpbs-post-background" } };
  const direct = harness(true, true); direct.setReply(prepared);
  const retained = harness(true, true); retained.setRetained(prepared); retained.failList();
  retained.setReply({ kind: "background", status: 503, headers: { "x-njpbs-unavailable-reason": "background-withdrawal-unverified" } });
  for (const h of [direct, retained]) {
    const response = await h.request("/posts/"); expect(response?.status).toBe(200);
    expect(await response!.text()).toBe(`<ol>${item("kept")}</ol>`);
    expect(h.options("/posts/")).toMatchObject({ withdrawnAddresses: true, withdrawnRecords: true });
  }
});
it("serves the whole prepared list from one read when the CMS names no withdrawal in it (#1022)", async () => {
  // The browse section and an entry with an outside address have no Post address, so a withdrawn Post would remove them.
  const html = '<section data-posts-browse><a href="/posts/">Browse</a></section><ol><li><article><a href="https://example.org/story">Outside</a></article></li></ol>';
  const h = harness(true, true); h.failList();
  h.setReply({ kind: "background", status: 200, bytes: btoa(html), withdrawn: { revision: 4, posts: [], pages: [] },
    headers: { "content-type": "text/html; charset=utf-8", "x-njpbs-public-context-revision": "4", "x-njpbs-background-withdrawal-revision": "4",
      "x-njpbs-background-context-sha256": contextDigest, "x-njpbs-background-renderer-sha": sha, "x-njpbs-background-purge-tag": "njpbs-post-background" } });
  const response = await h.request("/posts/"); expect(response?.status).toBe(200);
  expect(await response!.text()).toBe(html); await h.drain();
  expect((await h.request("/posts/"))!.headers.get("x-njpbs-background-cache")).toBe("HIT"); expect(h.calls).toBe(1);
});
it("keeps a withdrawal ahead of a live Program until a newer generation", async () => {
  const reply = liveProgram({ slug: "example", previousSlugs: [] });
  const h = harness(); h.setReply(reply); h.setAuthority({ owned: true, withdrawal: marker });
  expect((await h.request())?.status).toBe(410);
  const republished = harness(); republished.setAuthority({ owned: true, withdrawal: marker });
  republished.setReply({ ...reply, headers: { ...reply.headers, "x-njpbs-record-generation": "3" } });
  expect((await republished.request())?.status).toBe(200);
});
it("stops a live Program at the deadline of the output that holds its key art", async () => {
  const reply = liveProgram(); reply.headers!["x-njpbs-background-expires-at"] = String(Date.now() - 1);
  const h = harness(); h.setReply(reply);
  expect(await (await h.request(livePath))!.text()).toBe("Retained static Assets");
});
it("keeps the older copy when the reply names another Program, and never waits for prepared key art", async () => {
  const other = liveProgram(); other.headers!["x-njpbs-record-id"] = "program-two";
  const wrong = harness(); wrong.setReply(other);
  expect(await (await wrong.request(livePath))!.text()).toBe("Retained static Assets"); expect(wrong.rendered).toBe(0);
  const art = liveProgram(); (art.published as LiveRead).programKeyArt!.original.assetId = "other";
  const missing = liveProgram(); delete (missing.published as LiveRead).programKeyArt;
  for (const reply of [art, missing]) {
    const h = harness(); h.setReply(reply);
    expect((await h.request(livePath))?.status).toBe(200); expect(h.rendered).toBe(1);
  }
});

it.each([
  ["/programs/", '<li> <a href="/programs/gone/"><h2>Gone</h2></a> </li>', '<li> <a href="/programs/kept/"><h2>Kept</h2></a> </li>'],
  ["/events/", '<li data-start="2026-01-01"><h3><a href="/programs/gone/">Gone</a></h3></li>', '<li data-start="2026-01-02"><h3><a href="/events/kept/">Kept</a></h3></li>'],
  ["/sitemap-0.xml", "<url><loc>https://njpbs.org/programs/gone/</loc></url>", "<url><loc>https://njpbs.org/programs/kept/</loc></url>"],
  ["/feeds/news.xml", "<item><guid>urn:njpbs:content:program:gone</guid><link>https://njpbs.org/programs/gone/</link></item>",
    "<item><guid>urn:njpbs:content:program:kept</guid><link>https://njpbs.org/programs/kept/</link></item>"],
  ["/feeds/news.xml", '<item><guid>urn:njpbs:content:post:a</guid><link>https://njpbs.org/posts/a/</link><content:encoded><![CDATA[<a href="https://njpbs.org/programs/gone/">Gone</a>]]></content:encoded></item>',
    '<item><guid>urn:njpbs:content:post:b</guid><link>https://njpbs.org/posts/b/</link><content:encoded><![CDATA[<a href="https://njpbs.org/programs/kept/">Kept</a>]]></content:encoded></item>'],
])("removes a withdrawn Program or Event from %s by its address (#1097)", async (path, gone, kept) => {
  const nav = '<ul><li><a href="/about/">About</a><ul><li><a href="/watch/">Watch</a></li></ul></li></ul>';
  const response = await withoutWithdrawnPosts(path, new Response(`${nav}<ul>${gone}${kept}</ul>`),
    async () => ({ withdrawalRevision: 4, slugs: new Set(), postSlugsById: new Map() }), undefined, 4, ["/programs/gone/"]);
  expect(await response!.text()).toBe(`${nav}<ul>${kept}</ul>`);
});

it("removes a Post that embeds the card of a withdrawn Program from the content API (#1097)", async () => {
  const item = (id: string, program: string) => ({ type: "post", id: `urn:njpbs:content:post:${id}`, url: `https://njpbs.org/posts/${id}/`,
    contentHtml: `<p><a href="https://njpbs.org/programs/${program}/">${program}</a></p>` });
  const response = await withoutWithdrawnPosts("/api/v1/content/1.json", Response.json({ items: [item("a", "gone"), item("b", "kept")] }),
    async () => ({ withdrawalRevision: 4, slugs: new Set(), postSlugsById: new Map() }), undefined, 4, ["/programs/gone/"]);
  expect(await response!.json()).toEqual({ items: [item("b", "kept")] });
});

it.each([["names no withdrawn Post", "", 200], ["links to the withdrawn Post", '<a href="/posts/withdrawn-story/">Earlier</a>', 503]])(
  "serves a Program output that predates a Post unpublish when it %s (#1097)", async (_case, link, status) => {
    const h = harness();
    h.setReply({ kind: "background", status: 200, bytes: btoa(`<!doctype html><html><main>Program${link}</main></html>`),
      withdrawn: { revision: 4, posts: [{ postId: "withdrawn-a", slugs: ["withdrawn-story"] }], pages: [] }, headers: {
        "content-type": "text/html; charset=utf-8", "x-njpbs-public-context-revision": "1", "x-njpbs-background-withdrawal-revision": "4",
        "x-njpbs-background-context-sha256": contextDigest, "x-njpbs-background-renderer-sha": sha,
        "x-njpbs-background-purge-tag": "njpbs-post-background", "x-njpbs-record-id": "program-one", "x-njpbs-record-family": "programs",
        "x-njpbs-record-generation": "1", "x-njpbs-source-version": "7", "x-njpbs-record-visible": "true" } });
    const response = await h.request();
    expect(response?.status).toBe(status);
    if (status === 200) expect(await response!.text()).not.toContain("withdrawn-story");
  });

it.each([[false, 200], [true, 410]])("recovers a Program whose Post fence was read before the CMS stopped (unpublished: %s)", async (unpublished, status) => {
  const h = harness(true, true, async () => unpublished);
  h.setReply({ kind: "background", status: 200, bytes: btoa("<!doctype html><html><main>Program</main></html>"),
    withdrawn: { revision: 4, posts: [], pages: [] }, headers: {
      "content-type": "text/html; charset=utf-8", "x-njpbs-public-context-revision": "1", "x-njpbs-background-withdrawal-revision": "4",
      "x-njpbs-background-context-sha256": contextDigest, "x-njpbs-background-renderer-sha": sha,
      "x-njpbs-background-purge-tag": "njpbs-post-background", "x-njpbs-record-id": "program-one", "x-njpbs-record-family": "programs",
      "x-njpbs-record-generation": "1", "x-njpbs-source-version": "7", "x-njpbs-record-visible": "true" } });
  h.duringDecision(() => { h.purge(); h.fail(); });
  const response = await h.request();
  expect(response?.status).toBe(status);
  expect((await response!.text()).includes("Retained static Assets")).toBe(!unpublished);
});

it("keeps the 410 of the CMS when the second read of the withdrawal list fails", async () => {
  const h = harness(); h.setAuthority({ owned: true, withdrawal: marker });
  h.setReply({ kind: "background", status: 410, bytes: "", headers: { "cache-control": "no-store", "x-njpbs-public-context-revision": "1",
    "x-njpbs-background-context-sha256": contextDigest, "x-njpbs-background-renderer-sha": sha,
    "x-njpbs-background-purge-tag": "njpbs-post-background", "x-njpbs-record-id": "program-one", "x-njpbs-record-family": "programs",
    "x-njpbs-record-generation": "2", "x-njpbs-source-version": "7", "x-njpbs-record-visible": "false" } });
  h.duringDecision(() => h.unknown());
  expect((await h.request())?.status).toBe(410);
});

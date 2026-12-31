import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Transaction } from "firebase-admin/firestore";
import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { db } from "../../functions/lib/firebase.js";
import context from "../../functions/lib/public-context-revision.js";
import publication from "../../functions/lib/public-context-publication.js";
import background from "../../functions/lib/post-background-outputs.js";
import decision from "../../functions/lib/no-build-post-publication.js";
import deployment from "../../functions/lib/public-deployment.js";
import publicContent from "../../functions/public-content.js";
import postReader from "../../functions/published-post-reader.js";
import { projectPublishedPostIndexRead } from "../../site/src/lib/published-post-index";

const release = "a".repeat(40), runtime = { owner: "cloudflare" as const, release };
const objects = new Map<string, Buffer>();
const artifacts = {
  async put(key: string, bytes: Uint8Array) { objects.set(key, Buffer.from(bytes)); },
  async get(key: string) { return objects.get(key) ?? null; },
};
const log = { error: vi.fn(), warn: vi.fn() };

const post = (slug: string, metadata = {}, stored = {}) => ({
  version: 1, publiclyVisible: true, deleted: false, status: "published", title: `PRIVATE draft of ${slug}`,
  published: { sourceVersion: 1, publishedAt: "2026-10-15T12:00:00.000Z", publishedBy: "PRIVATE-uid", metadata: {
    type: "post", slug, previousSlugs: [], title: `Title of ${slug}`, date: "2026-10-15", tags: [], locale: "en", ...metadata },
    blocks: [{ id: "body", type: "text", visible: true, order: 0, data: { text: "BODY" } }] }, ...stored });
/** One change of the Posts, as the publication records it. */
const change = (options = {}) => db.runTransaction(async transaction => {
  const revision = await context.readPublicContextRevisionInTransaction(transaction, db);
  context.bumpPublicContextRevision(transaction, db, { recordPublication: { family: "posts", contextRevision: revision + 1 }, ...options });
});
async function prepare(id: string) {
  const { revision } = (await db.doc(context.PUBLIC_CONTEXT_PATH).get()).data()!;
  await db.runTransaction(async transaction => {
    (await publication.enqueuePublicContextInTransaction({ transaction, firestore: db, operationId: id.repeat(20), runtime,
      reason: "context", contextRevision: revision })).write();
  });
  await background.createPostBackgroundOutputs({ firestore: db, enabled: true, runtime, recoveryOutputs: ["listings"], artifacts,
    readContextInTransaction: (transaction: Transaction) => context.readPublicBackgroundContextInTransaction(transaction, db),
    build: async () => ({ input: { kind: "public-background", rendererSha: release, contextDigest: context.publicContextDigest(revision), routes: [] },
      files: [{ path: "/posts/", bytes: Buffer.from("prepared list"), contentType: "text/html; charset=utf-8" }] }) }).recover();
}
type Reply = { kind: string; status: number; headers: Record<string, string>;
  published?: { documents: { published: { metadata: { slug: string } } }[] } };
async function request(options = {}, deps = {}) {
  const response = { statusCode: 200, body: undefined as Reply | undefined, headersSent: false, set() { return this; },
    status(code: number) { this.statusCode = code; return this; }, json(value: Reply) { this.body = value; return this; } };
  await publicContent.createCmsGetPublicPageHandler({ firestore: db, backgroundArtifacts: artifacts, log, ...deps })({ method: "POST", headers: {},
    body: { mode: "no-build-post-v1", path: "/posts/", rendererSha: release, liveRecords: true, withdrawnAddresses: true, ...options } }, response);
  return { statusCode: response.statusCode, body: response.body! };
}
const slugs = (body: Reply) => body.published!.documents.map(({ published }) => published.metadata.slug).sort();

beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")) throw new Error("Use a local demo Firestore emulator");
});
beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`, { method: "DELETE" }, db);
  await db.doc("system/publicDeployment").set({ ...deployment.initialPublicDeploymentPointer(), activeGeneration: 1,
    activeCommitSha: release, activeDeploymentId: "fixture-release", lastReservedGeneration: 1,
    newestEligibleGeneration: 1, newestEligibleBuildBatchId: "fixture-release" });
  await db.doc(context.PUBLIC_CONTEXT_PATH).set({ schemaVersion: 1, revision: 1 });
  await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready", commitSha: release, serializerId: "cloudflare-publisher" });
  objects.clear(); log.warn.mockClear();
  await db.doc("cmsPosts/first").set(post("first-story"));
});

it("answers with the accepted Posts until the prepared list has the newest change", async () => {
  await prepare("A");
  expect((await request()).body).toMatchObject({ kind: "background", status: 200 });
  await Promise.all([
    db.doc("cmsPosts/second").set(post("second-story")),
    db.doc("cmsPosts/hidden").set(post("hidden-story", { seo: { noindex: true } })),
    db.doc("cmsPosts/draft").set(post("draft-story", {}, { publiclyVisible: false, status: "draft" })),
    db.doc("cmsPosts/later").set({ ...post("later-story"), published: { ...post("later-story").published, publishedAt: "2099-01-01T00:00:00.000Z" } }),
  ]);
  await change();
  const live = (await request()).body;
  expect(live, JSON.stringify(log.warn.mock.calls)).toMatchObject({ kind: "record", status: 200, headers: { "x-njpbs-public-context-revision": "2" } });
  expect(slugs(live)).toEqual(["first-story", "second-story"]);
  // Publish proof waits for the prepared bytes, and no body or private field leaves the CMS.
  expect(live.headers).not.toHaveProperty("x-njpbs-background-state");
  expect(JSON.stringify(live)).not.toMatch(/PRIVATE|BODY/);
  const content = await projectPublishedPostIndexRead(live.published, release, new Date());
  expect(content.posts.map(({ path }) => path).sort()).toEqual(["/posts/first-story/", "/posts/second-story/"]);
  // A Worker that cannot render the list, and one that asks after the job, get the prepared bytes.
  // The first reply names the change that its list does not have, so the Worker makes a newer one.
  const behind = (await request({ liveRecords: false })).body;
  expect(behind.kind).toBe("background"); expect(behind.headers["x-njpbs-list-revision"]).toBe("2");
  await prepare("B");
  for (const options of [{}, { liveRecords: false }]) {
    const { body } = await request(options);
    expect(body.kind).toBe("background"); expect(body.headers).not.toHaveProperty("x-njpbs-list-revision");
  }
});

it("calls an author page as old as the list, and names the authors with archive Posts", async () => {
  const id = (letter: string) => `au_${letter.repeat(32)}`;
  const by = (letter: string) => ({ credits: [{ kind: "registered", authorId: id(letter), slug: `person-${letter}`, displayName: `Person ${letter}` }] });
  await db.doc("cmsPosts/second").set(post("second-story", by("a")));
  await db.doc("cmsPosts/old").set(post("old-story", { ...by("b"), spotlightArchive: true }));
  await prepare("A"); await change();
  await db.doc(publication.CURRENT_PATH).update({ servingEstablished: true });
  const index = async (path: string) => (await decision.readNoBuildPostDecision({ firestore: db, path, rendererSha: release }) as { recordIndex?: object }).recordIndex;
  expect(await index("/authors/person-a/")).toMatchObject({ family: "posts", contextRevision: 2 });
  expect(await index("/authors/person-a/")).toEqual(await index("/posts/"));
  expect(await index("/feeds/news.xml")).toBeUndefined();
  const live = await postReader.readLivePostIndex({ firestore: db, rendererSha: release, log });
  expect(live, JSON.stringify(log.warn.mock.calls)).not.toBeNull();
  expect(live!.published.partialAuthorIds).toEqual([id("b")]);
  expect(slugs(live as unknown as Reply)).toEqual(["first-story", "second-story"]);
});

it("takes a prepared list and its age from one read when a newer list is completed during it", async () => {
  await prepare("A"); await change();
  let reads = 0;
  const readNoBuildPostFn = async (input: Parameters<typeof decision.readNoBuildPostDecision>[0]) => {
    const result = await decision.readNoBuildPostDecision(input);
    // An unrelated publication, and then the job that includes it, come after the first authority read.
    if (++reads === 1) { await change({ recordPublication: undefined }); await prepare("B"); }
    return result;
  };
  const { body } = await request({ liveRecords: false }, { readNoBuildPostFn });
  expect(reads).toBe(1); expect(body, JSON.stringify(log.error.mock.calls)).toMatchObject({ kind: "background", status: 200,
    headers: { "x-njpbs-public-context-revision": "2", "x-njpbs-background-context-sha256": context.publicContextDigest(1),
      "x-njpbs-list-revision": "2" } });
  const next = (await request({ liveRecords: false })).body;
  expect(next.headers["x-njpbs-background-context-sha256"]).toBe(context.publicContextDigest(3));
  expect(next.headers).not.toHaveProperty("x-njpbs-list-revision");
});

it("leaves out a withdrawn Post at once", async () => {
  await db.doc("cmsPosts/second").set(post("second-story"));
  await prepare("A");
  await db.doc("cmsPosts/second").update({ publiclyVisible: false, status: "draft" });
  await change({ withdrawal: true, postWithdrawal: { withdrawalRevision: 0, postWithdrawalRevision: 0 },
    withdrawnAddresses: { postId: "second", slugs: ["second-story"] } });
  const live = (await request()).body;
  expect(live.kind, JSON.stringify(log.warn.mock.calls)).toBe("record");
  expect(slugs(live)).toEqual(["first-story"]);
  expect((await request({ liveRecords: false })).body).toMatchObject({ kind: "background", withdrawn: { posts: [{ postId: "second" }] } });
});

it("keeps a withdrawn Program or Event out of the live list, and the removal by address in the prepared one", async () => {
  const record = (type: string) => post(`gone-${type}`, { type });
  await Promise.all([db.doc("cmsPosts/second").set(post("second-story")),
    db.doc("cmsPosts/program").set(record("program")), db.doc("cmsPosts/event").set(record("event"))]);
  await prepare("A");
  const none = { withdrawalRevision: 0, postWithdrawalRevision: 0, recordWithdrawalRevision: 0 };
  const draft = { publiclyVisible: false, status: "draft" };
  await db.doc("cmsPosts/second").update(draft);
  await change({ withdrawal: true, postWithdrawal: none, withdrawnAddresses: { postId: "second", slugs: ["second-story"] } });
  const worker = { withdrawnRecords: true }, prepared = { ...worker, liveRecords: false };
  // The live read fails, so the Worker gets the prepared list with the address to remove.
  await db.doc("cmsPosts/broken").set({ ...post("broken-story"), version: 0 });
  const fallback = (await request(worker)).body;
  expect(fallback).toMatchObject({ kind: "background", status: 200, withdrawn: { posts: [{ postId: "second" }], pages: [] } });
  expect(fallback).toEqual((await request(prepared)).body);
  for (const [index, type] of ["program", "event"].entries()) {
    await db.doc(`cmsPosts/${type}`).update(draft);
    const { revision, ...state } = (await db.doc(context.PUBLIC_CONTEXT_PATH).get()).data()!;
    await change({ withdrawal: true, recordWithdrawal: state, withdrawnAddresses: { recordPaths: [`/${type}s/gone-${type}/`] },
      recordPublication: { family: `${type}s`, contextRevision: revision + 1 } });
    expect((await db.doc(context.PUBLIC_CONTEXT_PATH).get()).data()).toMatchObject({ withdrawalRevision: index + 2, recordWithdrawalRevision: index + 1 });
    // The list shows no Program or Event, so only the Post is named, and the CMS does not refuse the list.
    const later = (await request(worker)).body;
    expect(later).toMatchObject({ kind: "background", status: 200, withdrawn: { revision: index + 2, posts: [{ postId: "second" }], pages: [] } });
    expect(later).toEqual((await request(prepared)).body);
    expect((await request({ withdrawnRecords: false })).body).toMatchObject({ kind: "background", status: 503 });
  }
  await db.doc("cmsPosts/broken").delete(); await change();
  const live = (await request(worker)).body;
  expect(live, JSON.stringify(log.warn.mock.calls)).toMatchObject({ kind: "record", status: 200 });
  expect(slugs(live)).toEqual(["first-story"]);
  expect(JSON.stringify(live)).not.toMatch(/gone-(?:program|event)|second-story/);
});

it("reads the Posts once for each public revision, and gives the prepared list when the read fails or is slow", async () => {
  const reads: number[] = [];
  const read = (options = {}) => postReader.readLivePostIndex({ firestore: db, rendererSha: release, log, ...options });
  await prepare("A"); await change();
  const query = vi.spyOn(Object.getPrototypeOf(db.collection("cmsPosts").where("a", "==", 1)), "select");
  try {
    for (let count = 0; count < 3; count++) { expect(await read()).not.toBeNull(); reads.push(query.mock.calls.length); }
    await change(); await read(); reads.push(query.mock.calls.length);
  } finally { query.mockRestore(); }
  expect(reads[1]).toBe(reads[0]); expect(reads[2]).toBe(reads[0]); expect(reads[3]).toBeGreaterThan(reads[0]);
  expect(await read({ rendererSha: "b".repeat(40) })).toBeNull();
  expect(await read({ waitMs: 0 })).toBeNull();
  // One damaged Post must not empty the list or stop the page.
  await db.doc("cmsPosts/broken").set({ ...post("broken-story"), version: 0 }); await change();
  expect((await request()).body).toMatchObject({ kind: "background", status: 200 });
});

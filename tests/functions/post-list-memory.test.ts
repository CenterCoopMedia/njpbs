import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { gunzipSync } from "node:zlib";
import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import type { Transaction } from "firebase-admin/firestore";
import { db } from "../../functions/lib/firebase.js";
import context from "../../functions/lib/public-context-revision.js";
import publication from "../../functions/lib/public-context-publication.js";
import background from "../../functions/lib/post-background-outputs.js";
import deployment from "../../functions/lib/public-deployment.js";
import listMemory from "../../functions/lib/post-list-memory.js";
import publicContent from "../../functions/public-content.js";
import { publicationTarget } from "../../functions/lib/publication-target.js";
import { createTransitionalPostReadWorker } from "../../workers/src/transitional-post-read-worker";
import type { NoBuildPostReply } from "../../cms-api/src/index";

const release = "a".repeat(40), runtime = { owner: "cloudflare" as const, release };
const taken = { postId: "taken-post", slugs: ["taken-story"] };
const paths = { listings: "/posts/", feed: "/feeds/_catalog.json" };
const index = "/feeds/_index.json", listFiles = [...Object.values(paths), index];
const style = "/_astro/site.abc.css";
const objects = new Map<string, Buffer>();
let fileReads: string[] = [], onFileRead: (() => Promise<void>) | null = null;
const artifacts = {
  async put(key: string, bytes: Uint8Array) { objects.set(key, Buffer.from(bytes)); },
  async get(key: string) { fileReads.push(key); await onFileRead?.(); return objects.get(key) ?? null; },
};

/** Publishes both list files with this text, from the current public context. */
async function publish(id: string, text: string) {
  const { revision } = (await db.doc(context.PUBLIC_CONTEXT_PATH).get()).data()!;
  await db.runTransaction(async transaction => {
    const accepted = await publication.enqueuePublicContextInTransaction({ transaction, firestore: db,
      operationId: id.repeat(20), runtime, reason: "context", contextRevision: revision });
    accepted.write();
  });
  await background.createPostBackgroundOutputs({ firestore: db, enabled: true, runtime, recoveryOutputs: Object.keys(paths), artifacts,
    readContextInTransaction: (transaction: Transaction) => context.readPublicBackgroundContextInTransaction(transaction, db),
    build: async (task: { output: keyof typeof paths }) => ({ input: { kind: "public-background", rendererSha: release,
      contextDigest: context.publicContextDigest(revision), routes: [] }, assets: task.output === "listings"
        ? [{ path: style, bytes: Buffer.from("body { color: red; }"), contentType: "text/css" }] : [],
      files: [paths[task.output], ...(task.output === "feed" ? ["/feeds/news.xml", index] : [])].map(path => (
        { path, bytes: Buffer.from(`${path}: ${text}`), contentType: "text/plain" })) }),
  }).recover();
  fileReads = [];
}
const takeDown = () => db.runTransaction(async transaction => {
  const state = (await transaction.get(db.doc(context.PUBLIC_CONTEXT_PATH))).data()!;
  const counts = { withdrawalRevision: 0, postWithdrawalRevision: 0, ...state };
  context.bumpPublicContextRevision(transaction, db, { withdrawal: true, postWithdrawal: counts, withdrawnAddresses: taken });
});
type Reply = { status: number; bytes?: string; headers: Record<string, string>; withdrawn?: unknown };
function reader(options = {}) {
  const handler = publicContent.createCmsGetPublicPageHandler({ firestore: db, backgroundArtifacts: artifacts,
    log: { error() {}, warn() {} }, ...options });
  return async (path: string, { gzip = true, ...body }: Record<string, unknown> = {}) => {
    const response = { statusCode: 200, body: undefined as Reply | undefined, headersSent: false, set() { return this; },
      status(code: number) { this.statusCode = code; return this; }, json(value: Reply) { this.body = value; return this; },
      send(value: Buffer) { this.body = JSON.parse(gunzipSync(value).toString()); return this; } };
    await handler({ method: "POST", headers: gzip ? { "accept-encoding": "gzip" } : {},
      body: { mode: "no-build-post-v1", path, rendererSha: release, ...body } }, response);
    return { status: response.statusCode === 200 ? response.body!.status : response.statusCode, reply: response.body!,
      text: response.body?.bytes === undefined ? null : Buffer.from(response.body.bytes, "base64").toString() };
  };
}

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
  objects.clear();
  fileReads = [];
  onFileRead = null;
});

it.each(listFiles)("reads %s once for many requests and gives each the same reply as an unpacked read", async path => {
  await publish("A", "taken-story");
  const read = reader();
  const replies = await Promise.all(Array.from({ length: 10 }, () => read(path)));
  expect(fileReads).toHaveLength(1);
  const fresh = await reader()(path, { gzip: false });
  expect(fresh.text).toContain("taken-story");
  expect(fresh.reply.headers).not.toHaveProperty("x-njpbs-background-file-digest");
  for (const reply of replies) expect(JSON.stringify(reply.reply)).toBe(JSON.stringify(fresh.reply));
});

it.each(listFiles)("never returns %s from memory as current after a Post in it is taken down", async path => {
  await publish("A", "taken-story");
  const read = reader();
  const before = await read(path, { withdrawnAddresses: true });
  expect(before.text).toContain("taken-story");
  expect(before.reply).not.toHaveProperty("withdrawn");

  await takeDown();
  // A caller that cannot remove the Post gets no bytes, packed or not.
  for (const gzip of [true, false]) expect(await read(path, { gzip })).toMatchObject({ status: 503 });
  expect((await read(path)).text).not.toContain("taken-story");
  // The Worker that removes the Post gets its address with the bytes, not the reply packed before.
  expect((await read(path, { withdrawnAddresses: true })).reply.withdrawn).toMatchObject({ revision: 1, posts: [taken] });
  expect(fileReads).toHaveLength(1);

  await publish("B", "other-story");
  const after = await read(path, { withdrawnAddresses: true });
  expect(after).toMatchObject({ status: 200 });
  expect(after.text).toContain("other-story");
  expect(after.text).not.toContain("taken-story");
});

it.each(["purge", "renewal"])("omits a Post that is taken down during the file read after the Worker %s", async event => {
  await publish("A", '<ol><li><article><a href="/posts/taken-story/">Taken story</a></article></li></ol>');
  const read = reader(), target = publicationTarget("production");
  const entries = new Map<string, Response>(), pending: Promise<unknown>[] = [];
  onFileRead = async () => {
    await takeDown();
    if (event === "purge") for (const [url, entry] of entries) if (entry.headers.has("cache-tag")) entries.delete(url);
  };
  const worker = createTransitionalPostReadWorker({ target, rendererSha: release, now: () => Date.now(), authorityScope: {},
    cache: {
      match: async (key: Request) => entries.get(key.url)?.clone(),
      put: async (key: Request, response: Response) => void entries.set(key.url, response),
      delete: async (key: Request) => entries.delete(key.url),
    },
    waitUntil: task => { pending.push(task); },
    fetchAsset: async () => new Response(null, { status: 404 }),
    render: async () => { throw new Error("The Worker should use the prepared list"); },
    getDecision: async (path, method, options) => (await read(path, { ...options, method })).reply as NoBuildPostReply,
  });
  const visit = async () => {
    const text = await (await worker.fetch(new Request(`${target.origin}/posts/`)))!.text();
    while (pending.length) await Promise.all(pending.splice(0));
    return text;
  };
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const first = await visit();
    if (event === "purge") expect(first).not.toContain("Taken story");
    else {
      expect(first).toContain("Taken story");
      vi.setSystemTime(Date.now() + 10_001);
      await visit();
    }
    const last = await visit();
    expect(last).toContain("<ol>");
    expect(last).not.toContain("Taken story");
    expect(fileReads).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("does not keep the style and script files of a list page", async () => {
  await publish("A", "taken-story");
  const read = reader();
  for (let request = 0; request < 2; request++) {
    const { status, reply } = await read(style);
    expect(status).toBe(200);
    expect(reply.headers).not.toHaveProperty("x-njpbs-background-file-digest");
  }
  expect(fileReads).toHaveLength(2);
});

it("tries again after a failed or damaged file read", async () => {
  await publish("A", "taken-story");
  const read = reader();
  onFileRead = async () => { throw new Error("storage is unavailable"); };
  expect((await read("/posts/")).status).toBe(503);
  onFileRead = null;
  const [key] = fileReads, bytes = objects.get(key)!;
  objects.set(key, Buffer.from("damaged"));
  expect((await read("/posts/")).status).toBe(503);
  objects.set(key, bytes);
  expect((await read("/posts/")).text).toContain("taken-story");
});

it("keeps only the current version of a file and the one before it", async () => {
  const memory = listMemory.createPostListMemory();
  let loads = 0;
  const read = (digest: string) => memory.read({ path: "/posts/", digest }, async () => { loads++; return Buffer.from(digest); });
  for (const digest of ["one", "two", "one", "two", "three", "two"]) await read(digest);
  expect(loads).toBe(3);
  await read("one");
  expect(loads).toBe(4);
});

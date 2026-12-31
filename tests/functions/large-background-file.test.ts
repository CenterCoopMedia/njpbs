import { createHash } from "node:crypto";
import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Transaction } from "firebase-admin/firestore";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { db } from "../../functions/lib/firebase.js";
import context from "../../functions/lib/public-context-revision.js";
import publication from "../../functions/lib/public-context-publication.js";
import background from "../../functions/lib/post-background-outputs.js";
import deployment from "../../functions/lib/public-deployment.js";
import largeFile from "../../functions/lib/large-file-reply.js";
import post from "../../functions/lib/no-build-post-publication.js";
import publicContent from "../../functions/public-content.js";
import type { NoBuildPostReply } from "../../cms-api/src/index";
import { holdLargeFiles } from "../../workers/src/held-large-files";

const release = "a".repeat(40),
  runtime = { owner: "cloudflare" as const, release };
const meaning = "/search/meaning-index.json",
  script = "/pagefind/pagefind.js";
const taken = { postId: "taken-post", slugs: ["taken-story"] };
const large = Buffer.from(
  JSON.stringify({
    version: 1,
    passages: Array.from({ length: 30_000 }, (_, id) => ({ id, text: `Passage ${id} \u2014 ma\u00f1ana` })),
  }),
);
const objects = new Map<string, Buffer>();
let sizes: (number | undefined)[] = [],
  race: (() => Promise<unknown>) | null = null,
  errors: unknown[] = [];
const artifacts = {
  async put(key: string, bytes: Uint8Array) {
    objects.set(key, Buffer.from(bytes));
  },
  async get(key: string, options: { size?: number } = {}) {
    sizes.push(options.size);
    return objects.get(key) ?? null;
  },
};
let decisions = 0;
const app = express();
app.use(express.json());
app.post(
  "/",
  publicContent.createCmsGetPublicPageHandler({
    firestore: db,
    backgroundArtifacts: artifacts,
    log: { error: (...fields: unknown[]) => errors.push(fields), warn() {} },
    readNoBuildPostFn: async (fields: Parameters<typeof post.readNoBuildPostDecision>[0]) => {
      // The second decision of a request follows the read of its bytes.
      if (++decisions === 2) await race?.();
      return post.readNoBuildPostDecision(fields);
    },
  }),
);
const server = app.listen(0, "127.0.0.1");
const read = async (path: string, encoding = "gzip", options = {}) => {
  decisions = 0;
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
    method: "POST",
    headers: { "content-type": "application/json", "accept-encoding": encoding },
    body: JSON.stringify({
      mode: "no-build-post-v1",
      path,
      rendererSha: release,
      withdrawnAddresses: true,
      meaningWithdrawalSources: true,
      ...options,
    }),
  });
  return { response, reply: await response.json() };
};
// A read of the fallback copy has no purge in the Worker, so the function checks its authority again after the file.
const fallback = { retainedAggregate: true } as const;
const takeDown = () =>
  db.runTransaction(async (transaction) => {
    const state = (await transaction.get(db.doc(context.PUBLIC_CONTEXT_PATH))).data()!;
    const counts = { withdrawalRevision: 0, postWithdrawalRevision: 0, ...state };
    context.bumpPublicContextRevision(transaction, db, {
      withdrawal: true,
      postWithdrawal: counts,
      withdrawnAddresses: taken,
    });
  });

beforeAll(async () => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? ""))
    throw new Error("Use a local demo Firestore emulator");
  if (!server.listening) await once(server, "listening");
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(async () => {
  await Promise.all(["cmsPublishQueue", "cmsBackgroundOutputs"].map((name) => db.recursiveDelete(db.collection(name))));
  await db.recursiveDelete(db.doc("system/publicDeployment"));
  await db.doc("system/publicDeployment").set({
    ...deployment.initialPublicDeploymentPointer(),
    activeGeneration: 1,
    activeCommitSha: release,
    activeDeploymentId: "fixture-release",
    lastReservedGeneration: 1,
    newestEligibleGeneration: 1,
    newestEligibleBuildBatchId: "fixture-release",
  });
  await db.doc(context.PUBLIC_CONTEXT_PATH).set({ schemaVersion: 1, revision: 1 });
  await db
    .doc("system/cmsPublicationRuntime")
    .set({ schemaVersion: 1, phase: "ready", commitSha: release, serializerId: "cloudflare-publisher" });
  await db.runTransaction(async (transaction) => {
    const accepted = await publication.enqueuePublicContextInTransaction({
      transaction,
      firestore: db,
      operationId: "A".repeat(20),
      runtime,
      reason: "context",
      contextRevision: 1,
    });
    accepted.write();
  });
  await background
    .createPostBackgroundOutputs({
      firestore: db,
      enabled: true,
      runtime,
      recoveryOutputs: ["search"],
      artifacts,
      searchFileCount: 2,
      readContextInTransaction: (transaction: Transaction) =>
        context.readPublicBackgroundContextInTransaction(transaction, db),
      build: async () => ({
        input: {
          kind: "public-background",
          rendererSha: release,
          contextDigest: context.publicContextDigest(1),
          routes: [],
        },
        assets: [],
        files: [
          { path: script, bytes: Buffer.from("search()"), contentType: "text/javascript; charset=utf-8" },
          { path: meaning, bytes: large, contentType: "application/json" },
        ],
      }),
    })
    .recover();
  sizes = [];
  errors = [];
  race = null;
});

it("sends a large search file in parts, with the reply of a small one", async () => {
  expect(large.length).toBeGreaterThan(largeFile.LARGE_FILE_BYTES);
  const small = await read(script);
  expect(small.response.headers.has("etag")).toBe(true);
  for (const encoding of ["gzip", "identity"]) {
    const { response, reply } = await read(meaning, encoding);
    expect(response.status).toBe(200);
    expect(response.headers.has("content-length")).toBe(true);
    // Express gives a tag to a reply that it holds whole. A reply in parts has none.
    expect(response.headers.has("etag")).toBe(false);
    expect(response.headers.get("cache-control")).toBe(small.response.headers.get("cache-control"));
    expect(Buffer.from(reply.bytes, "base64").equals(large)).toBe(true);
    expect(Object.keys(reply)).toEqual(Object.keys(small.reply));
    expect(Object.keys(reply.headers).sort()).toEqual(Object.keys(small.reply.headers).sort());
    expect(reply).toMatchObject({ kind: "background", status: 200, headers: { "content-type": "application/json" } });
  }
  // The read gets the size from the receipt.
  expect(sizes).toContain(large.length);
  expect((await read(meaning, "gzip", { method: "HEAD" })).reply).toMatchObject({ status: 200, bytes: "" });
  expect(errors).toEqual([]);
});

it("names a withdrawal with a large file, and refuses one that is damaged or changed during the read", async () => {
  await takeDown();
  const { reply } = await read(meaning);
  expect(reply.withdrawn).toMatchObject({ revision: 1, posts: [taken] });
  expect(Buffer.from(reply.bytes, "base64").equals(large)).toBe(true);
  race = () => db.doc("system/publicDeployment").update({ activeCommitSha: "b".repeat(40) });
  expect((await read(meaning)).response.status).toBe(200);
  expect(decisions).toBe(1);
  expect((await read(meaning, "gzip", fallback)).response.status).toBe(503);
  await db.doc("system/publicDeployment").update({ activeCommitSha: release });
  race = null;
  const [key] = [...objects].find(([, bytes]) => bytes.length === large.length)!;
  const damaged = Buffer.from(large);
  damaged[5] ^= 1;
  objects.set(key, damaged);
  expect((await read(meaning)).reply).toMatchObject({
    status: 503,
    bytes: Buffer.from("Content is being updated.").toString("base64"),
  });
});

it("reads a search file again when a publish or a withdrawal comes during the read", async () => {
  race = () => db.doc(context.PUBLIC_CONTEXT_PATH).update({ revision: 2, homeRevision: 1 });
  const published = await read(meaning, "gzip", fallback);
  expect(published.response.status).toBe(200);
  expect(Buffer.from(published.reply.bytes, "base64").equals(large)).toBe(true);
  expect(decisions).toBe(4);
  // The second read names the withdrawal, so the Worker takes the Post out of the file.
  race = takeDown;
  const withdrawn = await read(meaning, "gzip", fallback);
  expect(withdrawn.reply).toMatchObject({ status: 200, withdrawn: { posts: [taken] } });
  expect(decisions).toBe(4);
  expect(errors).toEqual([]);
});

it("leaves out the bytes only for the digest of the current file", async () => {
  const digest = createHash("sha256").update(large).digest("hex");
  const plain = (await read(meaning)).reply;
  expect(plain).not.toHaveProperty("file");
  for (const held of ["", "f".repeat(64), "not a digest"]) {
    const { reply } = await read(meaning, "gzip", { held });
    expect(reply).toEqual({ ...plain, file: { digest, held: false } });
  }
  sizes = [];
  const { response, reply } = await read(meaning, "gzip", { held: digest });
  expect(response.status).toBe(200);
  expect(reply).toEqual({ ...plain, bytes: "", file: { digest, held: true } });
  // The file is not read from storage.
  expect(sizes).not.toContain(large.length);
  // A small file and a value of another type change nothing.
  expect((await read(script, "gzip", { held: "" })).reply).not.toHaveProperty("file");
  expect((await read(meaning, "gzip", { held: true })).reply).toEqual(plain);
  expect(errors).toEqual([]);
});

it("asks the function before each use of the edge copy, also after a withdrawal and a refusal", async () => {
  const kept = new Map<string, Response>();
  const tasks: Promise<unknown>[] = [];
  const asked: { held: unknown; wire: number }[] = [];
  const edge = holdLargeFiles(
    "https://example.org",
    {
      match: async (key) => kept.get((key as Request).url)?.clone(),
      put: async (key, value) => void kept.set((key as Request).url, value),
    },
    (task) => tasks.push(task),
    async (path, _method, options) => {
      const { response, reply } = await read(path, "gzip", options);
      asked.push({
        held: options && "held" in options ? options.held : undefined,
        wire: Number(response.headers.get("content-length")),
      });
      if (!response.ok) throw new Error("Public content service is unavailable");
      return reply as NoBuildPostReply;
    },
  );
  const digest = createHash("sha256").update(large).digest("hex");
  const first = await edge(meaning, "GET");
  await Promise.all(tasks);
  const second = await edge(meaning, "GET");
  expect(second).toEqual(first);
  expect(Buffer.from(second.bytes!, "base64").equals(large)).toBe(true);
  expect(asked.map(({ held }) => held)).toEqual(["", digest]);
  expect(asked[1].wire).toBeLessThan(2_000);

  // The function names the withdrawal, so the Worker takes the Post out of the copy.
  await takeDown();
  expect((await edge(meaning, "GET")).withdrawn).toMatchObject({ revision: 1, posts: [taken] });
  // A Worker that cannot do that gets a refusal, not the copy.
  const refused = await edge(meaning, "GET", { withdrawnAddresses: undefined });
  expect(refused).toMatchObject({ kind: "background", status: 503 });
  expect(Buffer.from(refused.bytes!, "base64").toString()).toBe("Content is being updated.");
  expect(asked.at(-1)!.held).toBe(digest);

  // Another release during the read: the function refuses, and the copy stays unused.
  race = () => db.doc("system/publicDeployment").update({ activeCommitSha: "b".repeat(40) });
  await expect(edge(meaning, "GET", fallback)).rejects.toThrow("unavailable");
  expect(asked.at(-1)!.held).toBe(digest);
});

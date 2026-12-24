import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Transaction } from "@google-cloud/firestore";
import { Timestamp } from "firebase-admin/firestore";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import publication from "../../functions/lib/no-build-post-publication.js";
import deployment from "../../functions/lib/public-deployment.js";
import snapshots from "../../functions/lib/publish-snapshot.js";
import cache from "../../functions/lib/public-decision-cache.js";
import ownership from "../../functions/lib/no-build-page-ownership.js";
import content from "../../functions/public-content.js";
import reader from "../../functions/published-post-reader.js";
import readOnly from "../../functions/lib/read-only-transaction.js";

const { digest } = ownership;
const { runReadOnlyTransaction } = readOnly;
const db = isolatedFirestore("post-catalog-reconciliation.test.js");
const sha = "a".repeat(40);
const candidateSha = "b".repeat(40);
// Whole records: a read of the update times has a mask without the snapshot.
const wholePostRead = (ref, ...args) => ref.path?.startsWith("cmsPosts/") && args.at(-1)?.fieldMask?.includes("published");
const ids = Array.from({ length: 48 }, (_, i) => `post-${String(i).padStart(2, "0")}`);

async function seed() {
  const now = Timestamp.now();
  const pointer = { ...deployment.initialPublicDeploymentPointer(), state: "reconciling",
    activeGeneration: 1, activeDeploymentId: "11111111-1111-4111-8111-111111111111", activeCommitSha: sha,
    lastReservedGeneration: 2, newestEligibleGeneration: 2, newestEligibleBuildBatchId: "release",
    mediaLifecycleReady: true, leaseToken: "fixture-lease", leaseAcquiredAt: now, reconcilingAt: now,
    candidateGeneration: 2, candidateBuildBatchId: "release", candidateCommitSha: candidateSha,
    predecessorGeneration: 1, predecessorDeploymentId: "11111111-1111-4111-8111-111111111111", predecessorCommitSha: sha,
    cloudflareEvidenceDigest: "c".repeat(64) };
  deployment.assertPublicDeploymentPointer(pointer);
  const batch = db.batch();
  batch.set(db.doc("system/publicDeployment"), pointer);
  batch.set(db.doc("system/publicDeployment/noBuildPosts/capability"), {
    schemaVersion: 2, rendererSha: sha, servingEnabled: true, generation: 1 });
  batch.set(db.doc("system/publicDeployment/contexts/public"), { schemaVersion: 1, revision: 1 });
  batch.set(db.doc("system/noBuildPostAdmission"), { schemaVersion: 2, revision: 1, enabled: true,
    families: { posts: { mode: "all" } }, backgroundBucket: "fixture-bucket" });
  batch.set(db.doc("system/publicDeployment/buildBatches/release/candidates/worker"), {
    commitSha: candidateSha, generation: 2, noBuildPost: { schemaVersion: 2,
      rendererSha: candidateSha, enabled: true, authoritative: true, families: ["posts"] } });
  for (const id of ids) {
    const document = { id, type: "post", title: `Published ${id}`, status: "published", publiclyVisible: true,
      section: "news", slug: id, previousSlugs: [], version: 1, firstPublishedAt: "2026-10-26T17:00:00.000Z",
      credits: [], tags: [], categories: [], blocks: [], locale: "en" };
    document.published = snapshots.createPublishedSnapshot({ collection: "cmsPosts", document,
      publishedAt: "2026-10-26T17:00:00.000Z", publishedBy: "fixture-editor" });
    batch.set(db.doc(`cmsPosts/${id}`), document);
    batch.set(db.doc(`system/publicDeployment/noBuildPostOwners/${id}`), {
      schemaVersion: 1, postId: id, rendererSha: sha, servingEnabled: true, generation: 1,
      operationId: id.replace("-", "").padEnd(20, "x"), sourceVersion: 1, slug: id, ownedSlugs: [id], visible: true });
  }
  await batch.commit();
}

beforeEach(async () => {
  await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`, { method: "DELETE" });
  await seed();
});
afterEach(() => vi.restoreAllMocks());

describe("48-owner Post catalog during reconciliation", () => {
  it.each([sha, candidateSha])("validates every owner freshly with renderer %s", async rendererSha => {
    let active = 0;
    let peak = 0;
    let reads = 0;
    const original = Transaction.prototype.getAll;
    vi.spyOn(Transaction.prototype, "getAll").mockImplementation(async function (ref, ...args) {
      if (!wholePostRead(ref, ...args)) return original.call(this, ref, ...args);
      active++;
      peak = Math.max(peak, active);
      reads++;
      try { return await original.call(this, ref, ...args); }
      finally { active--; }
    });
    const start = performance.now();
    const result = await publication.readNoBuildPostDecision({ firestore: db, path: "/_publication.json", rendererSha });
    console.info(JSON.stringify({ owners: ids.length, rendererSha, elapsedMs: Math.round(performance.now() - start), postReads: reads, peak }));
    expect(result.kind).toBe("receipts");
    expect(result.catalog.posts.map(post => post.postId)).toEqual(ids);
    expect(result.catalog.posts.every(post => post.rendererSha === rendererSha)).toBe(true);
    expect(reads).toBe(48);
    // Owners are read together, proven without a timing assertion.
    expect(peak).toBeGreaterThan(8);
    expect((await cache.readPublicDecisionValidator(db)).cacheable).toBe(false);
  });

  // #1053: the active release leaves out one damaged Post, as it does with no lease or a
  // deploying one; the candidate still refuses until every owner qualifies.
  it("leaves one inconsistent owner out for the active renderer and refuses for the candidate", async () => {
    await db.doc("cmsPosts/post-47").update({ "published.sourceVersion": 2 });
    const active = await publication.readNoBuildPostDecision({ firestore: db, path: "/_publication.json", rendererSha: sha, log: { warn() {} } });
    expect(active.kind).toBe("partial-receipts");
    expect(active.catalog.posts.map(post => post.postId)).toEqual(ids.slice(0, 47));
    expect(active.catalog.refusedPosts).toEqual([{ postId: "post-47", ownedSlugs: ["post-47"] }]);
    await expect(publication.readNoBuildPostDecision({ firestore: db, path: "/_publication.json", rendererSha: candidateSha })).rejects.toThrow();
  });

  it("reuses a catalog while reconciling until a publication or the candidate changes", async () => {
    const handler = content.createCmsGetPublicPageHandler({ firestore: db,
      decisionCache: cache.createPublicDecisionCache(), log: { error() {} } });
    const request = { method: "POST", headers: {}, body: { mode: "no-build-post-v1", path: "/_publication.json", rendererSha: candidateSha } };
    let ownerReads = 0;
    const original = Transaction.prototype.getAll;
    vi.spyOn(Transaction.prototype, "getAll").mockImplementation(function (ref, ...args) {
      if (wholePostRead(ref, ...args)) ownerReads++;
      return original.call(this, ref, ...args);
    });
    const call = async () => {
      const response = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }, send(body) { this.body = JSON.parse(body); return this; } };
      await handler(request, response);
      return response;
    };
    expect((await call()).body.catalog.posts[47].visible).toBe(true);
    expect((await call()).statusCode).toBe(200);
    expect(ownerReads).toBe(48);
    // Every withdrawal advances the public context in its own transaction.
    const batch = db.batch();
    batch.update(db.doc("cmsPosts/post-47"), { publiclyVisible: false });
    batch.update(db.doc("system/publicDeployment/noBuildPostOwners/post-47"), { visible: false });
    batch.update(db.doc("system/publicDeployment/contexts/public"), { revision: 2 });
    await batch.commit();
    expect((await call()).body.catalog.posts[47].visible).toBe(false);
    // Only the record that changed is read again.
    expect(ownerReads).toBe(49);
    await db.doc("system/publicDeployment/buildBatches/release/candidates/worker").update({ noBuildPost: {
      schemaVersion: 2, rendererSha: "c".repeat(40), enabled: true, authoritative: true, families: ["posts"] } });
    expect((await call()).statusCode).toBe(503);
  });

  it("reads the body of a Home card again only after its Post changed", async () => {
    const wholeReads = [];
    const original = Transaction.prototype.getAll;
    vi.spyOn(Transaction.prototype, "getAll").mockImplementation(function (ref, ...args) {
      if (args.at(-1)?.fieldMask?.includes("published.blocks")) wholeReads.push(...[ref, ...args.slice(0, -1)].map((row) => row.id));
      return original.call(this, ref, ...args);
    });
    const read = () => runReadOnlyTransaction(db, (transaction) =>
      reader.readPublishedHomePostCards({ firestore: db, transaction, slugs: ids, now: new Date("2026-10-27T12:00:00.000Z") }));
    const first = await read();
    expect(first.map((card) => card.document.id)).toEqual(ids);
    // The address queries of a first read return the card fields, so no Post is read twice.
    expect(wholeReads).toEqual([]);
    expect(await read()).toEqual(first);
    expect(wholeReads).toEqual([]);
    // A video at the top of the body gives the card its Watch label.
    const youtube = { id: "clip", type: "embed", visible: true, order: 0, data: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } };
    await db.doc("cmsPosts/post-03").update({ "published.blocks": [youtube], "published.metadata.title": "New title" });
    await db.doc("cmsPosts/post-04").update({ publiclyVisible: false });
    const next = await read();
    expect(wholeReads.splice(0).sort()).toEqual(["post-03", "post-04"]);
    expect(next[3]).toMatchObject({ opensWithVideo: true, document: { published: { metadata: { title: "New title" } } } });
    expect(next[4]).toEqual({ kind: "not-found" });
    expect(next.filter((_, index) => ![3, 4].includes(index))).toEqual(first.filter((_, index) => ![3, 4].includes(index)));
    // A second owner of one address still refuses the read.
    await db.doc("cmsPosts/post-05").update({ "published.metadata.previousSlugs": ["post-06"] });
    await expect(read()).rejects.toMatchObject({ readerCode: "reader_ambiguous_route" });
  });

  it("checks a kept Post again when its record, its owner or Home changes", async () => {
    const wholeReads = [];
    const original = Transaction.prototype.getAll;
    vi.spyOn(Transaction.prototype, "getAll").mockImplementation(function (ref, ...args) {
      if (wholePostRead(ref, ...args)) wholeReads.push(ref.id);
      return original.call(this, ref, ...args);
    });
    const read = () => publication.readNoBuildPostDecision({ firestore: db, path: "/_publication.json", rendererSha: sha, log: { warn() {} } });
    const refused = async () => ((await read()).catalog.refusedPosts ?? []).map(post => post.postId);
    const first = await read();
    wholeReads.length = 0;
    expect(await read()).toEqual(first);
    expect(wholeReads).toEqual([]);

    // A damaged record is left out, although its version, address and owner stay the same.
    const record = db.doc("cmsPosts/post-05");
    const owner = db.doc("system/publicDeployment/noBuildPostOwners/post-05");
    const intact = (await record.get()).data();
    await owner.update({ snapshotDigest: digest(intact.published) });
    expect(await refused()).toEqual([]);
    expect(wholeReads).toEqual([]);
    await record.update({ "published.metadata.title": "Damaged" });
    expect(await refused()).toEqual(["post-05"]);
    expect(wholeReads).toEqual(["post-05"]);
    await record.set(intact);
    expect(await refused()).toEqual([]);

    // The owner changes, the record does not.
    await owner.update({ sourceVersion: 2 });
    expect(await refused()).toEqual(["post-05"]);
    await owner.update({ sourceVersion: 1 });
    await record.update({ publiclyVisible: false });
    expect(await refused()).toEqual(["post-05"]);
    await record.set(intact);
    expect(await refused()).toEqual([]);

    // Home gets a copied card of one Post, and loses it again.
    wholeReads.length = 0;
    const home = href => db.doc("cmsPages/home").set({ status: "published", publiclyVisible: true, published: { metadata: {},
      blocks: [{ id: "card", type: "legacy", section: "cards", visible: true, data: { href } }] } });
    await home("/posts/post-07/");
    await expect(read()).rejects.toThrow("legacy Home card");
    await home("/programs/");
    expect((await read()).kind).toBe("receipts");
    // The Post gets a second address, and Home links to it.
    await db.doc("system/publicDeployment/noBuildPostOwners/post-08").update({ ownedSlugs: ["post-08", "programs-old"] });
    await home("/posts/programs-old/");
    await expect(read()).rejects.toThrow("legacy Home card");
    await home("/posts/other-old/");
    expect((await read()).kind).toBe("receipts");
    await db.doc("system/publicDeployment/noBuildPostOwners/post-08").update({ ownedSlugs: ["post-08", "other-old"] });
    await expect(read()).rejects.toThrow("legacy Home card");
    expect(wholeReads).toEqual([]);
  });

  it("reads Home once, and every field that the decision uses is in its mask", async () => {
    const image = { lifecycle: "active", source: "upload", mimeType: "image/webp", width: 1600, height: 900, animated: false,
      url: `https://media.njpbs.org/cms-media/news/shared/${"d".repeat(64)}.webp`, altText: "Library building", credit: "Example photographer",
      thumbnails: [{ url: "https://media.njpbs.org/cms-media/news/shared/480.webp", width: 480, height: 270 }],
      mediaDiscovery: { words: ["unused"] } };
    const batch = db.batch();
    batch.set(db.doc("media_assets/shared-image"), image);
    batch.set(db.doc("media_assets_public/shared-image"), { url: image.url, altText: image.altText, credit: image.credit,
      mimeType: image.mimeType, width: image.width, height: image.height });
    for (const id of ids.slice(0, 2)) {
      const document = { ...(await db.doc(`cmsPosts/${id}`).get()).data(), heroImage: "shared-image", heroImageAlt: "Library building" };
      delete document.published;
      document.published = snapshots.createPublishedSnapshot({ collection: "cmsPosts", document,
        publishedAt: "2026-10-26T17:00:00.000Z", publishedBy: "fixture-editor" });
      batch.set(db.doc(`cmsPosts/${id}`), document);
    }
    batch.set(db.doc("cmsPages/home"), { status: "published", publiclyVisible: true,
      published: { blocks: [], metadata: {}, publishedAt: "2026-10-26T17:00:00.000Z" } });
    await batch.commit();
    const read = () => publication.readNoBuildPostDecision({ firestore: db, path: "/_publication.json", rendererSha: sha });
    const masked = await read();
    expect(masked.kind).toBe("receipts");

    // Read whole documents and record each top-level field that the code reads.
    const used = new Map();
    let homeReads = 0;
    const { get, getAll } = Transaction.prototype;
    vi.spyOn(Transaction.prototype, "get").mockImplementation(function (ref, ...args) {
      if (ref.path === "cmsPages/home") homeReads++;
      return get.call(this, ref, ...args);
    });
    vi.spyOn(Transaction.prototype, "getAll").mockImplementation(async function (...args) {
      const mask = args.at(-1)?.fieldMask;
      if (!mask) return getAll.apply(this, args);
      const rows = await getAll.apply(this, args.slice(0, -1));
      return rows.map(row => ({ exists: row.exists, data: () => row.exists ? new Proxy(row.data(), { get(target, name) {
        const key = row.ref.parent.id;
        if (!used.has(key)) used.set(key, { mask, fields: new Set() });
        if (typeof name === "string") used.get(key).fields.add(name);
        return target[name];
      } }) : undefined }));
    });
    expect(await read()).toEqual(masked);
    expect(homeReads).toBe(1);
    expect([...used.keys()].sort()).toEqual(["cmsPosts", "media_assets"]);
    for (const { mask, fields } of used.values()) expect([...fields].filter(field => !mask.includes(field))).toEqual([]);
    expect(used.get("media_assets").fields).toContain("thumbnails");
  });
});

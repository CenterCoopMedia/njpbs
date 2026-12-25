import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createHash } from "node:crypto";
import sharp from "sharp";
import adminPkg from "../helpers/firebase-admin.js";
import mediaContract from "../../functions/lib/media-contract.js";
import mediaLibrary from "../../functions/lib/media-library.js";
import replacement from "../../functions/replace-media.js";
import media from "../../functions/media.js";
import mediaUsage from "../../functions/list-media-usage.js";
import mediaUsageWrites from "../../functions/lib/media-usage.js";
import updateMedia from "../../functions/update-media.js";

const admin = adminPkg;
const PROJECT = "demo-njpbs";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWNg+M/wHwAEAQH/U7xMcQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const OLD_HASH = "a".repeat(64);
const NEW_HASH = createHash("sha256").update(PNG).digest("hex");
const { finalObjectKey, mediaProjection } = mediaContract;
const { formatMediaEtag } = mediaLibrary;
const { prepareMediaUsageWrite } = mediaUsageWrites;
const {
  cmsReplaceMediaBinary,
  createCmsReplaceMediaBinaryHandler,
  commitReplacement,
  markReplacementObjectReady,
  replacementRecord,
  reserveReplacement,
} = replacement;

let db;

function actor(grants = [{ role: "editor", sections: ["news"], registeredMediaSections: ["news"] }]) {
  return {
    uid: "editor-1",
    email: "editor@example.org",
    principal: { id: "editor-1", grants },
  };
}

function stored(overrides = {}) {
  const storageKey = finalObjectKey({
    category: "news",
    assetId: "asset-one",
    contentHash: OLD_HASH,
    mimeType: "image/png",
  });
  return {
    id: "asset-one",
    name: "Studio control room",
    originalName: "studio-old.png",
    category: "news",
    tags: ["studio"],
    description: "Main production room",
    altText: "Monitors and switchers",
    license: "NJ PBS owned",
    credit: "NJ PBS",
    mimeType: "image/png",
    kind: "image",
    sizeBytes: 99,
    width: 10,
    height: 10,
    contentHash: OLD_HASH,
    storageKey,
    url: `https://media.njpbs.org/${storageKey}`,
    lifecycle: "active",
    source: "upload",
    version: 2,
    createdAt: "2026-08-13T12:00:00.000Z",
    createdBy: "editor-before",
    updatedAt: "2026-08-13T12:00:00.000Z",
    updatedBy: "editor-before",
    ...overrides,
  };
}

function makeReq({
  assetId = "asset-one",
  etag = formatMediaEtag(assetId, 2),
  includeEtag = true,
} = {}) {
  const request = {
    method: "POST",
    headers: {
      "content-type": "multipart/form-data; boundary=test",
      "x-forwarded-for": "203.0.113.17",
    },
    ip: "127.0.0.1",
    rawBody: PNG,
    testAssetId: assetId,
  };
  if (includeEtag) request.headers["if-match"] = etag;
  return request;
}

function makeRes() {
  const res = {
    statusCode: null,
    body: null,
    headersSent: false,
    headers: new Map(),
  };
  res.set = (name, value) => {
    res.headers.set(name.toLocaleLowerCase("en-US"), value);
    return res;
  };
  res.status = (statusCode) => {
    res.statusCode = statusCode;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    res.headersSent = true;
    return res;
  };
  return res;
}

function memoryStorage({ failFinal = false, failDeleteStaging = false } = {}) {
  const objects = new Map();
  const writes = [];
  let shouldFailFinal = failFinal;
  let shouldFailDeleteStaging = failDeleteStaging;
  return {
    objects,
    writes,
    setFailFinal(value) {
      shouldFailFinal = value;
    },
    setFailDeleteStaging(value) {
      shouldFailDeleteStaging = value;
    },
    async putStaging({ key, body, mimeType, metadata }) {
      writes.push({ method: "staging", key });
      objects.set(key, { body, mimeType, metadata });
    },
    async putFinal({ key, body, mimeType, metadata }) {
      writes.push({ method: "final", key });
      if (shouldFailFinal) throw new Error("R2 connection failed");
      if (objects.has(key)) return { created: false };
      objects.set(key, { body, mimeType, metadata });
      return { created: true };
    },
    async head(key) {
      const object = objects.get(key);
      if (!object) throw new Error("Not found");
      return {
        contentLength: object.body.length,
        contentType: object.mimeType,
        metadata: object.metadata,
      };
    },
    async headIfExists(key) {
      return objects.has(key) ? this.head(key) : null;
    },
    async get(key) {
      const object = objects.get(key);
      if (!object) throw new Error("Not found");
      return object.body;
    },
    async deleteStaging(key) {
      if (shouldFailDeleteStaging) throw new Error("R2 delete failed");
      objects.delete(key);
    },
    async deleteFinal() {
      throw new Error("A replacement must never delete an immutable final object");
    },
  };
}

function handler({
  principal = actor(),
  storage = memoryStorage(),
  now = () => new Date("2026-08-14T12:00:00.000Z"),
  commitReplacementFn,
  inspectUploadFn,
  masterStorageFactory,
  mintId = () => "replace-attempt-one",
  upload = {
    originalName: "studio-new.png",
    mimeType: "image/png",
    buffer: PNG,
  },
} = {}) {
  return {
    storage,
    run: createCmsReplaceMediaBinaryHandler({
      firestore: db,
      requirePrincipalFn: async () => principal,
      parseUploadFn: async (req) => ({
        ...upload,
        fields: { assetId: req.testAssetId, ...upload.fields },
      }),
      storageFactory: () => storage,
      ...(masterStorageFactory ? { masterStorageFactory } : {}),
      mintId,
      now,
      maxUploadBytes: 25 * 1024 * 1024,
      publicOrigin: "https://media.njpbs.org",
      ...(commitReplacementFn ? { commitReplacementFn } : {}),
      ...(inspectUploadFn ? { inspectUploadFn } : {}),
      log: { error: vi.fn(), warn: vi.fn() },
    }),
  };
}

async function seedAsset(record = stored()) {
  await Promise.all([
    db.collection("media_assets").doc(record.id).set(record),
    db.collection("media_assets_public").doc(record.id).set(mediaProjection(record)),
    db.collection("system").doc("media").collection("hashOwners").doc(record.contentHash).set({
      state: "committed",
      operation: "upload",
      assetId: record.id,
      category: record.category,
      finalKey: record.storageKey,
    }),
  ]);
}

async function seedActiveDeployment(generation = 7) {
  await db.collection("system").doc("publicDeployment").set({
    schemaVersion: 1,
    mediaLifecycleReady: true,
    state: "idle",
    activeGeneration: generation,
    activeDeploymentId: `deployment-${generation}`,
    activeCommitSha: "b".repeat(40),
    lastReservedGeneration: generation,
    newestEligibleGeneration: generation,
    newestEligibleBuildBatchId: `build-${generation}`,
  });
}

async function invoke(run, request = makeReq()) {
  const res = makeRes();
  await run(request, res);
  return res;
}

async function documents(collection) {
  const snapshot = await db.collection(collection).get();
  return snapshot.docs.map((document) => ({ id: document.id, ...document.data() }));
}

beforeAll(() => {
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = isolatedFirestore("replace-media.test.js");
});

beforeEach(async () => {
  await clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
    { method: "DELETE" }, db,
  );
});

afterAll(async () => {
  await Promise.all(admin.apps.map((app) => app.delete()));
});

describe("cmsReplaceMediaBinary", () => {
  it("keeps the exported handler on the bounded secret-backed upload runtime", () => {
    expect(cmsReplaceMediaBinary.__endpoint.secretEnvironmentVariables).toEqual([
      { key: "CMS_MEDIA_R2_ACCESS_KEY_ID" },
      { key: "CMS_MEDIA_R2_SECRET_ACCESS_KEY" },
      { key: "CMS_EDGE_ORIGIN_SECRET" },
    ]);
    expect(cmsReplaceMediaBinary.__endpoint).toMatchObject({
      availableMemoryMb: 2048,
      concurrency: 1,
      maxInstances: 5,
      timeoutSeconds: 120,
    });
  });

  it("maps an invalid replacement record to the retryable typed error", () => {
    const attemptId = "replacement-attempt";
    const claim = {
      assetId: "asset-one",
      attemptId,
      recordSeed: {
        originalName: "studio-new.png",
        dimensions: { width: 1, height: 1 },
        actor: { uid: "editor-1" },
      },
      mimeType: "image/png",
      sizeBytes: PNG.length,
      contentHash: NEW_HASH,
      finalKey: "cms-media/news/asset-one/new.png",
      publicUrl: "https://media.njpbs.org/cms-media/news/asset-one/new.png",
    };

    let error;
    try {
      replacementRecord(stored({ name: "" }), claim, "2026-08-14T12:00:00.000Z");
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({
      name: "MediaRequestError",
      status: 503,
      message: "The replacement media record is invalid",
      details: { retryable: true, attemptId },
    });
  });

  it.each([
    ["undersized", undefined, { width: 1, height: 1 }, false, 400, /at least/],
    ["animated", undefined, { width: 500, height: 500 }, true, 415, /still/],
    ["optimized", "webp", { width: 500, height: 500 }, false, 400, /keep the original/],
  ])("refuses an %s staff-profile replacement before storage writes", async (
    _kind, imageProcessing, dimensions, animated, status, error,
  ) => {
    const before = stored({ category: "staff-profile" });
    await seedAsset(before);
    const { run, storage } = handler({
      principal: actor([{ role: "editor" }]),
      upload: {
        originalName: "profile.png", mimeType: "image/png", buffer: PNG,
        fields: imageProcessing ? { imageProcessing } : {},
      },
      inspectUploadFn: async () => ({ dimensions, animated }),
    });
    const res = await invoke(run);
    expect(res.statusCode).toBe(status);
    expect(res.body.error).toMatch(error);
    expect(storage.writes).toEqual([]);
    expect((await db.doc("media_assets/asset-one").get()).data()).toEqual(before);
    expect(await documents("adminLogs")).toHaveLength(0);
  });

  it("keeps the asset id, commits a new immutable object and exact projection, and retains the old owner", async () => {
    const before = stored();
    await seedAsset(before);
    const { run, storage } = handler();

    const res = await invoke(run);

    expect(res.statusCode).toBe(200);
    expect(res.headers.get("etag")).toBe(formatMediaEtag("asset-one", 3));
    expect(res.body).toMatchObject({
      success: true,
      changed: true,
      asset: {
        id: "asset-one",
        originalName: "studio-new.png",
        version: 3,
        mimeType: "image/png",
        width: 1,
        height: 1,
      },
    });
    const record = (await db.collection("media_assets").doc("asset-one").get()).data();
    const expectedKey = finalObjectKey({
      category: "news",
      assetId: "asset-one",
      contentHash: NEW_HASH,
      mimeType: "image/png",
    });
    expect(record).toMatchObject({
      id: "asset-one",
      contentHash: NEW_HASH,
      storageKey: expectedKey,
      url: `https://media.njpbs.org/${expectedKey}`,
      version: 3,
      updatedBy: "editor-1",
    });
    expect((await db.collection("media_assets_public").doc("asset-one").get()).data())
      .toEqual(mediaProjection(record));
    expect((await db.collection("system").doc("media").collection("hashOwners").doc(OLD_HASH).get()).data())
      .toMatchObject({
        state: "committed",
        assetId: "asset-one",
        finalKey: before.storageKey,
        supersededByContentHash: NEW_HASH,
      });
    expect((await db.collection("system").doc("media").collection("hashOwners").doc(NEW_HASH).get()).data())
      .toMatchObject({
        state: "committed",
        operation: "replacement",
        assetId: "asset-one",
        finalKey: expectedKey,
        previousContentHash: OLD_HASH,
        previousFinalKey: before.storageKey,
        committedVersion: 3,
      });
    expect((await db.collection("system").doc("media").collection("replacements").doc("asset-one").get()).exists)
      .toBe(false);
    expect(storage.objects.has(before.storageKey)).toBe(false);
    expect(storage.objects.has(expectedKey)).toBe(true);
    expect(await documents("admin_logs")).toEqual([
      expect.objectContaining({
        action: "media.binary.replace",
        target: "media_assets/asset-one",
        before: expect.objectContaining({ contentHash: OLD_HASH, version: 2 }),
        after: expect.objectContaining({ contentHash: NEW_HASH, version: 3 }),
      }),
    ]);
  });

  it("keeps metadata and queues the exact prior keys for 30 days without a stale master", async () => {
    const before = stored({
      categories: ["news"], focalPoint: { x: 0.3, y: 0.7 }, steward: "Archive team",
      master: { key: "masters/aa/old.png", contentHash: OLD_HASH, retained: true },
      thumbnails: [{ storageKey: "cms-media/news/asset-one/thumbs/old.webp" }],
    });
    await seedAsset(before);
    await db.collection("cmsPages/home/mediaUsage").doc("working").set({ state: "working", assetIds: [before.id] });
    expect((await invoke(handler().run)).statusCode).toBe(200);
    const after = (await db.collection("media_assets").doc(before.id).get()).data();
    for (const field of ["id", "name", "altText", "description", "credit", "license", "tags", "category", "categories", "steward"]) {
      expect(after[field]).toEqual(before[field]);
    }
    // The library focal point marks a spot in the old picture, so the new file starts from center (#1490).
    expect(after).not.toHaveProperty("focalPoint");
    expect(after.master).toBeNull();
    const purgeEntryId = `version:${before.id}:${OLD_HASH}`;
    expect((await db.collection("mediaPurgeQueue").doc(purgeEntryId).get()).data()).toMatchObject({
      reason: "superseded", state: "pending", queuedAt: "2026-08-14T12:00:00.000Z",
      eligibleAt: "2026-09-13T12:00:00.000Z", masterKey: before.master.key,
      objects: [{ store: "public", key: before.storageKey },
        { store: "public", key: before.thumbnails[0].storageKey },
        // Every derivable thumbnail of the prior version, attached or not.
        ...mediaContract.thumbnailWidths(before.width).map((width) => ({ store: "public",
          key: mediaContract.thumbnailObjectKey({ category: before.category, assetId: before.id, contentHash: OLD_HASH, width }) })),
        { store: "masters", key: before.master.key }],
    });
    expect((await documents("admin_logs"))[0]).toMatchObject({
      before: { master: before.master }, after: { master: null, purgeEntryId },
    });
  });

  it("refuses a purging master lock before a replacement stores the original", async () => {
    await seedAsset();
    const buffer = await sharp({ create: { width: 4, height: 3, channels: 3, background: "red" } }).png().toBuffer();
    const hash = createHash("sha256").update(buffer).digest("hex");
    await db.doc(`system/media/masterLocks/${hash}`).set({ state: "purging" });
    const putIfAbsent = vi.fn();
    const res = await invoke(handler({
      upload: { buffer, mimeType: "image/png", originalName: "new.png", fields: { imageProcessing: "webp" } },
      masterStorageFactory: () => ({ putIfAbsent }),
    }).run);
    expect(res.statusCode).toBe(503);
    expect(res.body.retryable).toBe(true);
    expect(putIfAbsent).not.toHaveBeenCalled();
    expect((await db.collection("media_assets").doc("asset-one").get()).data().version).toBe(2);
  });

  it("uses the upload WebP pipeline and retains the new original master", async () => {
    await seedAsset();
    const buffer = await sharp({ create: { width: 4, height: 3, channels: 3, background: "red" } }).png().toBuffer();
    const putIfAbsent = vi.fn(async ({ key }) => {
      const claims = await db.collection("system/media/hashOwners")
        .where("state", "==", "reserved").get();
      expect(claims.size).toBe(1);
      expect(claims.docs[0].data().recordSeed.master).toMatchObject({ key, retained: false, reason: "pending" });
    });
    const res = await invoke(handler({
      upload: { buffer, mimeType: "image/png", originalName: "new.png", fields: { imageProcessing: "webp" } },
      masterStorageFactory: () => ({ putIfAbsent }),
    }).run);
    expect(res.statusCode).toBe(200);
    const after = (await db.collection("media_assets").doc("asset-one").get()).data();
    expect(after.mimeType).toBe("image/webp");
    expect(after.master).toMatchObject({ retained: true, mimeType: "image/png", contentHash: createHash("sha256").update(buffer).digest("hex") });
    expect(putIfAbsent).toHaveBeenCalledOnce();
    expect(putIfAbsent.mock.calls[0][0].body).toEqual(buffer);
  });

  it("reuses a superseded version and cancels its pending purge without rewriting its object", async () => {
    await seedAsset();
    const storage = memoryStorage();
    expect((await invoke(handler({ storage }).run)).statusCode).toBe(200);
    const second = await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } }).png().toBuffer();
    expect((await invoke(handler({ storage, mintId: () => "second", upload: { buffer: second, mimeType: "image/png", originalName: "second.png" } }).run,
      makeReq({ etag: formatMediaEtag("asset-one", 3) }))).statusCode).toBe(200);
    const third = await sharp({ create: { width: 3, height: 2, channels: 3, background: "green" } }).png().toBuffer();
    expect((await invoke(handler({ storage, mintId: () => "third", upload: { buffer: third, mimeType: "image/png", originalName: "third.png" } }).run,
      makeReq({ etag: formatMediaEtag("asset-one", 4) }))).statusCode).toBe(200);
    expect((await invoke(handler({ storage, mintId: () => "fourth" }).run,
      makeReq({ etag: formatMediaEtag("asset-one", 5) }))).statusCode).toBe(200);
    expect((await db.collection("mediaPurgeQueue").doc(`version:asset-one:${NEW_HASH}`).get()).data().state).toBe("cancelled");
    expect((await db.doc(`system/media/hashOwners/${NEW_HASH}/superseded/replace-attempt-one`).get()).exists).toBe(true);
  });

  it("lists every file an image has shown, who put it there, and where a stored one can be opened", async () => {
    const before = stored();
    await seedAsset({ ...before, createdBy: "uploader-one", createdAt: "2026-08-01T12:00:00.000Z" });
    await db.doc(`system/media/hashOwners/${OLD_HASH}`).update({ sizeBytes: 99, recordSeed: { originalName: "studio-upload.png" } });
    await db.doc("users/uploader-one").set({ displayName: "Photo desk", email: "photo@example.org" });
    const editor = actor();
    await db.doc(`users/${editor.uid}`).set({ displayName: "Editor One", email: "editor@example.org" }, { merge: true });
    const storage = memoryStorage();
    const listed = async (person = actor(), body = { assetId: "asset-one", fileHistory: true }) => {
      const res = makeRes();
      await mediaUsage.createCmsListMediaUsageHandler({ firestore: db, requirePrincipalFn: async () => person, log: { error: vi.fn() } })(
        { method: "POST", headers: { "content-type": "application/json" }, body }, res);
      return res;
    };
    // The audit log stamps the real time, so each change gets a fixed one here.
    const setChangeTime = async (originalName, at) => {
      const logs = await db.collection("admin_logs").where("target", "==", "media_assets/asset-one").get();
      const [log, ...others] = logs.docs.filter((document) => document.data().after.originalName === originalName && !changeTimes.has(document.id));
      expect(others).toEqual([]);
      changeTimes.add(log.id);
      await log.ref.update({ at });
    };
    const changeTimes = new Set();
    const first = { name: "studio-old.png", by: "Photo desk", from: "2026-08-01T12:00:00.000Z", sizeBytes: 99, restored: false };
    expect((await listed()).body.files).toEqual([expect.objectContaining({ ...first, to: null, url: before.url, keptUntil: null, reusable: false })]);

    expect((await invoke(handler({ storage }).run)).statusCode).toBe(200);
    await setChangeTime("studio-new.png", "2026-08-14T12:00:00.000Z");
    const [now, old] = (await listed()).body.files;
    expect(now).toMatchObject({ name: "studio-new.png", from: "2026-08-14T12:00:00.000Z", to: null, by: "Editor One", restored: false, url: expect.stringContaining(`/${NEW_HASH}.png`) });
    // This name comes back with the file, so the row shows it instead of the later one.
    expect(old).toMatchObject({ ...first, name: "studio-upload.png", to: "2026-08-14T12:00:00.000Z", url: before.url, keptUntil: "2026-09-13T12:00:00.000Z", reusable: true });
    // Object keys, hashes, accounts and addresses stay on the server.
    expect(Object.keys(old).sort()).toEqual(["by", "from", "keptUntil", "name", "restored", "reusable", "sizeBytes", "to", "url", "usedAgain"]);

    const second = await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } }).png().toBuffer();
    expect((await invoke(handler({ storage, mintId: () => "second", upload: { buffer: second, mimeType: "image/png", originalName: "second.png" } }).run,
      makeReq({ etag: formatMediaEtag("asset-one", 3) }))).statusCode).toBe(200);
    await setChangeTime("second.png", "2026-08-15T12:00:00.000Z");
    expect((await invoke(handler({ storage, mintId: () => "third" }).run,
      makeReq({ etag: formatMediaEtag("asset-one", 4) }))).statusCode).toBe(200);
    await setChangeTime("studio-new.png", "2026-08-16T12:00:00.000Z");
    // The new file is in use again, so its earlier use has no address of its own.
    let { files } = (await listed()).body;
    expect(files.map(({ name, from, to, restored, usedAgain, url }) => [name, from, to, restored, usedAgain, Boolean(url)])).toEqual([
      ["studio-new.png", "2026-08-16T12:00:00.000Z", null, true, false, true],
      ["second.png", "2026-08-15T12:00:00.000Z", "2026-08-16T12:00:00.000Z", false, false, true],
      ["studio-new.png", "2026-08-14T12:00:00.000Z", "2026-08-15T12:00:00.000Z", false, true, false],
      ["studio-upload.png", "2026-08-01T12:00:00.000Z", "2026-08-14T12:00:00.000Z", false, false, true]]);

    await db.doc(`mediaPurgeQueue/version:asset-one:${OLD_HASH}`).update({ state: "purged" });
    ({ files } = (await listed()).body);
    expect(files.at(-1)).toMatchObject({ name: "studio-old.png", url: null, keptUntil: null, reusable: false });

    expect((await listed(actor([]))).statusCode).toBe(403);
    expect((await listed(actor(), { assetId: "missing", fileHistory: true })).statusCode).toBe(403);
    expect((await listed(actor(), { assetId: "asset-one", fileHistory: true, state: "working" })).statusCode).toBe(400);
    expect((await listed(actor(), { assetId: "asset-one", fileHistory: false })).statusCode).toBe(400);
    await db.doc("media_assets/asset-one").update({ lifecycle: "tombstoned" });
    expect((await listed()).statusCode).toBe(403);
  });

  describe("putting an earlier file back into use", () => {
    const back = (url, { version = 4, assetId = "asset-one", body = { assetId, earlierFileUrl: url } } = {}) => ({
      method: "POST", ip: "127.0.0.1", body,
      headers: { "content-type": "application/json", "if-match": formatMediaEtag(assetId, version) },
    });
    /** One asset whose second file, converted from a PNG original, is an earlier file. */
    async function replacedTwice() {
      await seedAsset();
      const storage = memoryStorage();
      const masterStorageFactory = () => ({ async putIfAbsent() {} });
      const first = await invoke(handler({ storage, masterStorageFactory,
        upload: { buffer: PNG, mimeType: "image/png", originalName: "studio-new.png", fields: { imageProcessing: "webp" } } }).run);
      expect(first.statusCode).toBe(200);
      const converted = (await db.doc("media_assets/asset-one").get()).data();
      const other = await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } }).png().toBuffer();
      expect((await invoke(handler({ storage, mintId: () => "second", upload: { buffer: other, mimeType: "image/png", originalName: "second.png" } }).run,
        makeReq({ etag: formatMediaEtag("asset-one", 3) }))).statusCode).toBe(200);
      return { storage, converted };
    }

    it("restores the file, its name and its original, and keeps the file it replaces", async () => {
      const { storage, converted } = await replacedTwice();
      expect(converted.master).toMatchObject({ retained: true, mimeType: "image/png" });
      const { run } = handler({ storage, mintId: () => "third" });
      const res = await invoke(run, back(converted.url));
      expect(res.body).toMatchObject({ success: true, changed: true, asset: { url: converted.url, version: 5 } });
      const record = (await db.doc("media_assets/asset-one").get()).data();
      for (const field of ["contentHash", "storageKey", "originalName", "mimeType", "sizeBytes", "width", "height", "master"]) {
        expect(record[field]).toEqual(converted[field]);
      }
      const queue = Object.fromEntries((await documents("mediaPurgeQueue")).map(({ id, state }) => [id, state]));
      expect(queue[`version:asset-one:${converted.contentHash}`]).toBe("cancelled");
      expect(Object.values(queue).filter((state) => state === "pending")).toHaveLength(2);

      // The same request again, after a lost answer, changes nothing.
      const again = await invoke(run, back(converted.url));
      expect(again.body).toMatchObject({ success: true, changed: false, asset: { version: 5 } });
    });

    it("removes a staging copy that the first request left behind", async () => {
      const { storage, converted } = await replacedTwice();
      storage.setFailDeleteStaging(true);
      const { run } = handler({ storage, mintId: () => "third" });
      expect((await invoke(run, back(converted.url))).statusCode).toBe(200);
      const owner = db.doc(`system/media/hashOwners/${converted.contentHash}`);
      const { stagingKey, stagingCleanupPending } = (await owner.get()).data();
      expect(stagingCleanupPending).toBe(true);
      storage.setFailDeleteStaging(false);
      expect((await invoke(run, back(converted.url))).body.changed).toBe(false);
      expect(storage.objects.has(stagingKey)).toBe(false);
      expect((await owner.get()).data().stagingCleanupPending).toBeUndefined();
    });

    it("refuses a file that the purge deletes while it is being read", async () => {
      const { storage, converted } = await replacedTwice();
      const read = storage.get;
      storage.get = async (key) => {
        const body = await read(key);
        await db.doc(`mediaPurgeQueue/version:asset-one:${converted.contentHash}`).update({ state: "purged" });
        await db.doc(`system/media/hashOwners/${converted.contentHash}`).update({ state: "purged" });
        return body;
      };
      const writes = storage.writes.length;
      const res = await invoke(handler({ storage, mintId: () => "third" }).run, back(converted.url));
      expect(res.statusCode).toBe(409);
      expect(res.body.error).toMatch(/no longer kept/);
      expect(storage.writes).toHaveLength(writes);
      expect((await db.doc("system/media/replacements/asset-one").get()).exists).toBe(false);
    });

    it("refuses other addresses, deleted files, stale versions, malformed requests and people without access", async () => {
      const { storage, converted } = await replacedTwice();
      const { run } = handler({ storage, mintId: () => "third" });
      const writes = storage.writes.length;
      expect((await invoke(run, back("https://media.njpbs.org/media/other.png"))).statusCode).toBe(409);
      expect((await invoke(run, back(converted.url, { version: 3 }))).statusCode).toBe(412);
      expect((await invoke(run, back(converted.url, { body: { assetId: "asset-one", earlierFileUrl: 4 } }))).statusCode).toBe(400);
      expect((await invoke(run, back(converted.url, { body: { assetId: "asset-one", earlierFileUrl: converted.url, more: 1 } }))).statusCode).toBe(400);
      const viewer = actor([{ role: "viewer", sections: ["news"], registeredMediaSections: ["news"] }]);
      expect((await invoke(handler({ storage, principal: viewer }).run, back(converted.url))).statusCode).toBe(404);
      storage.objects.get(converted.storageKey).body = PNG;
      expect((await invoke(run, back(converted.url))).statusCode).toBe(503);
      await db.doc(`mediaPurgeQueue/version:asset-one:${converted.contentHash}`).update({ state: "purged" });
      expect((await invoke(run, back(converted.url))).statusCode).toBe(409);
      expect(storage.writes).toHaveLength(writes);
      expect((await db.doc("media_assets/asset-one").get()).data().version).toBe(4);
    });
  });

  it("refuses a purging historical version before writing storage", async () => {
    await seedAsset();
    await db.collection("mediaPurgeQueue").doc(`version:asset-one:${NEW_HASH}`).set({ state: "purging" });
    const { run, storage } = handler();
    const res = await invoke(run);
    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatch(/being purged/);
    expect(storage.writes).toHaveLength(0);
    expect((await db.doc("system/media/replacements/asset-one").get()).exists).toBe(false);
  });

  it.each(["contributor", "viewer"])("refuses the %s role before storage", async (role) => {
    await seedAsset();
    const { run, storage } = handler({ principal: actor([{ role, sections: ["news"], registeredMediaSections: ["news"] }]) });
    expect((await invoke(run)).statusCode).toBe(404);
    expect(storage.writes).toHaveLength(0);
  });

  it("writes thumbnails for the replacement hash", async () => {
    await seedAsset();
    const buffer = await sharp({
      create: { width: 2, height: 3, channels: 3, background: "blue" },
    }).png().toBuffer();
    const contentHash = createHash("sha256").update(buffer).digest("hex");
    const { run, storage } = handler({
      upload: { originalName: "new.png", mimeType: "image/png", buffer },
    });
    const res = await invoke(run);
    expect(res.statusCode).toBe(200);
    const asset = (await db.collection("media_assets").doc("asset-one").get()).data();
    expect(asset.thumbnails).toMatchObject([{
      width: 2,
      height: 3,
      storageKey: expect.stringContaining(`${contentHash}-w2.webp`),
    }]);
    expect(storage.objects.has(asset.thumbnails[0].storageKey)).toBe(true);
    expect(res.body.asset.thumbnails).toMatchObject([{
      width: 2,
      height: 3,
      url: expect.stringContaining(`${contentHash}-w2.webp`),
    }]);
  });

  it("denies a Viewer for absent and existing assets before R2", async () => {
    await seedAsset();
    const forbiddenStorage = memoryStorage();
    const forbidden = await invoke(handler({
      principal: actor([{ role: "staff", sections: ["watch"], registeredMediaSections: ["watch"] }]),
      storage: forbiddenStorage,
    }).run);
    const absentStorage = memoryStorage();
    const absent = await invoke(
      handler({ storage: absentStorage, principal: actor([{ role: "staff", sections: ["watch"], registeredMediaSections: ["watch"] }]) }).run,
      makeReq({ assetId: "missing", etag: formatMediaEtag("missing", 2) }),
    );

    expect(forbidden.statusCode).toBe(404);
    expect(absent.statusCode).toBe(404);
    expect(forbidden.body).toEqual(absent.body);
    expect(forbiddenStorage.writes).toHaveLength(0);
    expect(absentStorage.writes).toHaveLength(0);
  });

  it("requires the exact strong asset ETag before any object write", async () => {
    await seedAsset();
    const storage = memoryStorage();

    const missing = await invoke(
      handler({ storage }).run,
      makeReq({ includeEtag: false }),
    );
    const stale = await invoke(
      handler({ storage }).run,
      makeReq({ etag: formatMediaEtag("asset-one", 1) }),
    );

    expect(missing.statusCode).toBe(428);
    expect(stale.statusCode).toBe(412);
    expect(stale.headers.get("etag")).toBe(formatMediaEtag("asset-one", 2));
    expect(storage.writes).toHaveLength(0);
  });

  it("writes nothing when the verified bytes are already current", async () => {
    const current = stored({
      originalName: "studio-new.png",
      sizeBytes: PNG.length,
      width: 1,
      height: 1,
      contentHash: NEW_HASH,
      storageKey: finalObjectKey({
        category: "news",
        assetId: "asset-one",
        contentHash: NEW_HASH,
        mimeType: "image/png",
      }),
    });
    current.url = `https://media.njpbs.org/${current.storageKey}`;
    await seedAsset(current);
    const storage = memoryStorage();

    const res = await invoke(handler({ storage }).run);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, changed: false, asset: { version: 2 } });
    expect(storage.writes).toHaveLength(0);
    expect(await documents("admin_logs")).toHaveLength(0);
  });

  it("refuses site-seed or published assets because no safe deployment trigger exists", async () => {
    await seedAsset(stored({ source: "site_seed" }));
    const seededStorage = memoryStorage();
    const seeded = await invoke(handler({ storage: seededStorage }).run);
    expect(seeded.statusCode).toBe(409);
    expect(seededStorage.writes).toHaveLength(0);

    await clearEmulatorFirestore(
      `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
      { method: "DELETE" }, db,
    );
    await seedAsset();
    await db.collection("cmsPages/home/mediaUsage").doc("published").set({
      state: "published",
      sourceVersion: 4,
      assetIds: ["asset-one"],
      occurrenceCount: 1,
    });
    const publishedStorage = memoryStorage();
    const published = await invoke(handler({ storage: publishedStorage }).run);
    expect(published.statusCode).toBe(409);
    expect(publishedStorage.writes).toHaveLength(0);
  });

  it("keeps a working image reference from being replaced with a document", async () => {
    await seedAsset();
    await db.collection("cmsPages/home/mediaUsage").doc("working").set({
      state: "working",
      sourceVersion: 4,
      assetIds: ["asset-one"],
      occurrenceCount: 1,
    });
    const storage = memoryStorage();

    const res = await invoke(handler({
      storage,
      upload: {
        originalName: "studio-new.pdf",
        mimeType: "application/pdf",
        buffer: PDF,
      },
      inspectUploadFn: async () => ({ width: null, height: null }),
    }).run);

    expect(res.statusCode).toBe(400);
    expect(storage.writes).toHaveLength(0);
  });

  it("ignores deployed use from a generation that is no longer active", async () => {
    await seedAsset();
    await Promise.all([
      seedActiveDeployment(8),
      db.collection("cmsPages/home/mediaUsage").doc("deployed-7").set({
        state: "deployed",
        generation: 7,
        assetIds: ["asset-one"],
        occurrenceCount: 1,
      }),
    ]);

    const res = await invoke(handler().run);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, changed: true });
  });

  it("fails closed before R2 when the current public projection is not exact", async () => {
    await seedAsset();
    await db.collection("media_assets_public").doc("asset-one").update({
      url: "https://media.njpbs.org/tampered.png",
    });
    const storage = memoryStorage();

    const res = await invoke(handler({ storage }).run);

    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatch(/operator recovery/i);
    expect(storage.writes).toHaveLength(0);
  });

  it("refuses bytes already owned by a different asset without exposing R2", async () => {
    await seedAsset();
    await db.collection("system").doc("media").collection("hashOwners").doc(NEW_HASH).set({
      state: "committed",
      operation: "upload",
      assetId: "asset-two",
      category: "arts",
      finalKey: "cms-media/arts/asset-two/owned.png",
    });
    const storage = memoryStorage();

    const res = await invoke(handler({ storage }).run);

    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ error: "This file is already in the media library.", duplicateAssetId: "asset-two" });
    expect(storage.writes).toHaveLength(0);
  });

  it.each(["active", "tombstoned"])("discloses a duplicate %s image to a media holder", async (lifecycle) => {
    await seedAsset();
    await db.doc(`system/media/hashOwners/${NEW_HASH}`).set({
      state: "committed", assetId: "asset-two", category: "news",
    });
    await db.collection("media_assets").doc("asset-two").set({ ...stored(), id: "asset-two", lifecycle });
    const res = await invoke(handler().run);
    expect(res.statusCode).toBe(409);
    expect(res.body.duplicateAssetId).toBe("asset-two");
  });

  it("refuses document-to-image replacement even without usage", async () => {
    await seedAsset(stored({ kind: "document", mimeType: "application/pdf" }));
    const { run, storage } = handler();
    expect((await invoke(run)).statusCode).toBe(400);
    expect(storage.writes).toHaveLength(0);
  });

  describe("after a replacement that did not finish", () => {
    const claimRef = () => db.doc("system/media/replacements/asset-one");
    const asset = async () => (await db.doc("media_assets/asset-one").get()).data();
    const picture = async (background) => ({
      originalName: `${background}.png`,
      mimeType: "image/png",
      buffer: await sharp({ create: { width: 4, height: 3, channels: 3, background } }).png().toBuffer(),
    });
    /** Staff save a draft with the image, and staff edit its details. */
    async function otherWork() {
      await db.runTransaction((transaction) => prepareMediaUsageWrite({
        firestore: db, transaction, collection: "cmsPosts", documentId: "story-1", state: "working", sourceVersion: 2,
        usage: { assetIds: ["asset-one"], occurrenceCount: 1 },
      }));
      const body = { assetId: "asset-one", metadata: { altText: "A studio" } };
      const res = makeRes();
      await updateMedia.createCmsUpdateMediaMetadataHandler({
        firestore: db, requirePrincipalFn: async () => actor(), now: () => "2026-08-14T12:01:00.000Z", log: { error: vi.fn(), warn: vi.fn() },
      })({ method: "POST", headers: { "content-type": "application/json", "if-match": formatMediaEtag("asset-one", 2) }, ip: "127.0.0.1", body, rawBody: Buffer.from(JSON.stringify(body)) }, res);
      return res.statusCode;
    }

    it("takes the same file again at once and confirms the object that was already stored", async () => {
      await seedAsset();
      const storage = memoryStorage();
      const failed = await invoke(handler({ storage, commitReplacementFn: async () => { throw new Error("Firestore is away"); } }).run);
      expect(failed.statusCode).toBe(503);
      expect(failed.body).toEqual({ error: "The file was not replaced. Try again.", retryable: true, attemptId: "replace-attempt-one" });
      expect((await claimRef().get()).exists).toBe(false);

      expect((await invoke(handler({ storage, mintId: () => "replace-attempt-two" }).run)).statusCode).toBe(200);
      expect(await asset()).toMatchObject({ contentHash: NEW_HASH, version: 3 });
      expect((await db.doc(`system/media/hashOwners/${NEW_HASH}`).get()).data())
        .toMatchObject({ state: "committed", attemptId: "replace-attempt-two", finalObjectAttemptId: "replace-attempt-one" });
    });

    it("takes the same file again after another image used it and was deleted for good", async () => {
      await seedAsset();
      const storage = memoryStorage();
      expect((await invoke(handler({ storage, commitReplacementFn: async () => { throw new Error("Firestore is away"); } }).run)).statusCode).toBe(503);
      await db.doc(`system/media/hashOwners/${NEW_HASH}`).set({ state: "purged", assetId: "asset-two", attemptId: "upload-attempt" });

      expect((await invoke(handler({ storage, mintId: () => "replace-attempt-two" }).run)).statusCode).toBe(200);
      expect((await db.doc(`system/media/hashOwners/${NEW_HASH}`).get()).data())
        .toMatchObject({ state: "committed", assetId: "asset-one", finalObjectAttemptId: "replace-attempt-one" });
    });

    it("leaves the receipt of another image to the purge that needs it", async () => {
      await seedAsset();
      const owner = { state: "purging", assetId: "asset-two", attemptId: "upload-attempt", purgeEntryId: "asset:asset-two", leaseExpiresAt: "2026-07-01T12:15:00.000Z" };
      const ownerRef = db.doc(`system/media/hashOwners/${NEW_HASH}`);
      await ownerRef.set(owner);
      const res = await invoke(handler().run);
      expect(res.statusCode).toBe(409);
      expect(res.body).toMatchObject({ error: "This file is in use somewhere else. Try again in a few minutes.", retryable: true });
      expect((await ownerRef.get()).data()).toEqual(owner);
      expect((await claimRef().get()).exists).toBe(false);
    });

    it.each(["reserved", "object_ready", "capacity_cleanup"])("takes the file of an upload that stopped as %s", async (state) => {
      await seedAsset();
      await db.doc(`system/media/hashOwners/${NEW_HASH}`).set({ state, assetId: "asset-two", attemptId: "upload-attempt", leaseExpiresAt: "2026-08-14T11:59:00.000Z" });
      expect((await invoke(handler().run)).statusCode).toBe(200);
      expect(await asset()).toMatchObject({ contentHash: NEW_HASH, version: 3 });
    });

    it("takes another file, and later the first one", async () => {
      await seedAsset();
      const storage = memoryStorage({ failFinal: true });
      expect((await invoke(handler({ storage }).run)).statusCode).toBe(503);
      storage.setFailFinal(false);
      const blue = await picture("blue");
      expect((await invoke(handler({ storage, upload: blue, mintId: () => "replace-attempt-two" }).run)).statusCode).toBe(200);
      expect(await asset()).toMatchObject({ originalName: "blue.png", version: 3 });
      expect((await invoke(handler({ storage, mintId: () => "replace-attempt-three" }).run, makeReq({ etag: formatMediaEtag("asset-one", 3) }))).statusCode).toBe(200);
      expect(await asset()).toMatchObject({ contentHash: NEW_HASH, version: 4 });
    });

    it("lets staff save drafts with the image and edit its details", async () => {
      await seedAsset();
      expect((await invoke(handler({ storage: memoryStorage({ failFinal: true }) }).run)).statusCode).toBe(503);
      expect(await otherWork()).toBe(200);
    });

    it("refuses a second replacement while the first one runs", async () => {
      await seedAsset();
      const storage = memoryStorage();
      const blue = await picture("blue");
      let second;
      const first = await invoke(handler({ storage, commitReplacementFn: async (options) => {
        second = await invoke(handler({ storage, upload: blue, mintId: () => "replace-attempt-two" }).run);
        await commitReplacement(options);
      } }).run);
      expect(second.statusCode).toBe(409);
      expect(second.body).toEqual({ error: "This image is already being replaced. Try again in a few minutes.", retryable: true, attemptId: "replace-attempt-one" });
      expect(first.statusCode).toBe(200);
      expect(await asset()).toMatchObject({ contentHash: NEW_HASH, version: 3 });
    });

    it("frees the image 15 minutes after a request was stopped, and that request cannot replace the file any more", async () => {
      await seedAsset();
      const storage = memoryStorage();
      const blue = await picture("blue");
      let minute = 0;
      const now = () => new Date(Date.parse("2026-08-14T12:00:00.000Z") + minute * 60_000);
      const stopped = await invoke(handler({ storage, now, commitReplacementFn: async (options) => {
        minute = 16;
        // The lease ended long ago for the readers, which use the real time.
        expect(await otherWork()).toBe(200);
        expect((await invoke(handler({ storage, now, upload: blue, mintId: () => "replace-attempt-two" }).run, makeReq({ etag: formatMediaEtag("asset-one", 3) }))).statusCode).toBe(200);
        await commitReplacement(options);
      } }).run);
      expect(stopped.statusCode).toBe(503);
      expect(await asset()).toMatchObject({ originalName: "blue.png", altText: "A studio", version: 4 });
    });

    it("does not commit after the lease, also when nothing else changed", async () => {
      await seedAsset();
      const { claim, stored: before } = await reserveReplacement({
        firestore: db, assetId: "asset-one", baseVersion: 2, contentHash: NEW_HASH, actor: actor(),
        upload: { originalName: "studio-new.png", mimeType: "image/png", buffer: PNG, source: null },
        dimensions: { width: 1, height: 1 }, attemptId: "replace-attempt-one",
        nowDate: new Date("2026-08-14T12:00:00.000Z"), publicOrigin: "https://media.njpbs.org",
      });
      const nextOwnerRef = db.doc(`system/media/hashOwners/${NEW_HASH}`);
      const commitAt = async (nowIso) => {
        await markReplacementObjectReady({ firestore: db, claimRef: claimRef(), nextOwnerRef, attemptId: claim.attemptId, finalObjectAttemptId: claim.attemptId, nowIso });
        await commitReplacement({ firestore: db, claimRef: claimRef(), nextOwnerRef, claim, record: replacementRecord(before, claim, nowIso), actor: actor(), source: null, nowIso });
      };
      await expect(commitAt("2026-08-14T12:15:00.000Z")).rejects.toMatchObject({ status: 503 });
      await commitAt("2026-08-14T12:14:59.000Z");
      expect(await asset()).toMatchObject({ contentHash: NEW_HASH, version: 3 });
    });
  });

  it.each(["deployed", "published"])("rechecks %s use before committing a replacement", async (state) => {
    await seedAsset();
    const racingCommit = vi.fn(async (options) => {
      await Promise.all([
        seedActiveDeployment(7),
        db.collection("cmsPages/home/mediaUsage").doc("deployed-7").set({
          state,
          generation: 7,
          assetIds: ["asset-one"],
          occurrenceCount: 1,
        }),
      ]);
      await commitReplacement(options);
    });

    const res = await invoke(handler({ commitReplacementFn: racingCommit }).run);

    expect(res.statusCode).toBe(503);
    expect(racingCommit).toHaveBeenCalledOnce();
    expect((await db.collection("media_assets").doc("asset-one").get()).data())
      .toMatchObject({ contentHash: OLD_HASH, version: 2 });
  });

  async function seedUnpublishedPhoto(before) {
    const profileRef = db.collection("cmsAuthorProfiles").doc("author-one");
    await profileRef.set({ visibility: "private", lifecycle: "active", photo: { assetId: before.id, url: before.url } });
    await profileRef.collection("mediaUsage").doc("working").set({
      state: "working", assetIds: [before.id], occurrenceCount: 1,
    });
  }

  it("refuses replacement while an unpublished author profile retains the photo", async () => {
    const before = stored({ width: 800, height: 800 });
    await seedAsset(before);
    await seedUnpublishedPhoto(before);
    const { run, storage } = handler();

    const res = await invoke(run);

    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/author profile/);
    expect(storage.writes).toEqual([]);
    expect((await db.doc("media_assets/asset-one").get()).data()).toEqual(before);
  });

  it("allows replacement when the photo belongs only to a permanently archived profile", async () => {
    const before = stored({ width: 800, height: 800 });
    await seedAsset(before);
    await seedUnpublishedPhoto(before);
    await db.doc("cmsAuthorProfiles/author-one").update({ lifecycle: "archived" });

    const res = await invoke(handler().run);

    expect(res.statusCode).toBe(200);
    expect((await db.doc("media_assets/asset-one").get()).data()).toMatchObject({
      contentHash: NEW_HASH, version: 3,
    });
    expect((await db.doc("cmsAuthorProfiles/author-one").get()).data().lifecycle).toBe("archived");
  });

  it("rechecks an unpublished author photo attached after replacement reservation", async () => {
    const before = stored({ width: 800, height: 800 });
    await seedAsset(before);
    const { run } = handler({ commitReplacementFn: async options => {
      await seedUnpublishedPhoto(before);
      await commitReplacement(options);
    } });

    const res = await invoke(run);

    // Once immutable bytes were written, a rejected commit uses the existing
    // recovery response rather than the pre-reservation conflict response.
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({ retryable: true, attemptId: "replace-attempt-one" });
    expect((await db.doc("media_assets/asset-one").get()).data()).toEqual(before);
    expect((await db.doc("cmsAuthorProfiles/author-one").get()).data().photo.url).toBe(before.url);
    expect(await documents("mediaPurgeQueue")).toHaveLength(0);
  });

  it("returns the proposed attempt after an ambiguous reservation commit", async () => {
    await seedAsset();
    const ambiguousReservation = vi.fn(async (options) => {
      await reserveReplacement(options);
      throw new Error("Firestore response lost");
    });
    const storage = memoryStorage();
    const run = createCmsReplaceMediaBinaryHandler({
      firestore: db,
      requirePrincipalFn: async () => actor(),
      parseUploadFn: async () => ({
        originalName: "studio-new.png",
        mimeType: "image/png",
        buffer: PNG,
        fields: { assetId: "asset-one" },
      }),
      storageFactory: () => storage,
      mintId: () => "replace-attempt-one",
      now: () => new Date("2026-08-14T12:00:00.000Z"),
      maxUploadBytes: 25 * 1024 * 1024,
      publicOrigin: "https://media.njpbs.org",
      reserveReplacementFn: ambiguousReservation,
      log: { error: vi.fn(), warn: vi.fn() },
    });

    const res = await invoke(run);

    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({
      error: "The file was not replaced. Try again.",
      retryable: true,
      attemptId: "replace-attempt-one",
    });
    expect(storage.writes).toHaveLength(0);
    // The claim was written, although its answer was lost.
    expect((await db.doc("system/media/replacements/asset-one").get()).exists).toBe(false);
  });

  it("confirms an ambiguous Firestore commit from exact records instead of writing twice", async () => {
    await seedAsset();
    const ambiguousCommit = vi.fn(async (options) => {
      await commitReplacement(options);
      throw new Error("Firestore response lost");
    });

    const res = await invoke(handler({ commitReplacementFn: ambiguousCommit }).run);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, changed: true, asset: { version: 3 } });
    expect(ambiguousCommit).toHaveBeenCalledOnce();
    expect(await documents("admin_logs")).toHaveLength(1);
  });

  it("confirms an exact retry after the success response is lost", async () => {
    await seedAsset();
    const storage = memoryStorage();
    const first = await invoke(handler({ storage }).run);
    expect(first.statusCode).toBe(200);
    const writesAfterCommit = storage.writes.length;

    const retry = await invoke(handler({ storage }).run);

    expect(retry.statusCode).toBe(200);
    expect(retry.body).toMatchObject({
      success: true,
      changed: false,
      asset: { id: "asset-one", version: 3 },
    });
    expect(retry.headers.get("etag")).toBe(formatMediaEtag("asset-one", 3));
    expect(storage.writes).toHaveLength(writesAfterCommit);
    expect(await documents("admin_logs")).toHaveLength(1);
  });

  it("confirms an optimized file after a lost response only for the same original", async () => {
    await seedAsset();
    const original = await sharp({
      create: { width: 4, height: 3, channels: 3, background: "red" },
    }).png().toBuffer();
    const different = await sharp(original).withMetadata({ density: 144 }).png().toBuffer();
    expect(different).not.toEqual(original);
    const processOriginal = (buffer) => media.processUploadImage(
      buffer, "image/png", "webp", { width: 4, height: 3 },
    );
    const processed = await processOriginal(original);
    expect((await processOriginal(different)).buffer).toEqual(processed.buffer);

    const storage = memoryStorage();
    const masterStorageFactory = () => ({ putIfAbsent: vi.fn() });
    const options = (buffer, retry = false) => ({
      storage,
      masterStorageFactory,
      upload: {
        buffer, mimeType: "image/png", originalName: "new.png",
        fields: { imageProcessing: "webp" },
      },
      ...(retry ? { now: () => new Date("2026-08-14T12:16:00.000Z") } : {}),
    });
    const first = await invoke(handler(options(original)).run);
    expect(first.statusCode).toBe(200);
    const assetRef = db.doc("media_assets/asset-one");
    const claimRef = db.doc("system/media/replacements/asset-one");
    const before = (await assetRef.get()).data();
    const { master } = before;
    expect(master).toMatchObject({
      retained: true, contentHash: createHash("sha256").update(original).digest("hex"),
    });
    const writesBefore = storage.writes.length;

    const refused = await invoke(handler(options(different, true)).run);
    expect(refused.statusCode).toBe(412);
    expect(refused.body.success).toBeUndefined();
    expect((await assetRef.get()).data()).toEqual(before);
    expect(storage.writes).toHaveLength(writesBefore);

    const exact = await invoke(handler(options(original, true)).run);
    expect(exact.statusCode).toBe(200);
    expect(exact.body).toMatchObject({
      success: true, changed: false, asset: { version: 3 },
    });
    expect((await assetRef.get()).data().master).toEqual(master);
    expect((await claimRef.get()).exists).toBe(false);
    expect(await documents("admin_logs")).toHaveLength(1);
  });

  it("keeps a committed staging cleanup retryable after a transient deletion failure", async () => {
    await seedAsset();
    const storage = memoryStorage({ failDeleteStaging: true });

    const first = await invoke(handler({ storage }).run);

    expect(first.statusCode).toBe(200);
    expect(storage.objects.has("cms-media-staging/replace-attempt-one")).toBe(true);
    const ownerRef = db
      .collection("system")
      .doc("media")
      .collection("hashOwners")
      .doc(NEW_HASH);
    expect((await ownerRef.get()).data()).toMatchObject({
      stagingCleanupPending: true,
    });

    storage.setFailDeleteStaging(false);
    const retry = await invoke(handler({ storage }).run);

    expect(retry.statusCode).toBe(200);
    expect(retry.body).toMatchObject({ success: true, changed: false });
    expect(storage.objects.has("cms-media-staging/replace-attempt-one")).toBe(false);
    expect((await ownerRef.get()).data()).not.toHaveProperty(
      "stagingCleanupPending",
    );
  });
});

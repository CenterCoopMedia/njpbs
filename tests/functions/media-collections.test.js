import { isolatedFirestore, clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import admin from "../helpers/firebase-admin.js";
import collections from "../../functions/media-collections.js";
import contract from "../../functions/lib/media-collections.js";
import subclips from "../../functions/video-subclips.js";
import sourceMedia from "../../functions/lib/source-media-contract.js";
import rendition from "../../functions/lib/source-media-rendition.js";

const {
  createCmsListMediaCollectionItemsHandler,
  createCmsListMediaCollectionsHandler,
  createCmsMutateMediaCollectionHandler,
  createCmsSetMediaCollectionItemsHandler,
} = collections;
const {
  collectionDocumentId,
  collectionRequestDocumentId,
  parseListCollectionsRequest,
  parseMutateCollectionRequest,
  parseSetCollectionItemsRequest,
  requestFingerprint,
} = contract;

const actor = (
  uid = "staff-1",
  approvedActive = true,
  grants = [{ role: "super_admin" }],
  overrides = {},
) => ({
  uid,
  email: `${uid}@example.org`,
  emailVerified: true,
  approvedActive,
  principal: { id: uid, grants },
  ...overrides,
});

function response() {
  const res = { statusCode: 0, body: null, headersSent: false, headers: new Map() };
  res.set = (name, value) => { res.headers.set(name.toLowerCase(), value); return res; };
  res.status = (statusCode) => { res.statusCode = statusCode; return res; };
  res.json = (body) => { res.body = body; res.headersSent = true; return res; };
  return res;
}

function request(body, appCheck = false) {
  return {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      ...(appCheck ? { "x-firebase-appcheck": "app-check-token" } : {}),
    },
    rawBody: Buffer.from(JSON.stringify(body)),
  };
}

function storedAsset(overrides = {}) {
  return {
    name: "Collection image",
    originalName: "collection.png",
    category: "news",
    categories: ["news"],
    tags: [],
    description: null,
    altText: "Collection image",
    license: "Station owned",
    credit: null,
    mimeType: "image/png",
    kind: "image",
    sizeBytes: 128,
    width: 10,
    height: 10,
    url: "https://media.njpbs.org/cms-media/news/collection.png",
    source: "upload",
    lifecycle: "active",
    version: 3,
    createdAt: "2026-09-20T12:00:00.000Z",
    createdBy: "staff-1",
    updatedAt: "2026-09-21T12:00:00.000Z",
    updatedBy: "staff-1",
    ...overrides,
  };
}

const VOICEOVER_TAKE_ID = "soft-spoken-watching-station-01";
const VOICEOVER_ASSET_ID = `voiceover-${VOICEOVER_TAKE_ID}`;
const VOICEOVER_FLAGS = ["alternate-read", "producer-review"];

function storedVoiceover(overrides = {}) {
  return storedAsset({
    name: "Watching station, soft spoken, take 1",
    originalName: `${VOICEOVER_TAKE_ID}.wav`,
    description: "Private station voiceover",
    altText: null,
    mimeType: "audio/wav",
    kind: "audio",
    sizeBytes: 48_256,
    width: null,
    height: null,
    url: `https://admin.njpbs.org/media/voiceovers?asset=${VOICEOVER_ASSET_ID}`,
    source: "voiceover",
    voiceoverTakeId: VOICEOVER_TAKE_ID,
    voiceover: {
      manifestVersion: 1,
      id: VOICEOVER_TAKE_ID,
      family_id: "watching-station",
      family: "Watching station",
      take: 1,
      style: "soft-spoken",
      performer_id: "jules-avery",
      performer_name: "Jules Avery",
      text: "You're watching NJ PBS.",
      display_text: "You're watching NJ PBS.",
      complete: true,
      flags: VOICEOVER_FLAGS,
      duration_seconds: 2.058,
    },
    storageKey: `takes/v1/${VOICEOVER_TAKE_ID}.wav`,
    contentHash: "a".repeat(64),
    ...overrides,
  });
}

function storedSourceAsset(id, overrides = {}) {
  return {
    sourceId: "video-library",
    lifecycle: "active",
    name: `Video ${id}`,
    originalName: `${id}.mp4`,
    description: null,
    nameSort: `video ${id}`,
    updatedAtSort: "2026-09-21T12:00:00.000Z",
    mimeType: "video/mp4",
    kind: "video",
    sizeBytes: 1024,
    preview: "browser",
    rightsStatus: "complete",
    license: "Station owned",
    credit: null,
    tags: [],
    version: 2,
    createdBy: "staff-1",
    createdAt: "2026-09-20T12:00:00.000Z",
    updatedAt: "2026-09-21T12:00:00.000Z",
    objectKey: `${id}.mp4`,
    objectVersionId: "private-version",
    ...overrides,
  };
}

describe("media collection contract", () => {
  it("declares the private, all-staff, shared, and nested list indexes", () => {
    const indexes = JSON.parse(readFileSync(
      new URL("../../firestore.indexes.json", import.meta.url),
      "utf8",
    )).indexes.filter((index) => index.collectionGroup === "mediaCollections");
    expect(indexes).toHaveLength(4);
    expect(indexes.map((index) => index.fields.map((field) => field.fieldPath)))
      .toEqual(expect.arrayContaining([
        ["scope", "ownerUid", "lifecycle", "updatedAt", "__name__"],
        ["scope", "lifecycle", "updatedAt", "__name__"],
        ["parentId", "lifecycle", "updatedAt", "__name__"],
        ["sharing", "lifecycle", "updatedAt", "__name__"],
      ]));
  });

  it("uses actor-bound deterministic ids and strict private or all-staff scopes", () => {
    expect(collectionDocumentId("staff-1", "request_12345678"))
      .toMatch(/^[0-9a-f]{64}$/);
    expect(collectionDocumentId("staff-1", "request_12345678"))
      .not.toBe(collectionDocumentId("staff-2", "request_12345678"));
    expect(parseMutateCollectionRequest({
      action: "create",
      requestId: "request_12345678",
      scope: "all_staff",
      name: "  Shared selects  ",
    })).toMatchObject({ scope: "all_staff", name: "Shared selects" });
    expect(() => parseMutateCollectionRequest({
      action: "create",
      requestId: "request_12345678",
      scope: "team",
      name: "Unapproved scope",
    })).toThrow(/scope/i);
    expect(() => parseMutateCollectionRequest({
      action: "move",
      requestId: "request_12345678",
      collectionId: "a".repeat(64),
      baseVersion: 1,
    })).toThrow(/parent/i);
    expect(parseMutateCollectionRequest({
      action: "create",
      requestId: "request_12345678",
      scope: "private",
      name: "Shore b-roll",
      color: "blue",
    })).toMatchObject({ color: "blue" });
    const omittedColor = parseMutateCollectionRequest({
      action: "create",
      requestId: "request_12345678",
      scope: "private",
      name: "Shore b-roll",
    });
    expect(omittedColor).not.toHaveProperty("color");
    expect(requestFingerprint(omittedColor)).toBe(requestFingerprint({
      action: "create",
      requestId: "request_12345678",
      scope: "private",
      name: "Shore b-roll",
      description: "",
    }));
    expect(() => parseMutateCollectionRequest({
      action: "create",
      requestId: "request_12345678",
      scope: "private",
      name: "Shore b-roll",
      color: "pink",
    })).toThrow(/color/i);
  });

  it("rejects storage coordinates, unknown fields, oversized batches, and unbound cursors", () => {
    expect(() => parseSetCollectionItemsRequest({
      collectionId: "a".repeat(64),
      requestId: "request_12345678",
      baseMembershipVersion: 1,
      present: true,
      refs: [{ backend: "r2", id: "asset-1", storageKey: "private" }],
    })).toThrow(/unknown asset reference field/i);
    expect(() => parseSetCollectionItemsRequest({
      collectionId: "a".repeat(64),
      requestId: "request_12345678",
      baseMembershipVersion: 1,
      present: true,
      refs: Array.from({ length: 31 }, (_, index) => ({
        backend: "r2",
        id: `asset-${index}`,
      })),
    })).toThrow(/too many/i);
    expect(() => parseListCollectionsRequest({
      scope: "private",
      lifecycle: "active",
      cursor: Buffer.from(JSON.stringify({
        v: 1,
        uid: "other",
        scope: "private",
        lifecycle: "active",
        kind: "collections",
        seconds: 1,
        nanoseconds: 0,
        id: "a".repeat(64),
      })).toString("base64url"),
    }, "staff-1")).toThrow(/cursor/i);
  });
});

describe("media collection service", () => {
  let db;
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };

  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error("Use the Firestore emulator for media collection tests");
    }
    if (!admin.apps.length) admin.initializeApp({ projectId: "demo-njpbs" });
    db = isolatedFirestore("media-collections.test.js");
  });

  beforeEach(async () => {
    await clearEmulatorFirestore(
      `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`,
      { method: "DELETE" }, db);
    await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
    await db.doc("media_assets/asset-1").set(storedAsset());
    await db.doc("media_assets/asset-2").set(storedAsset({ name: "Second image" }));
    await Promise.all([
      "staff-1", "staff-2", "voiceover-collector", "voiceover-collector-2",
      "voiceover-collector-3",
    ].map((uid) => db.doc(`users/${uid}`).set({ active: true, accessTier: "owner" })));
    await Promise.all(["news", "archive"].map((id) =>
      db.doc(`sections/${id}`).set({ label: id })));
    await Promise.all([
      "voiceover-collector", "voiceover-collector-2", "voiceover-collector-3",
    ].map(uid => db.doc(`users/${uid}`).set({ active: true, accessTier: "viewer" })));
    log.error.mockClear();
  });

  async function invoke(factory, body, currentActor = actor(), deps = {}) {
    const res = response();
    await factory({
      firestore: db,
      requirePrincipalFn: vi.fn(async () => currentActor),
      isActiveFn: vi.fn(async () => currentActor.approvedActive),
      verifyAppCheckFn: vi.fn(async () => true),
      log,
      ...deps,
    })(request(body, true), res);
    return res;
  }

  const mutate = (body, currentActor, deps) =>
    invoke(createCmsMutateMediaCollectionHandler, body, currentActor, deps);
  const setItems = (body, currentActor, deps) =>
    invoke(createCmsSetMediaCollectionItemsHandler, body, currentActor, deps);
  const list = (body, currentActor, deps) =>
    invoke(createCmsListMediaCollectionsHandler, body, currentActor, deps);
  const listItems = (body, currentActor, deps) =>
    invoke(createCmsListMediaCollectionItemsHandler, body, currentActor, deps);

  async function create(
    scope = "private",
    currentActor = actor(),
    name = scope === "private" ? "My selects" : "Team selects",
  ) {
    const requestId = randomUUID();
    const result = await mutate({
      action: "create",
      requestId,
      scope,
      name,
      description: "Current choices",
    }, currentActor);
    expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
    return { ...result.body.collection, requestId };
  }

  async function collectionState(collectionId) {
    const collectionRef = db.doc(`mediaCollections/${collectionId}`);
    const [collection, items, receipts, audits] = await Promise.all([
      collectionRef.get(),
      collectionRef.collection("items").get(),
      collectionRef.collection("requests").get(),
      db.collection("admin_logs").get(),
    ]);
    const records = (snapshot) => snapshot.docs.map((doc) => ({
      id: doc.id, data: doc.data(),
    }));
    return { collection: collection.data(), items: records(items),
      receipts: records(receipts), audits: records(audits) };
  }

  function setSharing(collection, uid, permission, currentActor = actor(), requestId = randomUUID()) {
    return mutate({
      action: "set_sharing", collectionId: collection.id, baseVersion: collection.version,
      requestId, uid, permission,
    }, currentActor);
  }

  it("alerts a colleague once, and only when they get a new grant", async () => {
    const alertsOf = async (uid) => (await db.collection(`mediaAlerts/${uid}/alerts`).get()).docs.map((doc) => doc.data());
    let collection = await create("private");
    const share = async (permission, requestId) => {
      const result = await setSharing(collection, "staff-2", permission, actor(), requestId);
      expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
      return result.body.collection;
    };
    const requestId = randomUUID();
    const shared = await share("view", requestId);
    // The same request again, then a changed level.
    await share("view", requestId);
    collection = shared;
    collection = await share("organize");
    expect(await alertsOf("staff-2")).toEqual([expect.objectContaining({
      kind: "collection_shared", collectionId: collection.id, actorUid: "staff-1" })]);
    collection = await share(null);
    expect(await alertsOf("staff-2")).toHaveLength(1);
    // A grant after a removal is new again.
    await share("view");
    expect(await alertsOf("staff-2")).toHaveLength(2);
    expect(await alertsOf("staff-1")).toEqual([]);
  });

  const writeCases = ["private", "all_staff"].flatMap((scope) =>
    ["inactive", "missing", "tier-revoked", "invalid-tier"].flatMap((account) =>
      ["create", "update", "add", "remove"].map((operation) => ({
        scope, account, operation,
      }))));

  it.each(writeCases)(
    "rejects collection writes after $account admission changes: $scope $operation",
    async ({ scope, account, operation }) => {
      const currentActor = account === "invalid-tier"
        ? actor("staff-1", true, [{ role: "editor", sections: ["news"],
          registeredMediaSections: ["news"] }])
        : actor();
      if (account === "invalid-tier") {
        await db.doc("users/staff-1").set({ active: true, accessTier: "editor",
          grants: [{ role: "editor", sections: ["news"] }] });
      }
      const requestId = randomUUID();
      const collection = operation === "create"
        ? { id: collectionDocumentId("staff-1", requestId) }
        : await create(scope, currentActor);
      const refs = [{ backend: "r2", id: "asset-1" }];
      if (operation === "remove") {
        expect((await setItems({ collectionId: collection.id, requestId: randomUUID(),
          baseMembershipVersion: 1, present: true, refs }, currentActor)).statusCode).toBe(200);
      }
      const metadata = operation === "create" || operation === "update";
      const body = metadata
        ? { action: operation, requestId, name: "Changed collection",
          ...(operation === "create" ? { scope }
            : { collectionId: collection.id, baseVersion: 1 }) }
        : { collectionId: collection.id, requestId, refs,
          baseMembershipVersion: operation === "remove" ? 2 : 1,
          present: operation === "add" };
      const before = await collectionState(collection.id);
      // Authentication already captured an active actor before this staff change.
      if (account === "missing") await db.doc("users/staff-1").delete();
      else if (account === "tier-revoked") await db.doc("users/staff-1").update({ accessTier: null });
      else if (account === "invalid-tier") await db.doc("users/staff-1").update({ accessTier: "invalid" });
      else await db.doc("users/staff-1").update({ active: false });

      const result = await (metadata ? mutate : setItems)(body, currentActor);

      expect(result.statusCode).toBe(403);
      expect(result.body).toEqual({ error: "Media collection access denied" });
      if (account === "tier-revoked" || account === "invalid-tier") {
        expect((await db.doc("users/staff-1").get()).data().active).toBe(true);
      }
      expect(await collectionState(collection.id)).toEqual(before);
    },
  );

  it.each(["metadata", "membership"].flatMap((kind) =>
    ["replay", "retry"].map((phase) => ({ kind, phase }))))(
    "rejects collection $kind after tier revocation during $phase",
    async ({ kind, phase }) => {
      const currentActor = actor("staff-1", true, [{ role: "editor" }]);
      await db.doc("users/staff-1").set({ active: true, accessTier: "editor" });
      const collection = await create("all_staff", currentActor);
      const body = kind === "metadata"
        ? { action: "update", collectionId: collection.id, requestId: randomUUID(),
          baseVersion: 1, name: "Renamed collection" }
        : { collectionId: collection.id, requestId: randomUUID(), baseMembershipVersion: 1,
          present: true, refs: [{ backend: "r2", id: "asset-1" }] };
      const write = kind === "metadata" ? mutate : setItems;
      if (phase === "replay") expect((await write(body, currentActor)).statusCode).toBe(200);
      const before = await collectionState(collection.id);
      let retry = false;
      const firestore = {
        collection: db.collection.bind(db),
        runTransaction: (callback) => db.runTransaction(async (transaction) => {
          if (retry) {
            await db.doc("users/staff-1").update({ accessTier: "invalid" });
            return callback(transaction);
          }
          await callback(transaction);
          retry = true;
          throw Object.assign(new Error("Transaction aborted"), { code: 10 });
        }),
      };
      if (phase === "replay") await db.doc("users/staff-1").update({ accessTier: "invalid" });

      const result = await write(body, currentActor, phase === "retry" ? { firestore } : {});

      expect(result.statusCode).toBe(403);
      expect(result.body).toEqual({ error: "Media collection access denied" });
      expect((await db.doc("users/staff-1").get()).data()).toMatchObject({
        active: true, accessTier: "invalid",
      });
      expect(await collectionState(collection.id)).toEqual(before);
    },
  );

  it.each([
    { tier: "admin", role: "admin" },
    { tier: "viewer", role: "staff" },
    { tier: "contributor", role: "contributor" },
  ])("allows collection writes with the current $tier access tier", async ({ tier, role }) => {
    await db.doc("users/staff-1").set({ active: true, accessTier: tier });
    await db.doc(`media_assets/${VOICEOVER_ASSET_ID}`).set(storedVoiceover());
    const currentActor = actor("staff-1", true, [{ tier, role }]);
    const collection = await create("all_staff", currentActor);
    const added = await setItems({ collectionId: collection.id, requestId: randomUUID(),
      baseMembershipVersion: 1, present: true,
      refs: [{ backend: "r2", id: VOICEOVER_ASSET_ID }] }, currentActor);
    expect(added.statusCode, JSON.stringify(added.body)).toBe(200);
    expect(await collectionState(collection.id)).toMatchObject({
      collection: { itemCount: 1, membershipVersion: 2 },
      items: [expect.objectContaining({ data: expect.objectContaining({
        ref: { backend: "r2", id: VOICEOVER_ASSET_ID },
      }) })],
    });
  });

  it.each(["metadata", "membership"])(
    "rejects collection receipt replays after deactivation: %s",
    async (kind) => {
      const collection = await create("all_staff");
      const requestId = randomUUID();
      const body = kind === "metadata"
        ? { action: "update", collectionId: collection.id, requestId,
          baseVersion: 1, name: "Renamed collection" }
        : { collectionId: collection.id, requestId, baseMembershipVersion: 1,
          present: true, refs: [{ backend: "r2", id: "asset-1" }] };
      const write = kind === "metadata" ? mutate : setItems;
      expect((await write(body)).statusCode).toBe(200);
      const before = await collectionState(collection.id);
      await db.doc("users/staff-1").update({ active: false });

      const replay = await write(body);

      expect(replay.statusCode).toBe(403);
      expect(replay.body).toEqual({ error: "Media collection access denied" });
      expect(await collectionState(collection.id)).toEqual(before);
    },
  );

  it.each(["metadata", "membership"])(
    "rejects collection writes after deactivation during a database retry: %s",
    async (kind) => {
      const collection = await create("all_staff");
      const requestId = randomUUID();
      const body = kind === "metadata"
        ? { action: "update", collectionId: collection.id, requestId,
          baseVersion: 1, name: "Renamed collection" }
        : { collectionId: collection.id, requestId, baseMembershipVersion: 1,
          present: true, refs: [{ backend: "r2", id: "asset-1" }] };
      const before = await collectionState(collection.id);
      let retry = false;
      const firestore = {
        collection: db.collection.bind(db),
        runTransaction: (callback) => db.runTransaction(async (transaction) => {
          if (retry) {
            await db.doc("users/staff-1").update({ active: false });
            return callback(transaction);
          }
          await callback(transaction);
          retry = true;
          // Inject a retryable database failure; the SDK rolls back the first attempt.
          throw Object.assign(new Error("Transaction aborted"), { code: 10 });
        }),
      };

      const result = await (kind === "metadata" ? mutate : setItems)(
        body, actor(), { firestore },
      );

      expect(result.statusCode).toBe(403);
      expect(result.body).toEqual({ error: "Media collection access denied" });
      expect((await db.doc("users/staff-1").get()).data().active).toBe(false);
      expect(await collectionState(collection.id)).toEqual(before);
    },
  );

  it("requires App Check before authentication for mutations", async () => {
    const requirePrincipalFn = vi.fn();
    const handler = createCmsMutateMediaCollectionHandler({
      firestore: db,
      verifyAppCheckFn: vi.fn(async () => {
        throw Object.assign(new Error("Missing App Check token"), { status: 401 });
      }),
      requirePrincipalFn,
      log,
    });
    const res = response();
    await handler(request({
      action: "create",
      requestId: randomUUID(),
      scope: "private",
      name: "Private",
    }), res);
    expect(res.statusCode).toBe(401);
    expect(requirePrincipalFn).not.toHaveBeenCalled();
    expect((await db.collection("mediaCollections").get()).empty).toBe(true);
  });

  it("keeps private collections owner-only while all active staff can organize shared collections", async () => {
    const privateCollection = await create("private");
    const sharedCollection = await create("all_staff");
    const other = actor("staff-2");

    expect((await listItems({ collectionId: privateCollection.id }, other)).statusCode)
      .toBe(404);
    const rename = await mutate({
      action: "update",
      requestId: randomUUID(),
      collectionId: sharedCollection.id,
      baseVersion: sharedCollection.version,
      name: "Shared by another staff member",
    }, other);
    expect(rename.statusCode, JSON.stringify(rename.body)).toBe(200);
    expect(rename.body.collection.name).toBe("Shared by another staff member");
    expect(rename.body.collection).not.toHaveProperty("itemCount");
    expect(rename.body.collection).not.toHaveProperty("ownerUid");
    expect((await setSharing(sharedCollection, other.uid, "view")).statusCode).toBe(403);
  });

  it("lets owners delegate sharing and revoke it without transferring owner authority", async () => {
    const owner = actor();
    const manager = actor("staff-2");
    const reader = actor("voiceover-collector");
    const collection = await create("private", owner);
    const query = { collectionId: collection.id };
    const delegated = await setSharing(collection, manager.uid, "manage_sharing", owner);
    expect(delegated.statusCode).toBe(200);
    const current = delegated.body.collection;
    expect((await listItems(query, manager)).body).toMatchObject({
      collection: { access: "manage_sharing", canEdit: true },
      sharing: [{ uid: manager.uid, permission: "manage_sharing" }],
    });
    expect((await setSharing(current, reader.uid, "manage_sharing", manager)).statusCode).toBe(403);
    expect((await setSharing(current, owner.uid, "view", manager)).statusCode).toBe(403);
    expect((await setSharing(current, manager.uid, null, manager)).statusCode).toBe(403);

    const requestId = randomUUID();
    const shared = await setSharing(current, reader.uid, "view", manager, requestId);
    expect(shared.statusCode).toBe(200);
    const view = await listItems(query, reader);
    expect(view.body.collection).toMatchObject({ access: "view", canEdit: false, shared: true });
    expect(view.body.collection).not.toHaveProperty("itemCount");
    expect(view.body).not.toHaveProperty("sharing");
    const version = shared.body.collection.version;
    const rename = await mutate({ action: "update", ...query, baseVersion: version,
      requestId: randomUUID(), name: "Reader rename" }, reader);
    expect(rename.statusCode).toBe(403);
    const add = await setItems({ ...query, requestId: randomUUID(), baseMembershipVersion: 1,
      present: true, refs: [{ backend: "r2", id: "asset-1" }] }, reader);
    expect(add.statusCode).toBe(403);

    expect((await setSharing(shared.body.collection, manager.uid, null, owner)).statusCode).toBe(200);
    expect((await setSharing(current, reader.uid, "view", manager, requestId)).statusCode).toBe(404);
    expect((await listItems(query, manager)).statusCode).toBe(404);
    expect((await listItems(query, reader)).statusCode).toBe(200);
  });

  it("filters assets and blocks changes to inaccessible items for a private collection delegate", async () => {
    const delegate = actor("voiceover-collector-3", true, [
      { role: "contributor", sections: ["news"], registeredMediaSections: ["news"] },
    ], { emailVerified: false });
    const collection = await create();
    const query = { collectionId: collection.id };
    const protectedRef = { backend: "r2", id: VOICEOVER_ASSET_ID };
    const visibleRef = { backend: "s3", sourceId: "video-library", id: "accessible-video" };
    const deps = { registryFn: () => new Map([[
      "video-library", { id: "video-library", prefix: "", access: "active_staff" },
    ]]) };
    await db.doc(`media_assets/${VOICEOVER_ASSET_ID}`).set(storedVoiceover());
    await db.doc(`mediaSourceAssets/${visibleRef.id}`).set(storedSourceAsset(visibleRef.id));
    const added = await setItems({ ...query, requestId: randomUUID(), baseMembershipVersion: 1,
      present: true, refs: [protectedRef, visibleRef] }, actor(), deps);
    expect(added.statusCode).toBe(200);
    const covered = await mutate({ action: "update", ...query, baseVersion: collection.version,
      requestId: randomUUID(), coverRef: protectedRef });
    expect(covered.statusCode).toBe(200);
    const shared = await setSharing(covered.body.collection, delegate.uid, "organize");
    expect(shared.statusCode).toBe(200);

    const view = await listItems(query, delegate, deps);
    expect(view.body.collection).toMatchObject({ access: "organize", canEdit: true, cover: null });
    expect(view.body.items).toEqual([expect.objectContaining({ ref: visibleRef, available: true })]);
    const removal = { ...query, baseMembershipVersion: added.body.membershipVersion, present: false };
    const before = await collectionState(collection.id);
    expect((await setItems({ ...removal, requestId: randomUUID(), refs: [protectedRef] }, delegate)).statusCode).toBe(404);
    expect(await collectionState(collection.id)).toEqual(before);
    expect((await setItems({ ...removal, requestId: randomUUID(), refs: [visibleRef] }, delegate, deps)).statusCode).toBe(200);
    const renamed = await mutate({ action: "update", ...query, baseVersion: shared.body.collection.version,
      requestId: randomUUID(), name: "Organized selects" }, delegate);
    expect(renamed.statusCode).toBe(200);
    const { audits } = await collectionState(collection.id);
    expect(audits.map(({ data }) => data)).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorUid: delegate.uid, action: "media_collection_items_remove" }),
      expect.objectContaining({ actorUid: delegate.uid, action: "media_collection_update" }),
    ]));
  });

  it("rechecks collection sharing on a retried membership write", async () => {
    const delegate = actor("staff-2");
    const collection = await create();
    const shared = await setSharing(collection, delegate.uid, "organize");
    expect(shared.statusCode).toBe(200);
    let retry = false;
    const firestore = {
      collection: db.collection.bind(db),
      runTransaction: (callback) => db.runTransaction(async transaction => {
        if (retry) {
          expect((await setSharing(shared.body.collection, delegate.uid, "view")).statusCode).toBe(200);
          return callback(transaction);
        }
        await callback(transaction);
        retry = true;
        throw Object.assign(new Error("Transaction aborted"), { code: 10 });
      }),
    };
    const add = await setItems({ collectionId: collection.id, requestId: randomUUID(), baseMembershipVersion: 1,
      present: true, refs: [{ backend: "r2", id: "asset-1" }] }, delegate, { firestore });
    expect(add.statusCode).toBe(403);
    const state = await collectionState(collection.id);
    expect(state.items).toEqual([]);
    expect(state.collection.membershipVersion).toBe(1);
  });

  it("makes duplicate concurrent membership idempotent and preserves asset records", async () => {
    const collection = await create("all_staff");
    const requestId = randomUUID();
    const body = {
      collectionId: collection.id,
      requestId,
      baseMembershipVersion: 1,
      present: true,
      refs: [{ backend: "r2", id: "asset-1" }],
    };
    const before = (await db.doc("media_assets/asset-1").get()).data();
    const attempts = await Promise.all([setItems(body), setItems(body)]);
    expect(attempts.map((result) => result.statusCode)).toEqual([200, 200]);
    expect(attempts.every((result) => result.body.changed)).toBe(true);
    expect(attempts.filter((result) => result.body.replayed)).toHaveLength(1);
    expect(attempts.map((result) => result.body.changedRefs)).toEqual([
      [{ backend: "r2", id: "asset-1" }],
      [{ backend: "r2", id: "asset-1" }],
    ]);
    expect(attempts.every((result) => result.body.hiddenChangedCount === 0)).toBe(true);
    const stored = (await db.doc(`mediaCollections/${collection.id}`).get()).data();
    expect(stored).toMatchObject({ itemCount: 1, membershipVersion: 2 });
    expect((await db.collection(`mediaCollections/${collection.id}/items`).get()).size)
      .toBe(1);
    expect((await db.doc("media_assets/asset-1").get()).data()).toEqual(before);
    const audits = await db.collection("admin_logs")
      .where("target.documentId", "==", collection.id).get();
    expect(audits.docs.filter((entry) =>
      entry.data().action === "media_collection_items_add")).toHaveLength(1);
    const receipt = (await db.doc(
      `mediaCollections/${collection.id}/requests/${collectionRequestDocumentId("staff-1", requestId)}`,
    ).get()).data();
    expect(receipt.changedRefs).toEqual([{ backend: "r2", id: "asset-1" }]);
  });

  it("adds and lists a canonical voiceover without exposing its private locator", async () => {
    await db.doc(`media_assets/${VOICEOVER_ASSET_ID}`).set(storedVoiceover());
    await db.doc("media_assets/news-image").set(storedAsset());
    const newsReader = actor("voiceover-collector", true, [
      { role: "contributor", sections: ["news"], registeredMediaSections: ["news"] },
    ]);
    const archiveReader = actor("voiceover-collector-2", true, [
      { role: "contributor", sections: ["archive"], registeredMediaSections: ["archive"] },
    ]);
    const unverifiedNewsReader = actor("voiceover-collector-3", true, [
      { role: "contributor", sections: ["news"], registeredMediaSections: ["news"] },
    ], { emailVerified: false });
    const collection = await create("all_staff", newsReader);
    const ref = { backend: "r2", id: VOICEOVER_ASSET_ID };

    const added = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: collection.membershipVersion,
      present: true,
      refs: [ref],
    }, newsReader);
    expect(added.statusCode, JSON.stringify(added.body)).toBe(200);
    expect(added.body).toMatchObject({
      changed: true,
      changedRefs: [ref],
      hiddenChangedCount: 0,
    });

    const listed = await listItems({ collectionId: collection.id }, newsReader);
    expect(listed.statusCode, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0]).toMatchObject({
      ref,
      available: true,
      asset: {
        id: VOICEOVER_ASSET_ID,
        source: "voiceover",
        kind: "audio",
        mimeType: "audio/wav",
        voiceoverTakeId: VOICEOVER_TAKE_ID,
        voiceover: {
          performer_name: "Jules Avery",
          flags: VOICEOVER_FLAGS,
        },
      },
    });
    expect(JSON.stringify(listed.body)).not.toMatch(/storageKey|contentHash|takes\/v1\//);

    const covered = await mutate({
      action: "update",
      requestId: randomUUID(),
      collectionId: collection.id,
      baseVersion: collection.version,
      coverRef: ref,
    }, newsReader);
    expect(covered.statusCode, JSON.stringify(covered.body)).toBe(200);
    const unverifiedCollections = await list({
      scope: "all_staff",
      lifecycle: "active",
    }, unverifiedNewsReader);
    expect(unverifiedCollections.statusCode).toBe(200);
    expect(unverifiedCollections.body.collections).toEqual([
      expect.objectContaining({ id: collection.id, cover: null }),
    ]);
    const unverifiedItems = await listItems({
      collectionId: collection.id,
    }, unverifiedNewsReader);
    expect(unverifiedItems.statusCode).toBe(200);
    expect(unverifiedItems.body.items).toEqual([]);
    expect(JSON.stringify(unverifiedItems.body)).not.toContain(VOICEOVER_ASSET_ID);

    const unverifiedAdd = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: added.body.membershipVersion,
      present: true,
      refs: [ref],
    }, unverifiedNewsReader);
    expect(unverifiedAdd.statusCode).toBe(404);
    expect(unverifiedAdd.body).toEqual({ error: "Media collection item is unavailable" });

    const imageAdd = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: added.body.membershipVersion,
      present: true,
      refs: [{ backend: "r2", id: "news-image" }],
    }, newsReader);
    expect(imageAdd.statusCode).toBe(404);
    expect(imageAdd.body).toEqual({ error: "Media collection item is unavailable" });

    const crossAreaList = await listItems({ collectionId: collection.id }, archiveReader);
    expect(crossAreaList.statusCode).toBe(200);
    expect(crossAreaList.body.items).toEqual([expect.objectContaining({ ref })]);
    expect(JSON.stringify(crossAreaList.body)).not.toMatch(/storageKey|contentHash|takes\/v1\//);
    const crossAreaAdd = await setItems({
      collectionId: collection.id, requestId: randomUUID(),
      baseMembershipVersion: added.body.membershipVersion, present: true, refs: [ref],
    }, archiveReader);
    expect(crossAreaAdd.statusCode).toBe(200);

  });

  it("removes one bounded group of refs and rejects a stale membership version", async () => {
    const collection = await create("private");
    const refs = ["asset-1", "asset-2"].map((id) => ({ backend: "r2", id }));
    const assets = refs.map(({ id }) => db.doc(`media_assets/${id}`));
    const originalAssets = (await db.getAll(...assets)).map(snapshot => snapshot.data());
    const added = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: 1,
      present: true,
      refs,
    });
    expect(added.statusCode, JSON.stringify(added.body)).toBe(200);
    const removed = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: added.body.membershipVersion,
      present: false,
      refs,
    });
    expect(removed.statusCode, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body).toMatchObject({ changed: true, membershipVersion: 3 });
    expect((await db.collection(`mediaCollections/${collection.id}/items`).get()).size).toBe(0);
    expect((await db.getAll(...assets)).map(snapshot => snapshot.data())).toEqual(originalAssets);
    const stale = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: 2,
      present: false,
      refs,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.code).toBe("media_collection_conflict");
  });

  it("authorizes one S3 source once for a batch and stores only opaque references", async () => {
    const collection = await create("all_staff");
    await Promise.all(["video-1", "video-2"].map((id) =>
      db.doc(`mediaSourceAssets/${id}`).set(storedSourceAsset(id))));
    const authorizeFn = vi.fn(async () => true);
    const registryFn = vi.fn(() => new Map([[
      "video-library",
      { id: "video-library", prefix: "" },
    ]]));
    const result = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: 1,
      present: true,
      refs: ["video-1", "video-2"].map((id) => ({
        backend: "s3",
        sourceId: "video-library",
        id,
      })),
    }, actor(), { authorizeFn, registryFn });
    expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
    expect(authorizeFn).toHaveBeenCalledOnce();
    const items = await db.collection(`mediaCollections/${collection.id}/items`).get();
    expect(items.size).toBe(2);
    for (const item of items.docs) {
      expect(item.data()).not.toHaveProperty("objectKey");
      expect(item.data()).not.toHaveProperty("objectVersionId");
      expect(item.data()).not.toHaveProperty("name");
    }
  });

  it("shares a saved range independently of its source and rechecks collection and video access", async () => {
    const assetId = "interview-video";
    const assetRef = db.doc(`mediaSourceAssets/${assetId}`);
    const asset = storedSourceAsset(assetId, { objectVersionId: "source-v1" });
    const prefix = rendition.sourceMediaRenditionOutputPrefix({ ...asset, id: assetId }, "viewing-attempt");
    const web = { objectKey: `${prefix}preview.mp4`, objectVersionId: "web-v1", sizeBytes: 500, mimeType: "video/mp4", durationSeconds: 4.0019 };
    asset.rendition = {
      schemaVersion: 1, state: "ready", sourceObjectKey: asset.objectKey, sourceObjectVersionId: asset.objectVersionId,
      sourceSizeBytes: asset.sizeBytes, attemptId: "viewing-attempt", updatedAt: asset.updatedAt,
      web, poster: { objectKey: `${prefix}preview-poster.0000000.jpg`, objectVersionId: "poster-v1", sizeBytes: 100, mimeType: "image/jpeg" },
    };
    await assetRef.set(asset);
    const source = { id: "video-library", access: "active_staff", prefix: "" };
    const deps = { registryFn: () => new Map([[source.id, source]]) };
    const fileVersion = sourceMedia.sourceMediaFileVersion(asset.objectVersionId);
    const range = { name: "Interview opening", fileVersion, inMs: 3751, outMs: 4001 };
    const save = subclips.createVideoSubclipsHandler({
      firestore: db, requirePrincipal: async () => actor(), verifyAppCheck: async () => {}, registry: deps.registryFn,
    });
    const saved = response();
    await save(request({ action: "save", sourceId: source.id, assetId, ...range }, true), saved);
    expect(saved.statusCode, JSON.stringify(saved.body)).toBe(200);
    const ref = { backend: "subclip", id: saved.body.subclips[0].id };
    const shared = await create("all_staff");
    const personal = await create();
    const other = actor("staff-2");
    const noVideo = { registryFn: () => new Map() };
    const sourceRef = { backend: "s3", sourceId: source.id, id: assetId };
    const rootsBefore = (await db.listCollections()).map(collection => collection.id).sort();
    const change = (collection, version, fields) => ({
      collectionId: collection.id, requestId: randomUUID(), baseMembershipVersion: version, present: true, ...fields,
    });
    const share = (collection, version) => change(collection, version, { refs: [ref], subclipAssetId: assetId });
    expect((await setItems(share(personal, 1), other, deps)).statusCode).toBe(404);
    expect((await setItems(share(shared, 1), other, deps)).statusCode).toBe(404);
    expect((await setItems(share(personal, 1), actor(), deps)).statusCode).toBe(200);
    expect((await setItems(change(shared, 1, { refs: [sourceRef] }), actor(), deps)).statusCode).toBe(200);
    const add = share(shared, 2);
    expect((await setItems(add, actor(), deps)).body).toMatchObject({ changedRefs: [ref], membershipVersion: 3 });
    expect((await setItems(add, actor(), deps)).body).toMatchObject({ replayed: true, membershipVersion: 3 });

    const query = { collectionId: shared.id };
    const open = { ...query, subclipId: ref.id };
    const page = await listItems({ ...query, limit: 1 }, other, deps);
    expect(page.body.items.length + (page.body.subclips?.length ?? 0)).toBe(1);
    const next = await listItems({ ...query, cursor: page.body.nextCursor, limit: 1 }, other, deps);
    expect([...(page.body.subclips ?? []), ...(next.body.subclips ?? [])]).toEqual([
      expect.objectContaining({ ref, subclip: { ...range, state: "current" } }),
    ]);
    expect([...page.body.items, ...next.body.items]).toEqual([
      expect.objectContaining({ ref: sourceRef, asset: expect.objectContaining({ id: assetId }) }),
    ]);
    expect((await listItems({ ...open, collectionId: personal.id }, other, deps)).statusCode).toBe(404);
    const hidden = await listItems(query, other, noVideo);
    expect(hidden.statusCode).toBe(200);
    expect(hidden.body.items).toEqual([]);
    expect(hidden.body.subclips).toBeUndefined();
    expect(hidden.body.withheld).toBe(true);
    expect((await listItems(query, other, deps)).body.withheld).toBe(false);
    expect((await listItems(open, other, noVideo)).statusCode).toBe(404);
    expect((await listItems(open, other, deps)).body).toMatchObject({ subclip: { ...range, state: "current" } });
    expect((await assetRef.get()).data()).toEqual(asset);
    expect((await db.listCollections()).map(collection => collection.id).sort()).toEqual(rootsBefore);

    await assetRef.update({ "rendition.web.durationSeconds": 4 });
    expect((await listItems(open, other, deps)).body).toMatchObject({ code: "subclip_unavailable" });
    await assetRef.update({ objectVersionId: "source-v2" });
    expect((await listItems(open, other, deps)).body).toMatchObject({ code: "subclip_replaced" });
    expect((await setItems(share(shared, 3), actor(), deps)).body).toMatchObject({ code: "subclip_replaced" });
    await assetRef.update({ lifecycle: "deleted" });
    expect((await listItems(query, other, deps)).body.subclips).toEqual([
      expect.objectContaining({ ref, available: false }),
    ]);
    expect((await listItems(open, other, deps)).statusCode).toBe(404);
    expect((await setItems(change(shared, 3, { refs: [ref], present: false }), other, deps)).statusCode).toBe(200);
    expect((await collectionState(shared.id)).items.map(item => item.data.ref)).toEqual([sourceRef]);
  });

  it("lets a rename and membership change commit on independent revisions", async () => {
    const collection = await create("all_staff");
    const [rename, add] = await Promise.all([
      mutate({
        action: "update",
        requestId: randomUUID(),
        collectionId: collection.id,
        baseVersion: 1,
        name: "Renamed while adding",
      }),
      setItems({
        collectionId: collection.id,
        requestId: randomUUID(),
        baseMembershipVersion: 1,
        present: true,
        refs: [{ backend: "r2", id: "asset-1" }],
      }),
    ]);
    expect([rename.statusCode, add.statusCode]).toEqual([200, 200]);
    expect((await db.doc(`mediaCollections/${collection.id}`).get()).data())
      .toMatchObject({ name: "Renamed while adding", version: 2, membershipVersion: 2 });
  });

  it("gives one of two renames a conflict and returns the current authorized summary", async () => {
    const collection = await create("private");
    const results = await Promise.all(["First", "Second"].map((name) => mutate({
      action: "update",
      requestId: randomUUID(),
      collectionId: collection.id,
      baseVersion: 1,
      name,
    })));
    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409]);
    const rejected = results.find((result) => result.statusCode === 409);
    expect(rejected.body).toMatchObject({
      code: "media_collection_conflict",
      revision: "metadata",
      collection: { id: collection.id, version: 2 },
    });
  });

  it("preserves an added item when archived and refuses later membership changes", async () => {
    const collection = await create("all_staff");
    const added = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: 1,
      present: true,
      refs: [{ backend: "r2", id: "asset-1" }],
    });
    expect(added.statusCode).toBe(200);
    const archived = await mutate({
      action: "archive",
      requestId: randomUUID(),
      collectionId: collection.id,
      baseVersion: 1,
    });
    expect(archived.statusCode).toBe(200);
    const refused = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: 2,
      present: true,
      refs: [{ backend: "r2", id: "asset-2" }],
    });
    expect(refused.statusCode).toBe(409);
    expect((await db.collection(`mediaCollections/${collection.id}/items`).get()).size)
      .toBe(1);
  });

  it("returns a cover only while the member and current asset access remain valid", async () => {
    const collection = await create("private");
    const ref = { backend: "r2", id: "asset-1" };
    expect((await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: 1,
      present: true,
      refs: [ref],
    })).statusCode).toBe(200);
    const covered = await mutate({
      action: "update",
      requestId: randomUUID(),
      collectionId: collection.id,
      baseVersion: 1,
      coverRef: ref,
    });
    expect(covered.statusCode, JSON.stringify(covered.body)).toBe(200);
    expect(covered.body.collection.cover).toMatchObject({ id: "asset-1" });
    expect((await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: 2,
      present: false,
      refs: [ref],
    })).statusCode).toBe(200);
    const reopened = await listItems({ collectionId: collection.id });
    expect(reopened.body.collection.cover).toBeNull();
  });

  it("allows stale removal without resolving the asset and fences late retries", async () => {
    const collection = await create("private");
    await db.doc(`mediaCollections/${collection.id}`).update({
      itemCount: 1,
      membershipVersion: 2,
    });
    const staleRef = {
      backend: "s3",
      sourceId: "disabled-source",
      id: "stale-asset",
    };
    await db.doc(
      `mediaCollections/${collection.id}/items/${contract.mediaAssetRefDocumentId(staleRef)}`,
    ).set({
      schemaVersion: 1,
      ref: staleRef,
      canonicalRef: "s3:disabled-source:stale-asset",
      addedBy: "staff-1",
      addedAt: admin.firestore.Timestamp.now(),
    });
    const registryFn = vi.fn(() => new Map());
    const removeRequest = {
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: 2,
      present: false,
      refs: [staleRef],
    };
    const removed = await setItems(removeRequest, actor(), { registryFn });
    expect(removed.statusCode, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body).toMatchObject({ changedRefs: [], hiddenChangedCount: 1 });
    expect(JSON.stringify(removed.body)).not.toContain("stale-asset");
    expect(registryFn).toHaveBeenCalledOnce();

    const readd = await setItems({
      collectionId: collection.id,
      requestId: randomUUID(),
      baseMembershipVersion: 3,
      present: true,
      refs: [{ backend: "r2", id: "asset-1" }],
    });
    expect(readd.statusCode).toBe(200);
    const lateRetry = await setItems(removeRequest, actor(), { registryFn });
    expect(lateRetry.statusCode).toBe(409);
    expect(lateRetry.body.code).toBe("media_collection_conflict");
  });

  it("projects changed refs through current access and keeps the canonical receipt", async () => {
    const collection = await create("all_staff");
    const refs = [
      { backend: "r2", id: "missing-asset" },
      { backend: "r2", id: "asset-1" },
    ];
    const batch = db.batch();
    for (const ref of refs) {
      batch.set(db.doc(
        `mediaCollections/${collection.id}/items/${contract.mediaAssetRefDocumentId(ref)}`,
      ), {
        schemaVersion: 1,
        ref,
        canonicalRef: `r2:${ref.id}`,
        addedBy: "staff-1",
        addedAt: admin.firestore.Timestamp.now(),
      });
    }
    batch.update(db.doc(`mediaCollections/${collection.id}`), {
      itemCount: 2,
      membershipVersion: 2,
    });
    await batch.commit();

    const requestId = randomUUID();
    const body = {
      collectionId: collection.id,
      requestId,
      baseMembershipVersion: 2,
      present: false,
      refs,
    };
    const first = await setItems(body);
    const replay = await setItems(body);
    for (const result of [first, replay]) {
      expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
      expect(result.body).toMatchObject({
        changed: true,
        changedRefs: [{ backend: "r2", id: "asset-1" }],
        hiddenChangedCount: 1,
        membershipVersion: 3,
      });
      expect(JSON.stringify(result.body)).not.toContain("missing-asset");
    }
    expect(first.body.replayed).toBe(false);
    expect(replay.body.replayed).toBe(true);
    const receipt = (await db.doc(
      `mediaCollections/${collection.id}/requests/${collectionRequestDocumentId("staff-1", requestId)}`,
    ).get()).data();
    expect(receipt.changedRefs).toEqual([
      { backend: "r2", id: "asset-1" },
      { backend: "r2", id: "missing-asset" },
    ]);
  });

  it("acknowledges a committed removal if optional changed-ref projection fails", async () => {
    const collection = await create("private");
    const ref = { backend: "r2", id: "asset-1" };
    const added = await setItems({ collectionId: collection.id, requestId: randomUUID(),
      baseMembershipVersion: 1, present: true, refs: [ref] });
    expect(added.statusCode).toBe(200);
    const requestId = randomUUID();
    const body = { collectionId: collection.id, requestId,
      baseMembershipVersion: added.body.membershipVersion, present: false, refs: [ref] };
    const read = vi.spyOn(db, "getAll").mockRejectedValueOnce(new Error("Resolver unavailable"));
    let removed;
    try {
      removed = await setItems(body);
    } finally {
      read.mockRestore();
    }
    expect(removed.statusCode, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body).toMatchObject({ changed: true, replayed: false,
      membershipVersion: added.body.membershipVersion + 1 });
    expect(removed.body).not.toHaveProperty("changedRefs");
    expect(removed.body).not.toHaveProperty("hiddenChangedCount");
    expect(log.error).toHaveBeenCalledOnce();
    expect((await db.collection(`mediaCollections/${collection.id}/items`).get()).empty).toBe(true);
    const receipt = (await db.doc(
      `mediaCollections/${collection.id}/requests/${collectionRequestDocumentId("staff-1", requestId)}`,
    ).get()).data();
    expect(receipt.changedRefs).toEqual([ref]);
  });

  it("replays a legacy membership receipt without claiming an undo contract", async () => {
    const collection = await create("private");
    const requestId = randomUUID();
    const body = {
      collectionId: collection.id,
      requestId,
      baseMembershipVersion: 1,
      present: true,
      refs: [{ backend: "r2", id: "asset-1" }],
    };
    const first = await setItems(body);
    expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
    const receiptRef = db.doc(
      `mediaCollections/${collection.id}/requests/${collectionRequestDocumentId("staff-1", requestId)}`,
    );
    await receiptRef.update({ changedRefs: admin.firestore.FieldValue.delete() });

    const replay = await setItems(body);
    expect(replay.statusCode, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body).toMatchObject({ changed: true, replayed: true });
    expect(replay.body).not.toHaveProperty("changedRefs");
    expect(replay.body).not.toHaveProperty("hiddenChangedCount");
  });

  it("rejects a changed create replay and recovers an exact lost response", async () => {
    const requestId = randomUUID();
    const original = {
      action: "create",
      requestId,
      scope: "private",
      name: "Recovered create",
    };
    const first = await mutate(original);
    const replay = await mutate(original);
    const changed = await mutate({ ...original, name: "Changed retry" });
    expect(first.statusCode).toBe(200);
    expect(replay.statusCode).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.collection.id).toBe(first.body.collection.id);
    expect(changed.statusCode).toBe(409);
    expect((await db.collection("mediaCollections").get()).size).toBe(1);
  });

  it("omits restricted shared items while private owners can remove neutral unavailable rows", async () => {
    const shared = await create("all_staff");
    const personal = await create("private");
    for (const collection of [shared, personal]) {
      await db.doc(`mediaCollections/${collection.id}`).update({
        itemCount: 1,
        membershipVersion: 2,
      });
      const ref = { backend: "r2", id: "missing-asset" };
      await db.doc(
        `mediaCollections/${collection.id}/items/${contract.mediaAssetRefDocumentId(ref)}`,
      ).set({
        schemaVersion: 1,
        ref,
        canonicalRef: "r2:missing-asset",
        addedBy: "staff-1",
        addedAt: admin.firestore.Timestamp.now(),
      });
    }
    const sharedPage = await listItems({ collectionId: shared.id });
    const privatePage = await listItems({ collectionId: personal.id });
    expect(sharedPage.body.items).toEqual([]);
    expect(JSON.stringify(sharedPage.body)).not.toContain("missing-asset");
    expect(privatePage.body.items).toEqual([expect.objectContaining({
      ref: { backend: "r2", id: "missing-asset" },
      available: false,
    })]);
  });

  it("returns a continuation after a full hidden candidate scan without exposing counts", async () => {
    const collection = await create("all_staff");
    const batch = db.batch();
    const addedAt = admin.firestore.Timestamp.fromDate(new Date("2026-09-22T12:00:00Z"));
    for (let index = 0; index <= 100; index += 1) {
      const ref = { backend: "r2", id: `missing-${String(index).padStart(3, "0")}` };
      batch.set(db.doc(
        `mediaCollections/${collection.id}/items/${contract.mediaAssetRefDocumentId(ref)}`,
      ), {
        schemaVersion: 1,
        ref,
        canonicalRef: `r2:${ref.id}`,
        addedBy: "staff-1",
        addedAt,
      });
    }
    batch.update(db.doc(`mediaCollections/${collection.id}`), {
      itemCount: 101,
      membershipVersion: 2,
    });
    await batch.commit();

    const first = await listItems({ collectionId: collection.id, limit: 30 });
    expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
    expect(first.body.items).toEqual([]);
    expect(first.body.hasMore).toBe(true);
    expect(first.body.nextCursor).toBeTypeOf("string");
    expect(first.body.collection).not.toHaveProperty("itemCount");
    const second = await listItems({
      collectionId: collection.id,
      limit: 30,
      cursor: first.body.nextCursor,
    });
    expect(second.statusCode).toBe(200);
    expect(second.body.items).toEqual([]);
    expect(second.body.hasMore).toBe(false);
  });

  describe("item sort", () => {
    const ids = (page) => page.body.items.map((item) => item.ref.id);
    async function filled(scope = "all_staff") {
      const collection = await create(scope);
      const files = [
        ["clip-10", { name: "Clip 10", updatedAt: "2026-09-23T12:00:00.000Z" }],
        ["clip-2", { name: "clip 2", updatedAt: "2026-09-25T12:00:00.000Z" }],
        ["guide", { name: "A guide", updatedAt: "2026-09-24T12:00:00.000Z", kind: "document",
          mimeType: "application/pdf", originalName: "guide.pdf", width: null, height: null }],
        ["gone", null],
      ];
      const batch = db.batch();
      files.forEach(([id, asset], index) => {
        if (asset) batch.set(db.doc(`media_assets/${id}`), storedAsset(asset));
        const ref = { backend: "r2", id };
        batch.set(db.doc(`mediaCollections/${collection.id}/items/${contract.mediaAssetRefDocumentId(ref)}`), {
          schemaVersion: 1, ref, canonicalRef: `r2:${id}`, addedBy: "staff-1",
          addedAt: admin.firestore.Timestamp.fromDate(new Date(Date.UTC(2026, 9, index + 1))),
        });
      });
      batch.update(db.doc(`mediaCollections/${collection.id}`), { itemCount: files.length, membershipVersion: 2 });
      await batch.commit();
      return collection;
    }
    async function readAll(collectionId, order, limit = 2) {
      const found = [];
      let page = await listItems({ collectionId, limit, ...order });
      let { remainingIds } = page.body;
      for (;;) {
        expect(page.statusCode, JSON.stringify(page.body)).toBe(200);
        found.push(...ids(page));
        if (page.body.nextCursor) {
          page = await listItems({ collectionId, limit, ...order, cursor: page.body.nextCursor });
        } else if (remainingIds?.length) {
          page = await listItems({ collectionId, itemIds: remainingIds.slice(0, limit) });
          remainingIds = remainingIds.slice(limit);
        } else return found;
      }
    }

    /** Counts the item and file records that one request reads. */
    async function countedReads(run) {
      const reads = {};
      const queries = Object.getPrototypeOf(db.collection("media_assets").limit(1));
      const { get: getOriginal } = queries;
      const getAllOriginal = db.getAll;
      const count = (reference, amount) => {
        const name = reference.parent?.id ?? reference.id;
        if (name === "items" || name === "media_assets") reads[name] = (reads[name] ?? 0) + amount;
      };
      const getAll = vi.spyOn(db, "getAll").mockImplementation(function (...references) {
        for (const reference of references) if (reference.path) count(reference, 1);
        return getAllOriginal.apply(this, references);
      });
      const get = vi.spyOn(queries, "get").mockImplementation(async function (...args) {
        const snapshot = await getOriginal.apply(this, args);
        if (snapshot.docs?.length) count(snapshot.docs[0].ref, snapshot.docs.length);
        return snapshot;
      });
      try {
        return { result: await run(), reads };
      } finally {
        getAll.mockRestore();
        get.mockRestore();
      }
    }

    it.each([
      [{}, ["gone", "guide", "clip-2", "clip-10"]],
      [{ sort: "added", direction: "asc" }, ["clip-10", "clip-2", "guide", "gone"]],
      [{ sort: "name", direction: "asc" }, ["guide", "clip-2", "clip-10", "gone"]],
      [{ sort: "name", direction: "desc" }, ["clip-10", "clip-2", "guide", "gone"]],
      [{ sort: "modified", direction: "desc" }, ["clip-2", "guide", "clip-10", "gone"]],
      [{ sort: "type", direction: "asc" }, ["clip-2", "clip-10", "guide", "gone"]],
      [{ sort: "type", direction: "desc" }, ["guide", "clip-2", "clip-10", "gone"]],
    ])("pages every item once in the order %j, with unavailable items last when sorted by file", async (order, expected) => {
      const collection = await filled("private");
      expect(await readAll(collection.id, order)).toEqual(expected);
    });

    it("sorts by the current name and hides unavailable items from colleagues", async () => {
      const collection = await filled();
      await db.doc("media_assets/clip-10").update({ name: "Aardvark" });
      const page = await listItems({ collectionId: collection.id, sort: "name", direction: "asc" }, actor("staff-2"));
      expect(ids(page)).toEqual(["guide", "clip-10", "clip-2"]);
      expect(JSON.stringify(page.body)).not.toContain("gone");
      const gone = contract.mediaAssetRefDocumentId({ backend: "r2", id: "gone" });
      const first = await listItems({ collectionId: collection.id, sort: "name", limit: 1 }, actor("staff-2"));
      expect(first.body).toMatchObject({ hasMore: true, nextCursor: null, withheld: true });
      expect(first.body.remainingIds).toHaveLength(2);
      expect(first.body.remainingIds).not.toContain(gone);
      const byId = await listItems({ collectionId: collection.id, itemIds: [gone] }, actor("staff-2"));
      expect(byId.body).toMatchObject({ items: [], hasMore: false, withheld: true });
    });

    it("leaves out a later item that left the collection, and refuses ids to a person without access", async () => {
      const collection = await filled();
      const order = { collectionId: collection.id, sort: "name", direction: "asc", limit: 1 };
      const first = await listItems(order, actor("staff-2"));
      expect(ids(first)).toEqual(["guide"]);
      const { remainingIds: itemIds } = first.body;
      const clip = contract.mediaAssetRefDocumentId({ backend: "r2", id: "clip-2" });
      expect(itemIds[0]).toBe(clip);
      await db.doc(`mediaCollections/${collection.id}/items/${clip}`).delete();
      expect(ids(await listItems({ collectionId: collection.id, itemIds }, actor("staff-2")))).toEqual(["clip-10"]);
      const own = await filled("private");
      expect((await listItems({ collectionId: own.id, itemIds }, actor("staff-2"))).statusCode).toBe(404);
    });

    it("reads every item once for the first page and only its own items for a later page", async () => {
      const collection = await filled("private");
      const batch = db.batch();
      for (let index = 0; index < 96; index += 1) {
        const ref = { backend: "r2", id: `file-${index}` };
        batch.set(db.doc(`media_assets/${ref.id}`), storedAsset({ name: `File ${index}` }));
        batch.set(db.doc(`mediaCollections/${collection.id}/items/${contract.mediaAssetRefDocumentId(ref)}`), {
          schemaVersion: 1, ref, canonicalRef: `r2:${ref.id}`, addedBy: "staff-1",
          addedAt: admin.firestore.Timestamp.now(),
        });
      }
      await batch.commit();
      const first = await countedReads(() => listItems({ collectionId: collection.id, sort: "name", limit: 30 }));
      expect(first.reads).toEqual({ items: 100, media_assets: 100 });
      expect(first.result.body.remainingIds).toHaveLength(70);
      const itemIds = first.result.body.remainingIds.slice(0, 30);
      const second = await countedReads(() => listItems({ collectionId: collection.id, itemIds }));
      expect(second.reads).toEqual({ items: 30, media_assets: 30 });
      expect(second.result.body.items).toHaveLength(30);
    });

    it("refuses an unknown order, a cursor from another order and a collection over the limit", async () => {
      const collection = await filled();
      const collectionId = collection.id;
      expect((await listItems({ collectionId, sort: "size" })).statusCode).toBe(400);
      expect((await listItems({ collectionId, sort: "name", direction: "up" })).statusCode).toBe(400);
      const first = await listItems({ collectionId, sort: "added", direction: "asc", limit: 1 });
      const { nextCursor: cursor } = first.body;
      expect((await listItems({ collectionId, cursor })).statusCode).toBe(400);
      expect((await listItems({ collectionId, sort: "name", cursor })).statusCode).toBe(400);
      expect((await listItems({ collectionId, itemIds: ["clip-2"] })).statusCode).toBe(400);
      expect((await listItems({ collectionId, itemIds: Array(31).fill("a".repeat(64)) })).statusCode).toBe(400);

      for (let start = 0; start < 1000; start += 400) {
        const batch = db.batch();
        for (let index = start; index < Math.min(start + 400, 1000); index += 1) {
          const ref = { backend: "r2", id: `many-${index}` };
          batch.set(db.doc(`mediaCollections/${collectionId}/items/${contract.mediaAssetRefDocumentId(ref)}`), {
            schemaVersion: 1, ref, canonicalRef: `r2:${ref.id}`, addedBy: "staff-1",
            addedAt: admin.firestore.Timestamp.now(),
          });
        }
        await batch.commit();
      }
      const refused = await listItems({ collectionId, sort: "name", direction: "asc" });
      expect(refused.statusCode).toBe(409);
      expect(refused.body.code).toBe("media_collection_sort_too_large");
      expect((await listItems({ collectionId, sort: "added", direction: "asc" })).statusCode).toBe(200);
    });
  });

  it("lists private collections by owner and binds page order with a stable cursor", async () => {
    await create("private");
    await create("private", actor("staff-2"));
    const own = await list({ scope: "private", lifecycle: "active", limit: 1 });
    expect(own.statusCode, JSON.stringify(own.body)).toBe(200);
    expect(own.body.collections).toHaveLength(1);
    expect(own.body.collections[0]).toMatchObject({ scope: "private", itemCount: 0 });
    expect(own.body.collections[0]).not.toHaveProperty("ownerUid");
  });

  it("resolves accessible pins outside the page without exposing another account's private collection", async () => {
    const pinned = await create("private");
    const first = await create("private", actor(), "Second selects");
    const other = await create("private", actor("staff-2"));
    const shared = await create("all_staff");
    await db.doc(`mediaCollections/${pinned.id}`).update({ updatedAt: admin.firestore.Timestamp.fromMillis(1) });
    const request = { scope: "private", lifecycle: "active", limit: 1,
      pinnedIds: [pinned.id, other.id, shared.id, pinned.id, "b".repeat(64)] };
    const page = await list(request);
    expect(page.statusCode, JSON.stringify(page.body)).toBe(200);
    expect(page.body.collections.map(({ id }) => id)).toEqual([first.id]);
    expect(page.body.pinnedCollections.map(({ id }) => id).sort()).toEqual([pinned.id, shared.id].sort());
    expect(JSON.stringify(page.body)).not.toContain(other.id);
    const next = await list({ scope: "private", lifecycle: "active", limit: 1, cursor: page.body.nextCursor });
    expect(next.body.collections.map(({ id }) => id)).toEqual([pinned.id]);
    expect((await list({ ...request, pinnedIds: Array(21).fill(pinned.id) })).statusCode).toBe(400);
  });

  it("resolves a direct view pin until its grant is revoked and rechecks asset access", async () => {
    const collection = await create("private");
    const reader = actor("staff-2");
    const ref = { backend: "r2", id: "asset-1" };
    expect((await setItems({ collectionId: collection.id, requestId: randomUUID(),
      baseMembershipVersion: 1, present: true, refs: [ref] })).statusCode).toBe(200);
    const covered = await mutate({ action: "update", requestId: randomUUID(), collectionId: collection.id,
      baseVersion: 1, coverRef: ref });
    expect(covered.statusCode).toBe(200);
    const shared = await setSharing(covered.body.collection, reader.uid, "view");
    expect(shared.statusCode).toBe(200);

    const query = { scope: "private", lifecycle: "active", pinnedIds: [collection.id] };
    const before = await list(query, reader);
    expect(before.body.pinnedCollections).toEqual([
      expect.objectContaining({
        id: collection.id, access: "view", canEdit: false, shared: true,
        cover: expect.objectContaining({ id: ref.id }),
      }),
    ]);
    expect(before.body.collections).toEqual([]);

    const restricted = actor(reader.uid, true, [{ role: "staff" }]);
    const after = await list(query, restricted);
    expect(after.statusCode).toBe(200);
    expect(after.body.pinnedCollections).toEqual([expect.objectContaining({ id: collection.id, cover: null })]);
    const items = await listItems({ collectionId: collection.id }, restricted);
    expect(items.statusCode).toBe(200);
    expect(items.body.items).toEqual([]);
    expect(JSON.stringify([after.body, items.body])).not.toContain(ref.id);

    expect((await setSharing(shared.body.collection, reader.uid, null)).statusCode).toBe(200);
    const revoked = await list(query, reader);
    expect(revoked.statusCode).toBe(200);
    expect(revoked.body.pinnedCollections).toEqual([]);
    expect((await listItems({ collectionId: collection.id }, reader)).statusCode).toBe(404);
  });

  describe("collections shared with an account", () => {
    const reader = actor("staff-2");
    const shared = { scope: "shared", lifecycle: "active", parentId: null };
    const ids = (result) => {
      expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
      return result.body.collections.map(({ id }) => id);
    };

    it("lists every direct grant at any level with the owner's name, and stops when it is removed", async () => {
      await db.doc("users/staff-1").update({ displayName: "Sam Ortiz" });
      const parent = await create();
      const insideRequest = await mutate({ action: "create", requestId: randomUUID(), scope: "private",
        name: "Inside", parentId: parent.id });
      const inside = insideRequest.body.collection;
      const grants = {};
      for (const [name, permission] of [["view", "view"], ["organize", "organize"], ["manage", "manage_sharing"]]) {
        const collection = await create("private", actor(), `Grant ${name}`);
        grants[name] = (await setSharing(collection, reader.uid, permission)).body.collection;
      }
      const nested = (await setSharing(inside, reader.uid, "view")).body.collection;
      const elsewhere = await create("private", actor(), "Elsewhere");
      await setSharing(elsewhere, "voiceover-collector", "view");
      await create("all_staff");
      await create("private", reader);

      const page = await list(shared, reader);
      expect(ids(page)).toEqual([nested.id, grants.manage.id, grants.organize.id, grants.view.id]);
      expect(page.body.collections.map(({ access }) => access)).toEqual(["view", "manage_sharing", "organize", "view"]);
      for (const collection of page.body.collections) {
        expect(collection).toMatchObject({ scope: "private", shared: true, ownerName: "Sam Ortiz" });
        expect(collection).not.toHaveProperty("itemCount");
      }
      expect(page.body.collections[0]).not.toHaveProperty("parentId");
      expect(JSON.stringify(page.body)).not.toContain(parent.id);
      expect(ids(await list(shared))).toEqual([]);

      await setSharing(grants.organize, reader.uid, null);
      await mutate({ action: "archive", requestId: randomUUID(), collectionId: grants.view.id,
        baseVersion: grants.view.version });
      expect(ids(await list(shared, reader))).toEqual([nested.id, grants.manage.id]);
      expect(ids(await list({ ...shared, lifecycle: "archived" }, reader))).toEqual([grants.view.id]);
    });

    it("pages without repeats and binds the cursor to the account and the shared list", async () => {
      const granted = [];
      for (let index = 0; index < 3; index += 1) {
        const collection = await create("private", actor(), `Selects ${index}`);
        await setSharing(collection, reader.uid, "view");
        granted.unshift(collection.id);
      }
      const first = await list({ ...shared, limit: 2 }, reader);
      expect(ids(first)).toEqual(granted.slice(0, 2));
      const { nextCursor: cursor } = first.body;
      expect(ids(await list({ ...shared, limit: 2, cursor }, reader))).toEqual(granted.slice(2));
      expect((await list({ ...shared, cursor })).statusCode).toBe(400);
      expect((await list({ ...shared, scope: "private", cursor }, reader)).statusCode).toBe(400);
      expect((await list({ ...shared, parentId: undefined, cursor }, reader)).statusCode).toBe(400);
      expect((await list({ ...shared, parentId: granted[0] }, reader)).statusCode).toBe(400);
    });

    it("adds an email address only for people with one name and one access level, and only for a reader of accounts", async () => {
      const people = [["staff-1", "Sam Ortiz", "editor"], ["staff-2", "Jordan Avery", "editor"],
        ["voiceover-collector", "Jordan Avery", "publisher"], ["voiceover-collector-2", "Riley Chen", "viewer"],
        ["voiceover-collector-3", "Riley Chen", "viewer"]];
      for (const [uid, displayName, accessTier] of people) {
        await db.doc(`users/${uid}`).set({ displayName, accessTier, active: true, email: `${uid}@example.org` }, { merge: true });
      }
      const { id } = await create();
      const { body } = await listItems({ collectionId: id, staff: true });
      expect(body.staff).toEqual([
        { uid: "staff-2", name: "Jordan Avery", accessTier: "editor" },
        { uid: "voiceover-collector", name: "Jordan Avery", accessTier: "publisher" },
        { uid: "voiceover-collector-2", name: "Riley Chen", accessTier: "viewer", email: "voiceover-collector-2@example.org" },
        { uid: "voiceover-collector-3", name: "Riley Chen", accessTier: "viewer", email: "voiceover-collector-3@example.org" },
      ]);
      const editor = actor("staff-1", true, [{ role: "editor" }]);
      const withoutAccounts = await listItems({ collectionId: id, staff: true }, editor);
      expect(withoutAccounts.body.staff).toEqual(body.staff.map(({ uid, name, accessTier }) => ({ uid, name, accessTier })));
    });

    it("gives the staff list and the named grants only to an account that can share", async () => {
      await db.doc("users/staff-1").update({ displayName: "Sam Ortiz" });
      await db.doc("users/staff-2").update({ displayName: "Jordan Avery" });
      await db.doc("users/voiceover-collector").update({ displayName: "Riley Chen" });
      await db.doc("users/voiceover-collector-2").update({ displayName: "riley@example.org" });
      const collection = await create();
      const managed = (await setSharing(collection, reader.uid, "manage_sharing")).body.collection;
      const viewed = await setSharing(managed, "voiceover-collector", "view");
      await db.doc("users/voiceover-collector").update({ active: false });
      const request = { collectionId: collection.id, staff: true };

      for (const account of [actor(), reader]) {
        const result = await listItems(request, account);
        expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
        expect(result.body).toEqual({
          success: true,
          version: viewed.body.collection.version,
          ownerName: "Sam Ortiz",
          sharing: [
            { uid: "staff-2", permission: "manage_sharing", name: "Jordan Avery", active: true },
            { uid: "voiceover-collector", permission: "view", name: "Riley Chen", active: false },
          ],
          inherited: [],
          staff: [{ uid: "staff-2", name: "Jordan Avery", accessTier: "owner" }],
        });
      }
      expect((await listItems(request, actor("voiceover-collector"))).statusCode).toBe(403);
      expect((await listItems(request, actor("voiceover-collector-3"))).statusCode).toBe(404);
      expect((await listItems({ collectionId: (await create("all_staff")).id, staff: true })).statusCode).toBe(403);
      expect((await listItems({ ...request, limit: 5 })).statusCode).toBe(400);

      // An account that is no longer active can still be taken off the list.
      const removed = await setSharing(viewed.body.collection, "voiceover-collector", null);
      expect(removed.body.sharing).toEqual([expect.objectContaining({ uid: "staff-2", name: "Jordan Avery" })]);
    });
  });

  describe("nested collections", () => {
    const make = (name, parentId, { scope = "all_staff", by = actor(), requestId = randomUUID() } = {}) =>
      mutate({ action: "create", requestId, scope, name, ...(parentId ? { parentId } : {}) }, by);
    async function made(...args) {
      const result = await make(...args);
      expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
      return result.body.collection;
    }
    const change = async (action, id, fields = {}, by = actor()) => {
      const { version } = (await db.doc(`mediaCollections/${id}`).get()).data();
      return mutate({ action, requestId: randomUUID(), collectionId: id, baseVersion: version, ...fields }, by);
    };
    const move = (id, parentId, by) => change("move", id, { parentId }, by);
    const stored = async (id) => (await db.doc(`mediaCollections/${id}`).get()).data();
    const page = async (parentId, extra = {}, by = actor()) => {
      const result = await list({ scope: "all_staff", lifecycle: "active", parentId, ...extra }, by);
      expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
      return result.body;
    };
    async function chain(length, prefix = "Level") {
      const levels = [];
      for (let index = 0; index < length; index += 1) {
        levels.push(await made(`${prefix} ${index + 1}`, levels.at(-1)?.id));
      }
      return levels;
    }

    it("creates inside a parent, moves, and keeps the id, items, and parent record", async () => {
      const [first, second] = [await made("First"), await made("Second")];
      const parentBefore = await stored(first.id);
      const requestId = randomUUID();
      const child = await made("Child", first.id, { requestId });
      expect(child.parentId).toBe(first.id);
      const replay = await make("Child", first.id, { requestId });
      expect(replay.body).toMatchObject({ replayed: true, collection: { id: child.id } });
      expect((await setItems({ collectionId: child.id, requestId: randomUUID(), baseMembershipVersion: 1,
        present: true, refs: [{ backend: "r2", id: "asset-1" }] })).statusCode).toBe(200);

      const moved = await move(child.id, second.id);
      expect(moved.body).toMatchObject({ changed: true, collection: { id: child.id, parentId: second.id } });
      const opened = await listItems({ collectionId: child.id });
      expect(opened.body.path).toEqual([{ id: second.id, name: "Second" }]);
      expect(opened.body.items.map(({ ref }) => ref.id)).toEqual(["asset-1"]);
      expect((await move(child.id, second.id)).body.changed).toBe(false);

      expect((await move(child.id, null)).body.collection.parentId).toBeNull();
      expect((await listItems({ collectionId: child.id })).body.path).toEqual([]);
      expect(await stored(first.id)).toEqual(parentBefore);
      expect(parentBefore).not.toHaveProperty("parentId");
      const audits = (await db.collection("admin_logs").where("action", "==", "media_collection_move").get()).docs;
      expect(audits.map((doc) => [doc.data().before.parentId, doc.data().after.parentId]))
        .toEqual(expect.arrayContaining([[first.id, second.id], [second.id, null]]));
    });

    it("refuses a cycle, including one made by two concurrent moves", async () => {
      const [top, middle, bottom] = await chain(3);
      for (const target of [top, middle, bottom]) {
        const refused = await move(top.id, target.id);
        expect([refused.statusCode, refused.body.code]).toEqual([409, "media_collection_cycle"]);
      }
      const [left, right] = [await made("Left"), await made("Right")];
      const results = await Promise.all([move(left.id, right.id), move(right.id, left.id)]);
      expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
      const parents = [(await stored(left.id)).parentId, (await stored(right.id)).parentId];
      expect(parents.filter(Boolean)).toHaveLength(1);
    });

    it("refuses more than five levels and counts archived collections in a moved tree", async () => {
      const levels = await chain(5);
      const tooDeep = await make("Level 6", levels[4].id);
      expect([tooDeep.statusCode, tooDeep.body.code]).toEqual([409, "media_collection_too_deep"]);
      const [branch, leaf] = await chain(2, "Branch");
      expect((await change("archive", leaf.id)).statusCode).toBe(200);
      expect((await move(branch.id, levels[3].id)).body.code).toBe("media_collection_too_deep");
      expect((await move(branch.id, levels[2].id)).statusCode).toBe(200);
      expect((await listItems({ collectionId: leaf.id })).body.path.map(({ name }) => name))
        .toEqual(["Level 1", "Level 2", "Level 3", "Branch 1"]);
    });

    it("refuses a used name on create, rename, move, and restore but only inside one parent", async () => {
      const [parent, other] = [await made("Parent"), await made("Other")];
      const taken = await made("Shore", parent.id);
      const inOther = await made("SHORE", other.id);
      const sibling = await made("Pines", parent.id);
      const expectTaken = (result) =>
        expect([result.statusCode, result.body.code]).toEqual([409, "media_collection_name_taken"]);
      expectTaken(await make("shore", parent.id));
      expectTaken(await change("update", sibling.id, { name: "sHore" }));
      expectTaken(await move(inOther.id, parent.id));
      expect((await change("update", taken.id, { name: "SHORE" })).statusCode).toBe(200);

      expect((await change("archive", taken.id)).statusCode).toBe(200);
      expect((await move(inOther.id, parent.id)).statusCode).toBe(200);
      expectTaken(await change("restore", taken.id));

      const raced = await Promise.all([make("Race", other.id), make("race", other.id)]);
      expect(raced.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    });

    it("refuses a used name at the top level of one private or all-staff list (#1921)", async () => {
      const refused = (result) =>
        expect([result.statusCode, result.body.code]).toEqual([409, "media_collection_name_taken"]);
      const raced = await Promise.all([make("Shore"), make("shore")]);
      expect(raced.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
      const shore = raced.find(({ statusCode }) => statusCode === 200).body.collection;
      const pines = await made("Pines");
      refused(await change("update", pines.id, { name: "SHORE" }));
      expect((await change("update", shore.id, { name: "SHORE" })).statusCode).toBe(200);
      // The same name is free inside a collection, but that collection cannot then move to the top level.
      const inside = await made("Shore", pines.id);
      refused(await move(inside.id, null));
      expect((await change("archive", shore.id)).statusCode).toBe(200);
      // An older record has no parentId, and it is at the top level too.
      const older = await made("Shore");
      await db.doc(`mediaCollections/${older.id}`).update({ parentId: admin.firestore.FieldValue.delete() });
      refused(await make("Shore"));
      refused(await change("restore", shore.id));

      // Each person has a list of private names, apart from the all-staff names.
      const own = await made("Shore", null, { scope: "private" });
      await made("Shore", null, { scope: "private", by: actor("staff-2") });
      refused(await make("Shore", null, { scope: "private" }));
      // A person who can organize a private collection can still rename it, and learns nothing about the others.
      const spare = await made("Spare", null, { scope: "private" });
      await setSharing(spare, "staff-2", "organize");
      expect((await change("update", spare.id, { name: own.name }, actor("staff-2"))).statusCode).toBe(200);
      // Equal names from before this rule stay, and other changes to them still work.
      expect((await change("update", spare.id, { description: "Kept" })).statusCode).toBe(200);
    });

    it("keeps active collections out of archived parents", async () => {
      const [parent, child] = await chain(2);
      const loose = await made("Loose");
      expect((await change("archive", parent.id)).body.code).toBe("media_collection_not_empty");
      expect((await change("archive", child.id)).statusCode).toBe(200);
      expect((await change("archive", parent.id)).statusCode).toBe(200);
      for (const refused of [
        await make("New", parent.id), await move(loose.id, parent.id), await change("restore", child.id),
      ]) {
        expect([refused.statusCode, refused.body.code]).toEqual([409, "media_collection_parent_archived"]);
      }
      expect((await move(child.id, null)).statusCode).toBe(409);
      expect((await change("restore", parent.id)).statusCode).toBe(200);
      expect((await change("restore", child.id)).statusCode).toBe(200);
    });

    it("keeps each tree with one owner and hides the parents until a grant opens them", async () => {
      const mine = { scope: "private" };
      const parent = await made("Private parent", undefined, mine);
      const child = await made("Private child", parent.id, mine);
      const sibling = await made("Sibling", parent.id, mine);
      const shared = await made("Shared");
      const delegate = actor("staff-2");
      expect((await make("Intruder", parent.id, { ...mine, by: delegate })).statusCode).toBe(404);
      expect((await make("Mixed", parent.id)).body.code).toBe("media_collection_parent_mismatch");
      expect((await move(child.id, shared.id)).body.code).toBe("media_collection_parent_mismatch");
      expect((await list({ scope: "private", lifecycle: "active", parentId: parent.id }, delegate)).statusCode)
        .toBe(404);
      expect((await list({ scope: "all_staff", lifecycle: "active", parentId: parent.id })).statusCode).toBe(404);

      expect((await setSharing(child, "staff-2", "organize")).statusCode).toBe(200);
      const opened = await listItems({ collectionId: child.id }, delegate);
      expect(opened.body.path).toEqual([]);
      expect(opened.body.collection).not.toHaveProperty("parentId");
      expect((await move(child.id, null, delegate)).statusCode).toBe(403);

      expect((await setSharing(parent, "staff-2", "organize")).statusCode).toBe(200);
      expect((await make("Intruder", parent.id, { ...mine, by: delegate })).body.code)
        .toBe("media_collection_parent_mismatch");
      const visible = await page(parent.id, mine, delegate);
      expect(visible.collections.map(({ id }) => id).sort()).toEqual([child.id, sibling.id].sort());
      const inside = await listItems({ collectionId: child.id }, delegate);
      expect(inside.body.path).toEqual([{ id: parent.id, name: "Private parent" }]);
      expect(inside.body.collection.parentId).toBe(parent.id);

      for (const name of ["Sibling", "Unused name"]) {
        const refused = await change("update", child.id, { name }, delegate);
        expect([refused.statusCode, refused.body.code]).toEqual([403, "media_collection_owner_only"]);
      }
      expect((await change("update", child.id, { description: "Shared notes" }, delegate)).statusCode).toBe(200);
    });

    describe("access from the collections above", () => {
      const mine = { scope: "private" };
      const reader = actor("staff-2");
      const other = actor("voiceover-collector");
      const ref = { backend: "r2", id: "asset-1" };
      const share = async (id, uid, permission, by) => {
        const result = await change("set_sharing", id, { uid, permission }, by);
        expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
        return result.body;
      };
      const access = async (id, by) => {
        const result = await listItems({ collectionId: id }, by);
        return result.statusCode === 200 ? result.body.collection.access : result.statusCode;
      };
      const staff = async (id, by) => (await listItems({ collectionId: id, staff: true }, by)).body;

      it("gives a right on a collection to everything inside, and takes it back at every level", async () => {
        const top = await made("Top", undefined, mine);
        const middle = await made("Middle", top.id, mine);
        const leaf = await made("Leaf", middle.id, mine);
        const all = [top, middle, leaf];
        const levels = (by) => Promise.all(all.map(({ id }) => access(id, by)));
        const add = (by) => setItems({ collectionId: leaf.id, requestId: randomUUID(), baseMembershipVersion: 1,
          present: true, refs: [ref] }, by);
        expect(await levels(reader)).toEqual([404, 404, 404]);
        expect((await add(reader)).statusCode).toBe(404);

        await share(top.id, "staff-2", "view");
        expect(await levels(reader)).toEqual(["view", "view", "view"]);
        expect((await add(reader)).statusCode).toBe(403);
        expect((await change("update", leaf.id, { description: "No" }, reader)).statusCode).toBe(403);
        expect((await listItems({ collectionId: leaf.id, staff: true }, reader)).statusCode).toBe(403);

        // The most access counts, wherever it was given.
        await share(middle.id, "staff-2", "organize");
        expect(await levels(reader)).toEqual(["view", "organize", "organize"]);
        await share(leaf.id, "staff-2", "view");
        expect(await access(leaf.id, reader)).toBe("organize");
        expect((await add(reader)).statusCode).toBe(200);

        const pins = { scope: "private", lifecycle: "active", pinnedIds: [middle.id] };
        expect((await list(pins, reader)).body.pinnedCollections)
          .toEqual([expect.objectContaining({ id: middle.id, access: "organize", shared: true })]);
        const listed = await list({ scope: "shared", lifecycle: "active" }, reader);
        expect(Object.fromEntries(listed.body.collections.map((item) => [item.id, item.access])))
          .toEqual({ [top.id]: "view", [middle.id]: "organize", [leaf.id]: "organize" });

        await share(middle.id, "staff-2", null);
        await share(leaf.id, "staff-2", null);
        expect(await levels(reader)).toEqual(["view", "view", "view"]);
        await share(top.id, "staff-2", null);
        expect(await levels(reader)).toEqual([404, 404, 404]);
        expect((await list(pins, reader)).body.pinnedCollections).toEqual([]);
      });

      it("lists every collection that a grant opens at any level, active or archived, in pages", async () => {
        const top = await made("Top", undefined, mine);
        const middle = await made("Middle", top.id, mine);
        const leaf = await made("Leaf", middle.id, mine);
        const archived = await made("Archived", middle.id, mine);
        const alone = await made("Alone", undefined, mine);
        await made("Not shared", undefined, mine);
        expect((await change("archive", archived.id)).statusCode).toBe(200);
        await share(top.id, "staff-2", "organize");
        await share(leaf.id, "staff-2", "view");
        await share(alone.id, "staff-2", "view");
        const every = { scope: "shared", lifecycle: "active" };
        const seen = [];
        let cursor;
        do {
          const { body } = await list({ ...every, limit: 1, ...(cursor ? { cursor } : {}) }, reader);
          expect(body.collections).toHaveLength(1);
          seen.push([body.collections[0].id, body.collections[0].access]);
          cursor = body.nextCursor;
        } while (cursor);
        expect(seen).toEqual([
          [alone.id, "view"], [leaf.id, "organize"], [top.id, "organize"], [middle.id, "organize"],
        ]);
        const old = await list({ ...every, lifecycle: "archived" }, reader);
        expect(old.body.collections.map(({ id }) => id)).toEqual([archived.id]);
        expect((await list(every)).body.collections).toEqual([]);

        const starts = await list({ ...every, parentId: null }, reader);
        expect(starts.body.collections.map(({ id }) => id)).toEqual([alone.id, leaf.id, top.id]);
      });

      it("keeps each file's own access rules below a shared collection", async () => {
        const top = await made("Top", undefined, mine);
        const leaf = await made("Leaf", top.id, mine);
        expect((await setItems({ collectionId: leaf.id, requestId: randomUUID(), baseMembershipVersion: 1,
          present: true, refs: [ref] })).statusCode).toBe(200);
        await share(top.id, "staff-2", "view");
        expect((await listItems({ collectionId: leaf.id }, reader)).body.items).toHaveLength(1);
        const restricted = await listItems({ collectionId: leaf.id }, actor("staff-2", true, [{ role: "staff" }]));
        expect(restricted.body).toMatchObject({ items: [], withheld: true });
        expect(JSON.stringify(restricted.body)).not.toContain(ref.id);
      });

      it("says where access comes from, and hides a place that the person cannot open", async () => {
        const top = await made("Top secret", undefined, mine);
        const leaf = await made("Leaf", top.id, mine);
        await share(top.id, "staff-2", "organize");
        await share(leaf.id, "voiceover-collector", "manage_sharing");
        const entry = { uid: "staff-2", permission: "organize", active: true };
        expect((await staff(leaf.id)).inherited)
          .toEqual([expect.objectContaining({ ...entry, from: { id: top.id, name: "Top secret" } })]);
        const hidden = await staff(leaf.id, other);
        expect(hidden.inherited).toEqual([expect.objectContaining({ ...entry, from: null })]);
        expect(JSON.stringify(hidden)).not.toContain("Top secret");

        await share(top.id, "voiceover-collector", "view");
        expect((await staff(leaf.id, other)).inherited).toEqual(expect.arrayContaining([
          expect.objectContaining({ uid: "staff-2", from: { id: top.id, name: "Top secret" } }),
        ]));
      });

      it("refuses a move that changes access until the request names the exact change", async () => {
        const [from, to] = [await made("From", undefined, mine), await made("To", undefined, mine)];
        const leaf = await made("Leaf", from.id, mine);
        const deep = await made("Deep", leaf.id, mine);
        await share(from.id, "staff-2", "organize");
        await share(from.id, "voiceover-collector-2", "view");
        await share(to.id, "voiceover-collector-2", "view");
        await share(to.id, "voiceover-collector", "view");

        const refused = await move(leaf.id, to.id);
        expect([refused.statusCode, refused.body.code]).toEqual([409, "media_collection_access_change"]);
        expect(refused.body.access.changes.map(({ uid, before, after }) => [uid, before, after])).toEqual([
          ["staff-2", "organize", null], ["voiceover-collector", null, "view"],
        ]);
        expect((await stored(leaf.id)).parentId).toBe(from.id);

        // A colleague changes the access after the person read the list.
        const { key: accessKey } = refused.body.access;
        await share(to.id, "voiceover-collector", "organize");
        const stale = await change("move", leaf.id, { parentId: to.id, accessKey });
        expect([stale.statusCode, stale.body.code]).toEqual([409, "media_collection_access_change"]);
        expect(await access(leaf.id, other)).toBe(404);

        const moved = await change("move", leaf.id, { parentId: to.id, accessKey: stale.body.access.key });
        expect(moved.statusCode, JSON.stringify(moved.body)).toBe(200);
        for (const { id } of [leaf, deep]) {
          expect([await access(id, reader), await access(id, other)]).toEqual([404, "organize"]);
        }
        const audits = (await db.collection("admin_logs").where("action", "==", "media_collection_move").get()).docs;
        expect(audits.map((doc) => doc.data().after.access)).toContainEqual([
          { uid: "staff-2", before: "organize", after: null },
          { uid: "voiceover-collector", before: null, after: "organize" },
        ]);
      });

      it.each([
        ["opens its files", (id) => listItems({ collectionId: id }, reader), { statusCode: 404 }],
        ["lists the collections inside", (id) => list({ lifecycle: "active", parentId: id }, reader), { statusCode: 404 }],
        ["reads it as a pin", (id) => list({ scope: "private", lifecycle: "active", pinnedIds: [id] }, reader),
          { statusCode: 200, body: { pinnedCollections: [] } }],
      ])("gives no access from a parent that the collection left while a person %s", async (_name, read, expected) => {
        const [from, to] = [await made("From", undefined, mine), await made("To", undefined, mine)];
        const leaf = await made("Leaf", from.id, mine);
        let changed;
        // After the read of the collection, it leaves the parent, and only then does the parent get shared.
        const transaction = await db.runTransaction(async (current) => Object.getPrototypeOf(current));
        const spies = [Object.getPrototypeOf(db.collection("users").doc("any")), transaction].map((prototype) => {
          const get = prototype.get;
          return vi.spyOn(prototype, "get").mockImplementation(async function readThenChange(...args) {
            const snapshot = await get.apply(this, args);
            if (!changed && snapshot.ref?.id === leaf.id) {
              changed = move(leaf.id, to.id).then(async (moved) => {
                expect(moved.statusCode, JSON.stringify(moved.body)).toBe(200);
                await share(from.id, "staff-2", "view");
              });
              await changed;
            }
            return snapshot;
          });
        });
        try {
          expect(await read(leaf.id)).toMatchObject(expected);
        } finally {
          spies.forEach((spy) => spy.mockRestore());
        }
        expect(changed).toBeDefined();
        expect([await access(from.id, reader), await access(leaf.id, reader)]).toEqual(["view", 404]);
      });

      it("moves without a question when nobody's access changes", async () => {
        const [from, to] = [await made("From", undefined, mine), await made("To", undefined, mine)];
        const leaf = await made("Leaf", from.id, mine);
        await share(from.id, "staff-2", "view");
        await share(leaf.id, "staff-2", "organize");
        expect((await move(leaf.id, to.id)).statusCode).toBe(200);
        expect(await access(leaf.id, reader)).toBe("organize");
      });
    });

    describe("the recycle bin", () => {
      const viewer = (uid = "voiceover-collector") => actor(uid, true, [{ role: "staff" }]);
      const outcome = ({ statusCode, body }) => [statusCode, body.code];
      const addFile = async (id) =>
        expect((await setItems({ collectionId: id, requestId: randomUUID(), baseMembershipVersion: 1, present: true,
          refs: [{ backend: "r2", id: "asset-1" }] })).statusCode).toBe(200);
      const bin = async (scope = "all_staff", by = actor(), extra = {}) => {
        const result = await list({ scope, lifecycle: "deleted", ...extra }, by);
        expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
        return result.body;
      };

      it("deletes an archived collection, keeps every file and brings it back as it was", async () => {
        const made = await create();
        await addFile(made.id);
        const shared = await setSharing(made, "staff-2", "organize");
        expect(shared.body.collection.deletion).toEqual({ itemCount: 1 });
        expect((await listItems({ collectionId: made.id }, actor("staff-2"))).body.collection).not.toHaveProperty("deletion");
        const files = async () => (await db.collection("media_assets").get()).docs.map((doc) => doc.data());
        const before = await files();

        expect(outcome(await change("delete", made.id))).toEqual([409, "media_collection_has_items"]);
        expect((await change("archive", made.id)).statusCode).toBe(200);
        const archived = await stored(made.id);
        const items = (await collectionState(made.id)).items;
        const request = { action: "delete", requestId: randomUUID(), collectionId: made.id, baseVersion: archived.version };
        const deleted = await mutate(request);
        expect(deleted.body).toEqual({ success: true, changed: true, replayed: false, version: archived.version + 1 });
        expect((await mutate(request)).body).toMatchObject({ changed: true, replayed: true });
        expect(await files()).toEqual(before);
        expect((await collectionState(made.id)).items).toEqual(items);

        // Nobody can open, change or fill it, and it is in no list but the bin of its owner.
        const opened = await listItems({ collectionId: made.id });
        expect([...outcome(opened), opened.body.canRestore]).toEqual([404, "media_collection_deleted", true]);
        const colleague = await listItems({ collectionId: made.id }, actor("staff-2"));
        expect([...outcome(colleague), colleague.body.canRestore]).toEqual([404, "media_collection_deleted", false]);
        expect(outcome(await listItems({ collectionId: made.id }, viewer()))).toEqual([404, undefined]);
        for (const refused of [
          await change("update", made.id, { name: "New" }), await change("archive", made.id),
          await make("Inside", made.id, { scope: "private" }), await change("restore", made.id, {}, actor("staff-2")),
          await setItems({ collectionId: made.id, requestId: randomUUID(), baseMembershipVersion: 2, present: false,
            refs: [{ backend: "r2", id: "asset-1" }] }),
        ]) expect(refused.statusCode).toBe(404);
        for (const lifecycle of ["active", "archived"]) {
          expect((await list({ scope: "private", lifecycle, pinnedIds: [made.id] })).body)
            .toMatchObject({ collections: [], pinnedCollections: [] });
          expect((await list({ scope: "shared", lifecycle }, actor("staff-2"))).body.collections).toEqual([]);
        }
        expect((await bin("private")).collections).toEqual([{
          id: made.id, scope: "private", name: made.name, version: archived.version + 1, itemCount: 1,
          deletedAt: expect.any(String), deletedByName: "A staff member",
        }]);
        expect((await bin("private", actor("staff-2"))).collections).toEqual([]);

        const restored = await change("restore", made.id);
        expect(restored.body.collection).toMatchObject({ lifecycle: "archived", itemCount: 1, shared: true });
        const after = await stored(made.id);
        expect({ ...after, version: 0, updatedAt: 0 }).toEqual({ ...archived, version: 0, updatedAt: 0 });
        expect((await listItems({ collectionId: made.id }, actor("staff-2"))).statusCode).toBe(200);
        const audits = (await db.collection("admin_logs").where("target.documentId", "==", made.id).get()).docs
          .map((doc) => doc.data()).filter(({ action }) => /delete|restore/.test(action));
        expect(audits.map(({ action, before: from, after: to }) => [action, from.lifecycle, to.lifecycle])).toEqual(
          expect.arrayContaining([
            ["media_collection_delete", "archived", "deleted"], ["media_collection_restore", "deleted", "archived"],
          ]));
      });

      it("deletes an empty active collection and restores it active", async () => {
        const made = await create();
        expect((await change("delete", made.id)).statusCode).toBe(200);
        expect((await change("restore", made.id)).body.collection.lifecycle).toBe("active");
        expect(await stored(made.id)).not.toHaveProperty("deletedFrom");
      });

      it("never deletes or hides a collection that is inside, archived ones too", async () => {
        const [parent, child] = await chain(2);
        expect(outcome(await change("delete", parent.id))).toEqual([409, "media_collection_not_empty"]);
        await change("archive", child.id);
        await change("archive", parent.id);
        expect(outcome(await change("delete", parent.id))).toEqual([409, "media_collection_not_empty"]);

        expect((await change("delete", child.id)).statusCode).toBe(200);
        expect((await change("delete", parent.id)).statusCode).toBe(200);
        // The place of the child is in the bin, so the parent comes back first.
        expect(outcome(await change("restore", child.id))).toEqual([409, "media_collection_parent_archived"]);
        expect((await change("restore", parent.id)).body.collection.lifecycle).toBe("archived");
        expect((await change("restore", child.id)).body.collection)
          .toMatchObject({ lifecycle: "archived", parentId: parent.id });
      });

      it("refuses one of a delete and a new collection inside that run together", async () => {
        const parent = await made("Raced");
        const results = await Promise.all([change("delete", parent.id), make("Inside", parent.id)]);
        expect(results.filter(({ statusCode }) => statusCode === 200)).toHaveLength(1);
      });

      it("does not restore over a used name", async () => {
        const parent = await made("Parent");
        const first = await made("Shore", parent.id);
        expect((await change("delete", first.id)).statusCode).toBe(200);
        await made("shore", parent.id);
        expect(outcome(await change("restore", first.id))).toEqual([409, "media_collection_name_taken"]);
      });

      it("lets only the owner, the creator or a media manager delete, and shows each the same bin", async () => {
        const mine = await create();
        await setSharing(mine, "staff-2", "manage_sharing");
        expect(outcome(await change("delete", mine.id, {}, actor("staff-2"))))
          .toEqual([403, "media_collection_delete_denied"]);

        const byViewer = await made("By a viewer", undefined, { by: viewer() });
        const byOwner = await made("By a manager");
        expect(byViewer.deletion).toEqual({ itemCount: 0 });
        expect(outcome(await change("delete", byOwner.id, {}, viewer()))).toEqual([403, "media_collection_delete_denied"]);
        expect((await change("delete", byViewer.id, {}, viewer())).statusCode).toBe(200);
        expect((await change("delete", byOwner.id)).statusCode).toBe(200);
        const ids = async (by) => (await bin("all_staff", by)).collections.map(({ id }) => id);
        expect(await ids(viewer())).toEqual([byViewer.id]);
        expect(await ids(viewer("voiceover-collector-2"))).toEqual([]);
        expect(await ids(actor("staff-2"))).toEqual([byOwner.id, byViewer.id]);
        expect(outcome(await change("restore", byOwner.id, {}, viewer()))).toEqual([404, undefined]);
        expect((await change("restore", byViewer.id, {}, actor("staff-2"))).statusCode).toBe(200);
      });

      it("pages the bin and refuses a request that it cannot answer", async () => {
        for (const name of ["One", "Two", "Three"]) await change("delete", (await made(name)).id);
        const first = await bin("all_staff", actor(), { limit: 2 });
        const second = await bin("all_staff", actor(), { limit: 2, cursor: first.nextCursor });
        expect([...first.collections, ...second.collections].map(({ name }) => name)).toEqual(["Three", "Two", "One"]);
        expect([first.hasMore, second.hasMore]).toEqual([true, false]);
        for (const body of [{ scope: "shared" }, { scope: "private", parentId: null }, { scope: "private", pinnedIds: [] }])
          expect((await list({ ...body, lifecycle: "deleted" })).statusCode).toBe(400);
      });
    });

    it("pages the top level and one parent without repeats and lists all without a parent filter", async () => {
      const parent = await made("Parent");
      const inside = [];
      for (const name of ["A", "B", "C"]) inside.push((await made(name, parent.id)).id);
      const tops = [parent.id, (await made("Top 1")).id, (await made("Top 2")).id];
      async function pages(parentId) {
        const seen = [];
        let cursor;
        do {
          const result = await page(parentId, { limit: 2, ...(cursor ? { cursor } : {}) });
          expect(result.collections.length).toBeLessThanOrEqual(2);
          seen.push(...result.collections.map(({ id }) => id));
          cursor = result.nextCursor;
        } while (cursor);
        return seen;
      }
      expect(await pages(null)).toEqual([...tops].reverse());
      expect(await pages(parent.id)).toEqual([...inside].reverse());
      expect(await pages(undefined)).toHaveLength(6);
      const byParent = await list({ lifecycle: "active", parentId: parent.id });
      expect(byParent.body.collections.map(({ id }) => id)).toEqual([...inside].reverse());
      expect((await list({ lifecycle: "active", parentId: null })).statusCode).toBe(400);
      const { nextCursor } = await page(parent.id, { limit: 1 });
      expect((await list({ scope: "all_staff", lifecycle: "active", parentId: null, cursor: nextCursor })).statusCode)
        .toBe(400);
    });
  });

  it("blocks inactive accounts without deleting shared collection state", async () => {
    const collection = await create("all_staff");
    const inactive = await list(
      { scope: "all_staff", lifecycle: "active", pinnedIds: [collection.id] },
      actor("staff-1", false),
    );
    expect(inactive.statusCode).toBe(403);
    expect((await db.doc(`mediaCollections/${collection.id}`).get()).exists).toBe(true);
  });
});

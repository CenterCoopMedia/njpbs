import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import adminPkg from "../helpers/firebase-admin.js";
import settingsPkg from "../../functions/settings.js";
import { DEFAULT_SITE_NAVIGATION } from "../../packages/content-core/src/cms-settings";
// The staff-facing refusal, copied from what production shows; never import it.
const RETIRED_BUILD_REFUSAL = "The full-site build was retired on October 13, 2026. This change has no build-free publication path yet. Ask an administrator.";

const admin = adminPkg;
const require = createRequire(import.meta.url);
const PROJECT = "demo-njpbs";
const {
  createCmsGetSettingsHandler,
  createCmsGetNewsroomBannerHandler,
  createCmsGetPublishedSettingsHandler,
  createCmsPublishSettingsHandler,
  createCmsSaveSettingsHandler,
  DEFAULT_NEWSROOM_BANNER_HEADING,
  validateGetPublishedSettingsRequest,
  validateGetSettingsRequest,
  validatePublishSettingsRequest,
  validateSaveSettingsRequest,
} = settingsPkg;

const SETTINGS_SCHEMAS = Object.freeze({
  "site-brand": {
    currentVersion: 2,
    versions: {
      1: {
        schemaVersion: 1,
        fields: {
          headline: { kind: "string", required: true, maxBytes: 120 },
        },
      },
      2: {
        schemaVersion: 2,
        fields: {
          headline: { kind: "string", required: true, maxBytes: 120 },
          hero: { kind: "assetId" },
          gallery: { kind: "assetIdList", maxItems: 4 },
        },
      },
    },
  },
});

let db;

function makeReq({
  method = "POST",
  body = {},
  headers = { "content-type": "application/json" },
} = {}) {
  return {
    method,
    body,
    headers,
    ip: "203.0.113.17",
    rawBody: Buffer.from(JSON.stringify(body)),
  };
}

function makeRes() {
  const res = {
    statusCode: null,
    body: null,
    headersSent: false,
    headers: new Map(),
  };
  res.set = (name, value) => {
    res.headers.set(name.toLocaleLowerCase(), value);
    return res;
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.body = payload;
    res.headersSent = true;
    return res;
  };
  return res;
}

function actor(grants = [{ role: "admin" }]) {
  return {
    uid: "admin-1",
    email: "admin@example.org",
    principal: { id: "admin-1", grants },
  };
}

function handlerDeps(overrides = {}) {
  return {
    firestore: db,
    requirePrincipalFn: async () => actor(),
    settingsSchemas: SETTINGS_SCHEMAS,
    now: () => "2026-08-14T15:00:00.000Z",
    log: { error: vi.fn(), warn: vi.fn() },
    ...overrides,
  };
}

async function call(handler, body, options = {}) {
  const res = makeRes();
  await handler(makeReq({ body, ...options }), res);
  return res;
}

async function docsIn(collection) {
  const snapshot = await db.collection(collection).get();
  return snapshot.docs.map((document) => ({ id: document.id, ...document.data() }));
}

function activeSeedAsset() {
  return {
    id: "asset-one",
    lifecycle: "active",
    source: "site_seed",
    mimeType: "image/png",
    url: "https://media.njpbs.org/cms-media/site/asset-one/hash.png",
    altText: "NJ PBS mark",
    width: 800,
    height: 450,
  };
}

function mediaProjection(asset) {
  return {
    url: asset.url,
    altText: asset.altText,
    mimeType: asset.mimeType,
    width: asset.width,
    height: asset.height,
  };
}

function noWriteHarness(document) {
  const settingsRef = { path: "cmsSettings/site-brand" };
  const userRef = { path: "users/admin-1" };
  const auditRef = { path: "admin_logs/generated" };
  const historyRef = { path: "cmsVersionHistory/generated" };
  const activationRef = { path: "system/staffAccessActivation" };
  const activation = { schema: 1, state: "active", cleanScan: true };
  const transaction = {
    get: vi.fn(async (ref) => ({
      exists: ref === userRef || ref === activationRef || (ref === settingsRef && document !== undefined),
      data: () => ref === userRef ? { accessTier: "admin", active: true }
        : ref === activationRef ? activation : document,
    })),
    set: vi.fn(),
  };
  const firestore = {
    collection: vi.fn((name) => ({
      doc: vi.fn(() => name === "cmsSettings"
        ? settingsRef
        : name === "users"
          ? userRef
          : name === "system"
            ? activationRef
          : name === "cmsVersionHistory"
            ? historyRef
            : auditRef),
    })),
    runTransaction: vi.fn(async (callback) => callback(transaction)),
  };
  return { firestore, transaction };
}

beforeAll(() => {
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = admin.firestore();
});

beforeEach(async () => {
  await clearEmulatorFirestore(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
    { method: "DELETE" },
  );
  await db.collection("users").doc("admin-1").set({ accessTier: "admin", active: true });
  await db.doc("system/staffAccessActivation").set({ schema: 1, state: "active", cleanScan: true });
});

afterAll(async () => {
  await Promise.all(admin.apps.map((app) => app.delete()));
});

describe("CMS settings request contracts", () => {
  it("exports the approved settings handlers from the deployment manifest", () => {
    const api = require("../../functions/index.js");
    const runtimeSettings = require("../../functions/settings.js");
    for (const name of ["cmsGetNewsroomBanner", "cmsGetSettings", "cmsSaveSettings", "cmsPublishSettings"]) {
      expect(api[name]).toBeTypeOf("function");
      expect(api[name]).toBe(runtimeSettings[name]);
      expect(api[name].__endpoint.platform).toBe("gcfv2");
    }
    expect(Object.hasOwn(api, "cmsGetPublishedSettings")).toBe(false);
  });

  it("accepts only the exact read and publish shapes", () => {
    expect(validateGetSettingsRequest({ id: "site-brand" })).toBeNull();
    expect(validateGetSettingsRequest({ id: "site-brand", extra: true }))
      .toMatch(/unknown request field/i);
    expect(validateGetSettingsRequest({ id: "bad/path" })).toMatch(/bounded/i);
    expect(validateGetSettingsRequest({ id: "site-brand", publishedVersions: true })).toBeNull();
    expect(validateGetSettingsRequest({ id: "site-brand", publishedVersions: "yes" })).toMatch(/must be true/);
    expect(validateGetPublishedSettingsRequest({ id: "site-brand" })).toBeNull();
    expect(validateGetPublishedSettingsRequest({ id: "site-brand", version: 1 }))
      .toMatch(/unknown request field/i);

    expect(validatePublishSettingsRequest({ id: "site-brand", baseVersion: 2 }))
      .toBeNull();
    expect(validatePublishSettingsRequest({ id: "site-brand", baseVersion: 0 }))
      .toMatch(/positive safe integer/i);
    expect(validatePublishSettingsRequest({
      id: "site-brand",
      baseVersion: 2,
      values: {},
    })).toMatch(/unknown request field/i);
  });

  it("requires one exact create or update save precondition", () => {
    expect(validateSaveSettingsRequest({
      id: "site-brand",
      values: { headline: "NJ PBS" },
      createOnly: true,
    })).toBeNull();
    expect(validateSaveSettingsRequest({
      id: "site-brand",
      values: { headline: "NJ PBS" },
      baseVersion: 3,
    })).toBeNull();
    for (const body of [
      { id: "site-brand", values: { headline: "NJ PBS" } },
      {
        id: "site-brand",
        values: { headline: "NJ PBS" },
        createOnly: true,
        baseVersion: 1,
      },
      { id: "site-brand", values: {}, createOnly: false },
      { id: "site-brand", values: {}, baseVersion: "1" },
      { id: "site-brand", values: {}, createOnly: true, version: 1 },
    ]) {
      expect(validateSaveSettingsRequest(body)).not.toBeNull();
    }
  });
});

describe("CMS settings authorization and catalog admission", () => {
  it("rejects an unknown production settings id with zero settings reads", async () => {
    const firestore = {
      collection: vi.fn(),
      runTransaction: vi.fn(),
    };
    const handler = createCmsGetSettingsHandler({
      firestore,
      requirePrincipalFn: vi.fn(async () => actor()),
      log: { error: vi.fn() },
    });

    const res = await call(handler, { id: "any-bounded-id" });

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: "This settings document is not available." });
    expect(firestore.collection).not.toHaveBeenCalled();
    expect(firestore.runTransaction).not.toHaveBeenCalled();
  });

  it("requires global settings.manage before a known settings document read", async () => {
    const firestore = {
      collection: vi.fn(),
      runTransaction: vi.fn(),
    };
    const handler = createCmsGetSettingsHandler({
      firestore,
      requirePrincipalFn: vi.fn(async () => actor([{ role: "editor" }])),
      settingsSchemas: SETTINGS_SCHEMAS,
      log: { error: vi.fn() },
    });

    const res = await call(handler, { id: "site-brand" });

    expect(res.statusCode).toBe(403);
    expect(firestore.collection).not.toHaveBeenCalled();
  });

  it("allows admitted editors to read only a published snapshot and denies identities without a staff grant", async () => {
    const publishedHandler = createCmsGetPublishedSettingsHandler({
      firestore: db,
      requirePrincipalFn: vi.fn(async () => actor([{ role: "editor" }])),
      settingsSchemas: SETTINGS_SCHEMAS,
      log: { error: vi.fn(), warn: vi.fn() },
    });
    await db.collection("cmsSettings").doc("site-brand").set({
      schemaVersion: 2,
      values: { headline: "Private draft", gallery: [] },
      version: 4,
      published: {
        schemaVersion: 2,
        values: { headline: "Published banner", gallery: [] },
        sourceVersion: 2,
        publishedAt: "2026-08-14T15:00:00.000Z",
      },
    });

    const admitted = await call(publishedHandler, { id: "site-brand" });
    expect(admitted.statusCode).toBe(200);
    expect(admitted.body).toEqual({
      success: true,
      found: true,
      id: "site-brand",
      published: {
        schemaVersion: 2,
        values: { headline: "Published banner", gallery: [] },
        sourceVersion: 2,
        publishedAt: "2026-08-14T15:00:00.000Z",
      },
    });
    expect(admitted.body).not.toHaveProperty("settings");
    expect(JSON.stringify(admitted.body)).not.toContain("Private draft");
    expect(admitted.headers.get("cache-control")).toBe("private, no-store");

    for (const grants of [
      [],
      [{ role: "unknown-role" }],
      [{ role: "contributor", sections: [] }],
    ]) {
      const noRecognizedGrant = createCmsGetPublishedSettingsHandler({
        firestore: { collection: vi.fn() },
        requirePrincipalFn: vi.fn(async () => actor(grants)),
        settingsSchemas: SETTINGS_SCHEMAS,
        log: { error: vi.fn(), warn: vi.fn() },
      });
      const denied = await call(noRecognizedGrant, { id: "site-brand" });
      expect(denied.statusCode).toBe(403);
      expect(denied.body.error).toMatch(/CMS access required/i);
    }
  });

  it("requires JSON and a bounded body before any settings read", async () => {
    const firestore = { collection: vi.fn(), runTransaction: vi.fn() };
    const handler = createCmsSaveSettingsHandler({
      firestore,
      requirePrincipalFn: vi.fn(async () => actor()),
      settingsSchemas: SETTINGS_SCHEMAS,
      log: { error: vi.fn() },
    });
    const res = makeRes();

    await handler(makeReq({
      headers: { "content-type": "text/plain" },
      body: { id: "site-brand", values: {}, createOnly: true },
    }), res);

    expect(res.statusCode).toBe(415);
    expect(firestore.collection).not.toHaveBeenCalled();
  });
});

describe("cmsGetNewsroomBanner", () => {
  it("refuses an authenticated account without an admitted CMS role", async () => {
    const firestore = { collection: vi.fn() };
    const handler = createCmsGetNewsroomBannerHandler({
      firestore,
      requirePrincipalFn: vi.fn(async () => actor([])),
      log: { error: vi.fn() },
    });

    const res = await call(handler, {});

    expect(res.statusCode).toBe(403);
    expect(res.body.error).toMatch(/CMS access required/i);
    expect(firestore.collection).not.toHaveBeenCalled();
  });

  it("returns the plain-language default to an admitted editor before a setting exists", async () => {
    const document = { exists: false, data: () => undefined };
    const get = vi.fn(async () => document);
    const firestore = {
      collection: vi.fn(() => ({ doc: vi.fn(() => ({ get })) })),
    };
    const handler = createCmsGetNewsroomBannerHandler({
      firestore,
      requirePrincipalFn: vi.fn(async () => actor([{ role: "editor" }])),
      log: { error: vi.fn() },
    });

    const res = await call(handler, {});

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      heading: DEFAULT_NEWSROOM_BANNER_HEADING,
      milestoneNumber: 16,
      source: "default",
      version: null,
    });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-njpbs-cms-settings-contract"))
      .toBe("newsroom-milestone-v1");
  });

  it("returns only the saved banner heading from the admitted settings document", async () => {
    await db.collection("cmsSettings").doc("newsroom-home").set({
      schemaVersion: 1,
      values: { bannerHeading: "Preparing the newsroom publishing workflow" },
      version: 3,
    });
    const handler = createCmsGetNewsroomBannerHandler({
      firestore: db,
      requirePrincipalFn: vi.fn(async () => actor([{ role: "contributor" }])),
      log: { error: vi.fn() },
    });

    const res = await call(handler, {});

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      heading: "Preparing the newsroom publishing workflow",
      milestoneNumber: 16,
      source: "saved",
      version: 3,
    });
  });

  it("returns the saved current milestone with the banner heading", async () => {
    await db.collection("cmsSettings").doc("newsroom-home").set({
      schemaVersion: 1,
      values: { bannerHeading: "Publishing work" },
      version: 2,
    });
    await db.collection("cmsSettings").doc("newsroom-milestone").set({
      schemaVersion: 1,
      values: { milestoneNumber: 6 },
      version: 1,
    });
    const handler = createCmsGetNewsroomBannerHandler({
      firestore: db,
      requirePrincipalFn: vi.fn(async () => actor([{ role: "editor" }])),
      log: { error: vi.fn() },
    });

    const res = await call(handler, {});

    expect(res.body).toMatchObject({
      heading: "Publishing work",
      milestoneNumber: 6,
    });
  });
});

describe("cmsGetSettings published versions", () => {
  const publishedAt = (minute) => `2026-08-14T15:${String(minute).padStart(2, "0")}:00.000Z`;
  const row = (sourceVersion, headline, overrides = {}) => ({
    collection: "cmsSettings",
    documentId: "site-brand",
    action: "publish",
    userEmail: "admin@example.org",
    at: publishedAt(sourceVersion),
    before: null,
    after: {
      schemaVersion: 2,
      values: { headline: "Draft", gallery: [] },
      version: sourceVersion + 1,
      published: {
        schemaVersion: 2, values: { headline, gallery: [] }, sourceVersion, publishedAt: publishedAt(sourceVersion),
      },
    },
    ...overrides,
  });

  it("lists each published version once, newest first, and leaves out what cannot be saved again", async () => {
    const rows = [
      row(1, "First"),
      row(3, "Second"),
      row(3, "Second", { at: publishedAt(4) }),
      row(5, "Draft save", { action: "update" }),
      row(6, "Another setting", { documentId: "other" }),
      row(7, "A page", { collection: "cmsPages" }),
      row(8, "Old fields", {
        after: { published: {
          schemaVersion: 1, values: { headline: "Old fields" }, sourceVersion: 8, publishedAt: publishedAt(8),
        } },
      }),
    ];
    await Promise.all(rows.map((data) => db.collection("cmsVersionHistory").add(data)));

    const res = await call(createCmsGetSettingsHandler(handlerDeps()), { id: "site-brand", publishedVersions: true });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      id: "site-brand",
      versions: [
        { version: 3, publishedAt: publishedAt(3), publishedBy: "admin@example.org",
          values: { headline: "Second", gallery: [] } },
        { version: 1, publishedAt: publishedAt(1), publishedBy: "admin@example.org",
          values: { headline: "First", gallery: [] } },
      ],
    });
  });

  it("returns at most ten versions", async () => {
    await Promise.all(Array.from({ length: 12 }, (_, index) =>
      db.collection("cmsVersionHistory").add(row(index + 1, `Version ${index + 1}`))));

    const res = await call(createCmsGetSettingsHandler(handlerDeps()), { id: "site-brand", publishedVersions: true });

    expect(res.body.versions.map(({ version }) => version)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  });

  it("finds a publication behind many draft saves", async () => {
    const batch = db.batch();
    batch.set(db.collection("cmsVersionHistory").doc(), row(1, "First"));
    for (let index = 0; index < 205; index += 1) {
      const at = new Date(Date.UTC(2026, 7, 15, 0, 0, index)).toISOString();
      batch.set(db.collection("cmsVersionHistory").doc(), row(2, "Draft save", { action: "update", at }));
    }
    await batch.commit();

    const res = await call(createCmsGetSettingsHandler(handlerDeps()), { id: "site-brand", publishedVersions: true });

    expect(res.body.versions.map(({ version }) => version)).toEqual([1]);
  });

  it("refuses a person who does not manage settings", async () => {
    await db.collection("cmsVersionHistory").add(row(1, "First"));

    const res = await call(
      createCmsGetSettingsHandler(handlerDeps({ requirePrincipalFn: async () => actor([{ role: "editor" }]) })),
      { id: "site-brand", publishedVersions: true },
    );

    expect(res.statusCode).toBe(403);
    expect(res.body).not.toHaveProperty("versions");
  });
});

describe("cmsGetSettings", () => {
  it("inspects an exact historical working document without migrating it", async () => {
    const historical = {
      schemaVersion: 1,
      values: { headline: "Legacy NJ PBS" },
      version: 4,
    };
    await db.collection("cmsSettings").doc("site-brand").set(historical);
    const handler = createCmsGetSettingsHandler(handlerDeps());

    const res = await call(handler, { id: "site-brand" });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      found: true,
      id: "site-brand",
      settings: historical,
    });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("rejects an inexact stored document", async () => {
    await db.collection("cmsSettings").doc("site-brand").set({
      schemaVersion: 2,
      values: { headline: "NJ PBS" },
      version: 1,
      privateField: "must not escape",
    });
    const handler = createCmsGetSettingsHandler(handlerDeps());

    const res = await call(handler, { id: "site-brand" });

    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/invalid/i);
  });
});

describe("cmsGetPublishedSettings", () => {
  it("saves the newsroom banner draft but refuses its publication and published-only read", async () => {
    const productionDeps = {
      firestore: db,
      requirePrincipalFn: async () => actor(),
      now: () => "2026-08-14T15:00:00.000Z",
      log: { error: vi.fn(), warn: vi.fn() },
    };
    const values = {
      bannerHeading: "Morning assignment update",
    };

    const saved = await call(
      createCmsSaveSettingsHandler(productionDeps),
      { id: "newsroom-home", values, createOnly: true },
    );
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toMatchObject({
      success: true,
      changed: true,
      id: "newsroom-home",
      settings: { schemaVersion: 1, values, version: 1 },
    });

    // A non-public setting has no build-free publication path.
    const published = await call(
      createCmsPublishSettingsHandler(productionDeps),
      { id: "newsroom-home", baseVersion: 1 },
    );
    expect(published.statusCode).toBe(409);
    expect(published.body.error).toBe(RETIRED_BUILD_REFUSAL);

    const read = await call(
      createCmsGetPublishedSettingsHandler({
        ...productionDeps,
        requirePrincipalFn: async () => actor([{ role: "contributor" }]),
      }),
      { id: "newsroom-home" },
    );
    expect(read.statusCode).toBe(200);
    expect(read.body).toEqual({ success: true, found: false, id: "newsroom-home" });
  });

  it("returns found false for a missing or unpublished document without exposing working values", async () => {
    const handler = createCmsGetPublishedSettingsHandler(handlerDeps({
      requirePrincipalFn: async () => actor([{ role: "contributor" }]),
    }));

    const missing = await call(handler, { id: "site-brand" });
    expect(missing.statusCode).toBe(200);
    expect(missing.body).toEqual({ success: true, found: false, id: "site-brand" });

    await db.collection("cmsSettings").doc("site-brand").set({
      schemaVersion: 2,
      values: { headline: "Working only", gallery: [] },
      version: 1,
    });
    const unpublished = await call(handler, { id: "site-brand" });
    expect(unpublished.statusCode).toBe(200);
    expect(unpublished.body).toEqual({ success: true, found: false, id: "site-brand" });
    expect(JSON.stringify(unpublished.body)).not.toContain("Working only");
  });

  it("leaves out an unknown field of the published snapshot", async () => {
    await db.collection("cmsSettings").doc("site-brand").set({
      schemaVersion: 2,
      values: { headline: "Private draft", gallery: [] },
      version: 2,
      published: {
        schemaVersion: 2,
        values: { headline: "Public headline", gallery: [], extra: "private" },
        sourceVersion: 1,
        publishedAt: "2026-08-14T15:00:00.000Z",
      },
    });
    const res = await call(createCmsGetPublishedSettingsHandler(handlerDeps()), { id: "site-brand" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ found: true, published: { values: { headline: "Public headline", gallery: [] } } });
    expect(JSON.stringify(res.body)).not.toMatch(/private/i);
  });

  it("fails safely to found false for an invalid published snapshot", async () => {
    const log = { error: vi.fn(), warn: vi.fn() };
    await db.collection("cmsSettings").doc("site-brand").set({
      schemaVersion: 2,
      values: { headline: "Private draft", gallery: [] },
      version: 2,
      published: {
        schemaVersion: 2,
        values: { headline: 7, gallery: [], extra: "private" },
        sourceVersion: 1,
        publishedAt: "2026-08-14T15:00:00.000Z",
      },
    });
    const handler = createCmsGetPublishedSettingsHandler(handlerDeps({
      requirePrincipalFn: async () => actor([{ role: "editor" }]),
      log,
    }));

    const res = await call(handler, { id: "site-brand" });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, found: false, id: "site-brand" });
    expect(log.warn).toHaveBeenCalledWith(
      "cmsGetPublishedSettings ignored an invalid snapshot",
      expect.objectContaining({ id: "site-brand" }),
    );
  });
});

describe.each([
  ["demoted", { accessTier: "viewer", active: true }],
  ["inactive", { accessTier: "admin", active: false }],
  ["deleted", null],
])("settings transactions for a %s administrator", (_state, profile) => {
  it.each(["create", "update", "unchanged save", "publish", "unchanged publish"])(
    "refuses %s after admission without changing settings, media usage or audit records",
    async (operation) => {
      const values = { headline: "NJ PBS", gallery: [] };
      const before = operation === "create" ? null : {
        schemaVersion: 2,
        values,
        version: 2,
        ...(operation === "unchanged publish" ? {
          published: {
            schemaVersion: 2,
            values,
            sourceVersion: 1,
            publishedAt: "2026-08-14T15:00:00.000Z",
          },
        } : {}),
      };
      const settingsRef = db.collection("cmsSettings").doc("site-brand");
      if (before) await settingsRef.set(before);
      const firestore = {
        collection: (name) => db.collection(name),
        runTransaction: async (callback) => {
          // Revoke at the database boundary after the request's admission check.
          const userRef = db.collection("users").doc("admin-1");
          if (profile) await userRef.set(profile);
          else await userRef.delete();
          return db.runTransaction(callback);
        },
      };
      const publishing = operation.includes("publish");
      const handler = (publishing
        ? createCmsPublishSettingsHandler
        : createCmsSaveSettingsHandler)(handlerDeps({ firestore }));
      const body = {
        id: "site-brand",
        ...(operation === "create" ? { createOnly: true } : { baseVersion: 2 }),
        ...(!publishing ? {
          values: operation === "unchanged save" ? values : {
            ...values,
            headline: "Changed NJ PBS",
          },
        } : {}),
      };

      const res = await call(handler, body);

      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: "You do not have permission to manage settings." });
      const after = await settingsRef.get();
      expect(after.exists).toBe(before !== null);
      expect(after.data()).toEqual(before ?? undefined);
      expect((await settingsRef.collection("mediaUsage").get()).empty).toBe(true);
      expect(await docsIn("cmsVersionHistory")).toEqual([]);
      expect(await docsIn("admin_logs")).toEqual([]);
    },
  );
});

describe("cmsSaveSettings", () => {
  it("creates a current settings document, working usage, full revision, and compact audit atomically", async () => {
    const handler = createCmsSaveSettingsHandler(handlerDeps());

    const res = await call(handler, {
      id: "site-brand",
      values: { headline: "NJ PBS", gallery: [] },
      createOnly: true,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      changed: true,
      id: "site-brand",
      settings: {
        schemaVersion: 2,
        values: { headline: "NJ PBS", gallery: [] },
        version: 1,
      },
    });
    expect((await db.collection("cmsSettings").doc("site-brand").get()).data())
      .toEqual(res.body.settings);
    expect((await db.doc("cmsSettings/site-brand/mediaUsage/working").get()).data())
      .toEqual({
        state: "working",
        sourceVersion: 1,
        assetIds: [],
        occurrenceCount: 0,
      });
    const audits = await docsIn("admin_logs");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorUid: "admin-1",
      action: "cms.settings.save",
      target: "cmsSettings/site-brand",
      before: null,
      after: {
        schemaVersion: 2,
        version: 1,
        publishedSourceVersion: null,
      },
    });
    expect(audits[0].after.valuesSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(audits[0].after).not.toHaveProperty("values");
    const revisions = await docsIn("cmsVersionHistory");
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({
      collection: "cmsSettings",
      documentId: "site-brand",
      action: "create",
      before: null,
      after: res.body.settings,
      userId: "admin-1",
    });
  });

  it("preserves the detached published snapshot and advances only the working version", async () => {
    const published = {
      schemaVersion: 2,
      values: { headline: "Published NJ PBS", gallery: [] },
      sourceVersion: 1,
      publishedAt: "2026-08-14T14:00:00.000Z",
    };
    await db.collection("cmsSettings").doc("site-brand").set({
      schemaVersion: 2,
      values: { headline: "Published NJ PBS", gallery: [] },
      version: 2,
      published,
    });
    const handler = createCmsSaveSettingsHandler(handlerDeps());

    const res = await call(handler, {
      id: "site-brand",
      values: { headline: "Working NJ PBS", gallery: [] },
      baseVersion: 2,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.settings).toEqual({
      schemaVersion: 2,
      values: { headline: "Working NJ PBS", gallery: [] },
      version: 3,
      published,
    });
    const revisions = await docsIn("cmsVersionHistory");
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({
      collection: "cmsSettings",
      documentId: "site-brand",
      action: "update",
      before: {
        schemaVersion: 2,
        values: { headline: "Published NJ PBS", gallery: [] },
        version: 2,
        published,
      },
      after: res.body.settings,
    });
  });

  it("rejects historical working schema writes and stale versions", async () => {
    await db.collection("cmsSettings").doc("site-brand").set({
      schemaVersion: 1,
      values: { headline: "Legacy NJ PBS" },
      version: 4,
    });
    const handler = createCmsSaveSettingsHandler(handlerDeps());

    const historical = await call(handler, {
      id: "site-brand",
      values: { headline: "Still legacy" },
      baseVersion: 4,
    });
    expect(historical.statusCode).toBe(409);
    expect(historical.body.error).toMatch(/migration/i);

    await db.collection("cmsSettings").doc("site-brand").set({
      schemaVersion: 2,
      values: { headline: "NJ PBS", gallery: [] },
      version: 5,
    });
    const stale = await call(handler, {
      id: "site-brand",
      values: { headline: "Changed", gallery: [] },
      baseVersion: 4,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.error).toMatch(/changed since/i);
  });

  it("returns changed false with no usage, settings, or audit write for identical values", async () => {
    const stored = {
      schemaVersion: 2,
      values: { headline: "NJ PBS", gallery: [] },
      version: 7,
    };
    const harness = noWriteHarness(stored);
    const prepareMediaUsageWriteFn = vi.fn();
    const adminLogEntryFn = vi.fn();
    const versionHistoryEntryFn = vi.fn();
    const handler = createCmsSaveSettingsHandler(handlerDeps({
      firestore: harness.firestore,
      prepareMediaUsageWriteFn,
      adminLogEntryFn,
      versionHistoryEntryFn,
    }));

    const res = await call(handler, {
      id: "site-brand",
      values: { headline: "NJ PBS", gallery: [] },
      baseVersion: 7,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ changed: false, settings: stored });
    expect(prepareMediaUsageWriteFn).not.toHaveBeenCalled();
    expect(adminLogEntryFn).not.toHaveBeenCalled();
    expect(versionHistoryEntryFn).not.toHaveBeenCalled();
    expect(harness.transaction.set).not.toHaveBeenCalled();
  });

  it("checks the complete document size before preparing any write", async () => {
    const harness = noWriteHarness(undefined);
    const prepareMediaUsageWriteFn = vi.fn();
    const handler = createCmsSaveSettingsHandler(handlerDeps({
      firestore: harness.firestore,
      prepareMediaUsageWriteFn,
      firestoreDocumentBytesFn: () => 1_000_000,
    }));

    const res = await call(handler, {
      id: "site-brand",
      values: { headline: "NJ PBS", gallery: [] },
      createOnly: true,
    });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/too large/i);
    expect(prepareMediaUsageWriteFn).not.toHaveBeenCalled();
    expect(harness.transaction.set).not.toHaveBeenCalled();
  });

  it("checks the full version-history row before preparing any write", async () => {
    const harness = noWriteHarness(undefined);
    const prepareMediaUsageWriteFn = vi.fn();
    const handler = createCmsSaveSettingsHandler(handlerDeps({
      firestore: harness.firestore,
      prepareMediaUsageWriteFn,
      firestoreDocumentBytesFn: (_document, path) =>
        path.startsWith("cmsVersionHistory/") ? 1_000_000 : 100,
    }));

    const res = await call(handler, {
      id: "site-brand",
      values: { headline: "NJ PBS", gallery: [] },
      createOnly: true,
    });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/revision is too large/i);
    expect(prepareMediaUsageWriteFn).not.toHaveBeenCalled();
    expect(harness.transaction.set).not.toHaveBeenCalled();
  });
});

describe("cmsPublishSettings", () => {
  it("limits the deployed publish path to the public homepage banner", async () => {
    const harness = noWriteHarness({
      schemaVersion: 2,
      values: { headline: "NJ PBS", gallery: [] },
      version: 1,
    });
    const handler = createCmsPublishSettingsHandler(handlerDeps({
      firestore: harness.firestore,
      publishableSettingsIds: new Set(["public-homepage-banner"]),
    }));

    const res = await call(handler, { id: "site-brand", baseVersion: 1 });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/cannot be published/i);
    expect(harness.transaction.get).not.toHaveBeenCalled();
    expect(harness.transaction.set).not.toHaveBeenCalled();
  });

  it("refuses a non-public setting without a snapshot, published usage, or audit", async () => {
    const asset = activeSeedAsset();
    const before = {
      schemaVersion: 2,
      values: {
        headline: "NJ PBS",
        hero: "asset-one",
        gallery: ["asset-one"],
      },
      version: 1,
    };
    await Promise.all([
      db.collection("media_assets").doc("asset-one").set(asset),
      db.collection("media_assets_public").doc("asset-one").set(mediaProjection(asset)),
      db.collection("cmsSettings").doc("site-brand").set(before),
    ]);
    const handler = createCmsPublishSettingsHandler(handlerDeps());

    const res = await call(handler, { id: "site-brand", baseVersion: 1 });

    expect(res.statusCode).toBe(409);
    expect(res.body.error).toBe(RETIRED_BUILD_REFUSAL);
    expect((await db.collection("cmsSettings").doc("site-brand").get()).data()).toEqual(before);
    expect((await db.doc("cmsSettings/site-brand/mediaUsage/published").get()).exists).toBe(false);
    expect(await docsIn("admin_logs")).toHaveLength(0);
    expect(await docsIn("cmsVersionHistory")).toHaveLength(0);
  });

  it("returns changed false with zero writes for the current detached snapshot", async () => {
    const stored = {
      schemaVersion: 2,
      values: { headline: "NJ PBS", gallery: [] },
      version: 2,
      published: {
        schemaVersion: 2,
        values: { headline: "NJ PBS", gallery: [] },
        sourceVersion: 1,
        publishedAt: "2026-08-14T15:00:00.000Z",
      },
    };
    const harness = noWriteHarness(stored);
    const prepareMediaUsageWriteFn = vi.fn();
    const adminLogEntryFn = vi.fn();
    const versionHistoryEntryFn = vi.fn();
    const handler = createCmsPublishSettingsHandler(handlerDeps({
      firestore: harness.firestore,
      prepareMediaUsageWriteFn,
      adminLogEntryFn,
      versionHistoryEntryFn,
    }));

    const res = await call(handler, { id: "site-brand", baseVersion: 2 });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ changed: false, settings: stored });
    expect(prepareMediaUsageWriteFn).not.toHaveBeenCalled();
    expect(adminLogEntryFn).not.toHaveBeenCalled();
    expect(versionHistoryEntryFn).not.toHaveBeenCalled();
    expect(harness.transaction.set).not.toHaveBeenCalled();
  });

  it("rejects publication of an older working schema", async () => {
    const handler = createCmsPublishSettingsHandler(handlerDeps());
    await db.collection("cmsSettings").doc("site-brand").set({
      schemaVersion: 1,
      values: { headline: "Legacy NJ PBS" },
      version: 3,
    });

    const historical = await call(handler, { id: "site-brand", baseVersion: 3 });
    expect(historical.statusCode).toBe(409);
    expect(historical.body.error).toMatch(/migration/i);
  });
});

describe("site navigation settings", () => {
  beforeEach(async () => {
    // Public settings now require the same exact cloud release and initialized
    // context as their atomic publication queue. Draft-only and private schemas
    // still exercise their original authorization and version contracts.
    await db.doc("system/publicDeployment").set({ schemaVersion: 1, state: "idle", mediaLifecycleReady: true,
      activeGeneration: 1, activeDeploymentId: "fixture-deployment", activeCommitSha: "a".repeat(40),
      lastReservedGeneration: 1, newestEligibleGeneration: 1, newestEligibleBuildBatchId: "fixture-build" });
    await db.doc("system/publicDeployment/contexts/public").set({ schemaVersion: 1, revision: 1 });
    await db.doc("system/cmsPublicationRuntime").set({ schemaVersion: 1, phase: "ready",
      commitSha: "a".repeat(40), serializerId: "node-compute",
      cloud: { phase: "ready", commitSha: "a".repeat(40), serializerId: "cloudflare-publisher" } });
  });

  const PRODUCTION_PUBLISHABLE = new Set(["public-homepage-banner", "site-navigation"]);
  const seed = () => JSON.parse(JSON.stringify(DEFAULT_SITE_NAVIGATION));

  it("publishes a stored v1 CTA draft and upgrades it on its next save without changing its public rules", async () => {
    const ref = db.collection("cmsSettings").doc("story-ctas");
    await ref.set({ schemaVersion: 1, values: { rules: [] }, version: 4 });
    const deps = handlerDeps({ settingsSchemas: undefined, publishableSettingsIds: new Set(["story-ctas"]) });
    const published = await call(createCmsPublishSettingsHandler(deps), { id: "story-ctas", baseVersion: 4, publicationTransport: "public-context-no-build-v1" });
    expect(published.statusCode).toBe(200);
    expect(published.body.settings.published).toMatchObject({ schemaVersion: 1, sourceVersion: 4, values: { rules: [] } });
    const saved = await call(createCmsSaveSettingsHandler(deps), { id: "story-ctas", baseVersion: 5, values: { rules: [] } });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.settings).toEqual({ schemaVersion: 2, version: 6, values: { rules: [] }, published: published.body.settings.published });
  });

  it("upgrades a v1 draft without changing its publication and rejects old-client omission of browsing", async () => {
    const values = seed();
    const published = { schemaVersion: 1, values, sourceVersion: 3, publishedAt: "2026-09-25T14:00:00.000Z" };
    const ref = db.collection("cmsSettings").doc("site-navigation");
    await ref.set({ schemaVersion: 1, values, version: 4, published });
    const save = createCmsSaveSettingsHandler(handlerDeps({ settingsSchemas: undefined }));
    const arranged = { ...values, postsBrowse: { groups: [{ id: "schools", label: "Schools", icon: "heart", terms: [{ filter: "category", value: "Education" }] }] } };
    const upgraded = await call(save, { id: "site-navigation", values: arranged, baseVersion: 4 });
    expect(upgraded.statusCode).toBe(200);
    expect(upgraded.body.settings).toEqual({ schemaVersion: 2, values: arranged, version: 5, published });
    const stale = await call(save, { id: "site-navigation", values: arranged, baseVersion: 4 });
    expect(stale.statusCode).toBe(409);
    const omitted = await call(save, { id: "site-navigation", values, baseVersion: 5 });
    expect(omitted.statusCode).toBe(409);
    expect(omitted.body.error).toMatch(/Posts browsing/);
    expect((await ref.get()).data()).toEqual(upgraded.body.settings);

    const archiveLayout = { sections: ["posts", "browse"], columns: 2 };
    const withLayout = { ...arranged, postsBrowse: { ...arranged.postsBrowse, archiveLayout } };
    const savedLayout = await call(save, { id: "site-navigation", values: withLayout, baseVersion: 5 });
    expect(savedLayout.statusCode).toBe(200);
    expect(savedLayout.body.settings.values.postsBrowse.archiveLayout).toEqual(archiveLayout);
    const oldClient = await call(save, { id: "site-navigation", values: arranged, baseVersion: 6 });
    expect(oldClient.statusCode).toBe(409);
    expect(oldClient.body.error).toMatch(/Posts browsing/);
    expect((await ref.get()).data()).toEqual(savedLayout.body.settings);
  });

  it("saves a draft, publishes it through the production path, and audits each change", async () => {
    const save = createCmsSaveSettingsHandler(handlerDeps({ settingsSchemas: undefined }));
    const publish = createCmsPublishSettingsHandler(handlerDeps({
      settingsSchemas: undefined,
      publishableSettingsIds: PRODUCTION_PUBLISHABLE,
    }));

    const created = await call(save, { id: "site-navigation", values: seed(), createOnly: true });
    expect(created.statusCode).toBe(200);
    expect(created.body.settings).toMatchObject({ schemaVersion: 2, version: 1 });

    const values = seed();
    const about = values.footer.find(({ id }) => id === "about");
    const contact = about.links.find(({ id }) => id === "contact");
    about.links = about.links.filter(({ id }) => id !== "contact");
    values.footer[0].links.unshift({ ...contact, label: "Contact us" });
    const changed = await call(save, { id: "site-navigation", values, baseVersion: 1 });
    expect(changed.statusCode).toBe(200);
    expect(changed.body).toMatchObject({ changed: true, settings: { version: 2 } });

    const unchanged = await call(save, { id: "site-navigation", values, baseVersion: 2 });
    expect(unchanged.body).toMatchObject({ changed: false });

    const published = await call(publish, { id: "site-navigation", baseVersion: 2, publicationTransport: "public-context-no-build-v1" });
    expect(published.statusCode).toBe(200);
    expect(published.body.settings.published).toEqual({
      schemaVersion: 2,
      values,
      sourceVersion: 2,
      publishedAt: "2026-08-14T15:00:00.000Z",
    });

    const audits = (await docsIn("admin_logs"))
      .map(({ action, target }) => [action, target])
      .sort();
    expect(audits).toEqual([
      ["cms.settings.publish", "cmsSettings/site-navigation"],
      ["cms.settings.save", "cmsSettings/site-navigation"],
      ["cms.settings.save", "cmsSettings/site-navigation"],
    ]);
  });

  it.each([false, true])("lets staff correct duplicate stored headings (published: %s)", async (withPublished) => {
    const values = seed();
    values.footer[1].heading = "  WATCH  ";
    const stored = { schemaVersion: 1, values, version: 4 };
    if (withPublished) {
      stored.published = {
        schemaVersion: 1, values, sourceVersion: 4,
        publishedAt: "2026-09-25T14:00:00.000Z",
      };
    }
    const ref = db.collection("cmsSettings").doc("site-navigation");
    await ref.set(stored);
    const deps = handlerDeps({ settingsSchemas: undefined });
    const read = await call(createCmsGetSettingsHandler(deps), { id: "site-navigation" });
    expect(read.statusCode).toBe(200);
    expect(read.body.settings).toEqual(stored);

    const publish = createCmsPublishSettingsHandler(deps);
    const rejected = await call(publish, { id: "site-navigation", baseVersion: 4, publicationTransport: "public-context-no-build-v1" });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body.error).toMatch(/heading must be unique/);
    const save = createCmsSaveSettingsHandler(deps);
    expect((await call(save, { id: "site-navigation", values, baseVersion: 4 })).statusCode).toBe(400);
    expect((await ref.get()).data()).toEqual(stored);
    expect(await docsIn("admin_logs")).toEqual([]);

    const corrected = seed();
    const stale = await call(save, { id: "site-navigation", values: corrected, baseVersion: 3 });
    expect(stale.statusCode).toBe(409);
    const saved = await call(save, { id: "site-navigation", values: corrected, baseVersion: 4 });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.settings).toEqual({ ...stored, schemaVersion: 2, version: 5, values: corrected });
    expect((await ref.get()).data()).toEqual(saved.body.settings);

    const published = await call(publish, { id: "site-navigation", baseVersion: 5, publicationTransport: "public-context-no-build-v1" });
    expect(published.statusCode).toBe(200);
    expect(published.body.settings.published).toMatchObject({ sourceVersion: 5, values: corrected });
    const history = await docsIn("cmsVersionHistory");
    expect(history).toHaveLength(2);
    expect((await docsIn("admin_logs")).map(({ action }) => action).sort())
      .toEqual(["cms.settings.publish", "cms.settings.save"]);
  });

  it.each(["values", "published"])("keeps unsafe stored %s blocked even with duplicate headings", async (location) => {
    const values = seed();
    values.footer[1].heading = "watch";
    values.footer[1].links[0].target = { type: "href", href: "javascript:alert(1)" };
    const stored = {
      schemaVersion: 1, version: 4,
      values: location === "values" ? values : seed(),
      ...(location === "published" ? { published: {
        schemaVersion: 1, values, sourceVersion: 3, publishedAt: "2026-09-25T14:00:00.000Z",
      } } : {}),
    };
    const ref = db.collection("cmsSettings").doc("site-navigation");
    await ref.set(stored);
    const deps = handlerDeps({ settingsSchemas: undefined });
    expect((await call(createCmsGetSettingsHandler(deps), { id: "site-navigation" })).statusCode).toBe(409);
    expect((await call(createCmsSaveSettingsHandler(deps), {
      id: "site-navigation", values: seed(), baseVersion: 4,
    })).statusCode).toBe(409);
    expect((await ref.get()).data()).toEqual(stored);
    expect(await docsIn("admin_logs")).toEqual([]);
  });

  it("normalizes stale internal new-tab flags on create and on an otherwise unchanged save", async () => {
    const save = createCmsSaveSettingsHandler(handlerDeps({ settingsSchemas: undefined }));
    const values = seed();
    values.header[0].external = true;
    values.footer[0].links[0].external = true;
    const created = await call(save, { id: "site-navigation", values, createOnly: true });
    expect(created.statusCode).toBe(200);
    const ref = db.collection("cmsSettings").doc("site-navigation");
    const normalized = (await ref.get()).data().values;
    expect(normalized.header[0].external).toBe(false);
    expect(normalized.footer[0].links[0].external).toBe(false);
    expect(normalized.header[1].external).toBe(true);

    await ref.set({ schemaVersion: 1, values, version: 2 });
    const saved = await call(save, { id: "site-navigation", values: normalized, baseVersion: 2 });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toMatchObject({ changed: true, settings: { version: 3, values: normalized } });
    expect((await ref.get()).data().values).toEqual(normalized);
    const unchanged = await call(save, { id: "site-navigation", values, baseVersion: 3 });
    expect(unchanged.body.changed).toBe(false);
  });

  it("rejects a draft that removes or retargets the contact link with no write", async () => {
    const save = createCmsSaveSettingsHandler(handlerDeps({ settingsSchemas: undefined }));
    const removed = seed();
    const about = removed.footer.find(({ id }) => id === "about");
    about.links = about.links.filter(({ id }) => id !== "contact");
    const retargeted = seed();
    retargeted.footer.find(({ id }) => id === "about").links
      .find(({ id }) => id === "contact").target = { type: "href", href: "https://example.org/" };
    const unsafe = seed();
    unsafe.header[0].target = { type: "href", href: "javascript:alert(1)" };

    for (const [values, message] of [
      [removed, /must keep the contact link/],
      [retargeted, /cannot change its target/],
      [unsafe, /safe link/],
    ]) {
      const res = await call(save, { id: "site-navigation", values, createOnly: true });
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(message);
    }
    expect(await docsIn("cmsSettings")).toEqual([]);
    expect(await docsIn("admin_logs")).toEqual([]);
  });

  it("refuses navigation saves and publishes without settings.manage", async () => {
    const deps = handlerDeps({
      settingsSchemas: undefined,
      requirePrincipalFn: async () => actor([{ role: "editor" }]),
      publishableSettingsIds: PRODUCTION_PUBLISHABLE,
    });
    const saved = await call(createCmsSaveSettingsHandler(deps), {
      id: "site-navigation",
      values: seed(),
      createOnly: true,
    });
    const published = await call(createCmsPublishSettingsHandler(deps), {
      id: "site-navigation",
      publicationTransport: "public-context-no-build-v1",
      baseVersion: 1,
    });
    expect(saved.statusCode).toBe(403);
    expect(published.statusCode).toBe(403);
    expect(await docsIn("cmsSettings")).toEqual([]);
  });
});

it("serves settings receipt and Publish CORS headers from the exported endpoints", async () => {
  const host = process.env.FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5001";
  if (!/^127\.0\.0\.1:\d+$/.test(host)) throw new Error("Use the local Functions emulator");
  const endpoint = `http://${host}/${PROJECT}/us-central1`;
  // Real emulator Auth refuses the token before any stored-setting access.
  for (const name of ["cmsGetNewsroomBanner", "cmsGetSettings", "cmsSaveSettings", "cmsPublishSettings"]) {
    const response = await fetch(`${endpoint}/${name}`, {
      method: "POST", headers: { authorization: "Bearer invalid-token", "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status, name).toBe(401);
    expect(response.headers.get("x-njpbs-cms-settings-contract"), name).toBe("newsroom-milestone-v1");
  }
  const origin = "http://127.0.0.1:5173";
  const preflight = await fetch(`${endpoint}/cmsPublishSettings`, {
    method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
});

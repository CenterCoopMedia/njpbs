import { clearEmulatorFirestore } from "../helpers/emulator-firestore.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import admin from "../helpers/firebase-admin.js";
import auth from "../../functions/lib/auth.js";
import preview from "../../functions/preview.js";
import revisions from "../../functions/revisions.js";
import targetContract from "../../functions/lib/preview-target.js";

const PROJECT = "demo-njpbs";
const HOST = process.env.FIRESTORE_EMULATOR_HOST;
const NOW = Date.parse("2026-10-08T12:00:00Z");
const rendererSha = "a".repeat(40);
const targets = [
  { collection: "cmsPages", pageId: `page-${"a".repeat(32)}` },
  { collection: "cmsPosts", pageId: "preview-post" },
];
let db;

function draft(target, overrides = {}) {
  return {
    title: "Saved version seven", description: "Preview fixture", version: 7,
    template: "genericPage", status: "draft", section: "news", createdBy: "writer",
    slug: "preview-fixture", blocks: [{ id: "divider", type: "divider", order: 0, visible: true, data: {} }],
    ...(target.collection === "cmsPosts" ? {
      type: "post", previousSlugs: [], locale: "en", tags: [],
      credits: [{ kind: "custom", name: "Fixture author" }],
    } : {}),
    ...overrides,
  };
}

function deps() {
  return {
    firestore: db, getTransport: () => "serializer", serializerReady: true,
    getRendererSha: () => rendererSha, now: () => NOW,
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  };
}

async function request(handler, uid, body) {
  const response = {
    statusCode: null, body: null, headersSent: false,
    set() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; this.headersSent = true; return this; },
  };
  await handler({ method: "POST", headers: { authorization: `Bearer ${uid}` }, body }, response);
  return response;
}

const accept = (uid, target) => request(preview.createCmsPreviewHandler(deps()), uid,
  { ...target, sourceVersion: 7 });
const status = (uid, body) => request(preview.createCmsPreviewStatusHandler(deps()), uid, body);
const revision = (uid, target) => request(revisions.createCmsGetRevisionHandler(deps()), uid,
  { collection: target.collection, id: target.pageId, revisionId: "saved-seven" });

async function accepted(target, uid = "admin") {
  const response = await accept(uid, target);
  expect(response.statusCode).toBe(202);
  return response.body.queueId;
}

function statusRequests(queueId) {
  return [{ queueId }, { queueId, waitMs: 5000, observedStatus: "pending" }];
}

beforeAll(() => {
  if (!/^127\.0\.0\.1:\d+$/.test(HOST ?? "")) throw new Error("A local Firestore emulator is required");
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  db = admin.firestore();
});

beforeEach(async () => {
  await clearEmulatorFirestore(`http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  auth.resetAuthTokenCache();
  // Only the external token verifier is replaced. The handlers load real user
  // documents, resolve principals and authorize stored content in the emulator.
  vi.spyOn(admin.auth(), "verifyIdToken").mockImplementation(async uid => ({
    uid, email: `${uid}@example.test`, email_verified: true,
  }));
  const batch = db.batch();
  batch.set(db.doc("system/staffAccessActivation"), { schema: 1, state: "active", cleanScan: true });
  batch.set(db.doc("users/admin"), { active: true, accessTier: "admin" });
  batch.set(db.doc("users/super-admin"), { active: true, accessTier: "owner" });
  batch.set(db.doc("users/site-editor"), { active: true, accessTier: "publisher" });
  batch.set(db.doc("users/inactive"), { active: false, accessTier: "admin" });
  batch.set(db.doc("users/viewer"), { active: true, accessTier: "viewer" });
  for (const section of ["news", "watch"]) {
    batch.set(db.doc(`sections/${section}`), { label: section });
    batch.set(db.doc(`users/${section}-editor`), { active: true, accessTier: "publisher" });
  }
  batch.set(db.doc("users/writer"), { active: true, accessTier: "contributor" });
  for (const target of targets) batch.set(db.doc(`${target.collection}/${target.pageId}`), draft(target));
  await batch.commit();
  const users = await db.collection("users").get();
  await Promise.all(users.docs.map(row => row.ref.update({ email: `${row.id}@example.test` })));
});

// A stored profile with an inactive access level gets the access-level refusal;
// an account without a profile gets the staff-account refusal.
const refusalFor = (state) => ["inactive", "deactivated"].includes(state)
  ? "An active, verified staff access level is required"
  : "An active, verified staff account is required";
afterEach(() => { vi.restoreAllMocks(); auth.resetAuthTokenCache(); });
afterAll(async () => { await Promise.all(admin.apps.map(app => app.delete())); });

describe.each(["program", "event"])("saved %s preview through stored principals", kind => {
  it.each(["writer", "news-editor", "site-editor", "admin", "super-admin", "watch-editor"])(
    "admits active staff from any area for %s", async uid => {
      const target = { collection: "cmsPosts", pageId: `${kind}-one` };
      const stored = draft(target, { type: kind, description: { type: "doc", content: [
        { type: "paragraph", content: [{ type: "text", text: "Saved structured details" }] },
      ] }, startsAt: "2026-10-13T18:00:00.000Z" });
      await db.doc(`cmsPosts/${target.pageId}`).set(stored);
      const response = await accept(uid, target);
      expect(response.statusCode).toBe(202);
      {
        const queue = (await db.doc(`cmsPreviewQueue/${response.body.queueId}`).get()).data();
        expect(queue).toMatchObject({ collection: "cmsPosts", pageId: target.pageId, sourceVersion: 7,
          pagePath: `/${kind}s/preview-fixture/`, requestedBy: uid });
      }
      expect((await db.doc(`cmsPosts/${target.pageId}`).get()).data()).toEqual(stored);
    },
  );
});

describe.each(targets)("preview authorization through stored principals: $collection", target => {
  it("gives a Writer's preview the 24-hour lifetime and records it on the head", async () => {
    const response = await accept("writer", target);
    expect(response.statusCode).toBe(202);
    const queue = (await db.doc(`cmsPreviewQueue/${response.body.queueId}`).get()).data();
    expect(queue).toMatchObject({ requestedBy: "writer", sourceVersion: 7, status: "pending" });
    expect(queue.expiresAt.toMillis()).toBe(NOW + 24 * 60 * 60 * 1000);
    const contentKey = targetContract.previewContentKey(target.collection, target.pageId);
    const head = (await db.doc(`cmsPreviewHeads/${contentKey}`).get()).data();
    expect(head).toEqual({ ...target, exactQueueId: response.body.queueId });
  });

  it.each(["admin", "news-editor", "writer", "watch-editor", "viewer"])("accepts a readable record for the active %s", async uid => {
    const queueId = await accepted(target, uid);
    expect(await status(uid, { queueId })).toMatchObject({ statusCode: 200, body: { queueId, status: "pending" } });
  });

  it.each(["inactive", "nonstaff"])("denies %s at request and every status boundary", async uid => {
    const queueId = await accepted(target);
    const refused = await accept(uid, target);
    expect(refused).toMatchObject({ statusCode: 403, body: { error: refusalFor(uid) } });
    for (const body of statusRequests(queueId)) {
      expect(await status(uid, body)).toMatchObject({ statusCode: 403, body: refused.body });
    }
    expect((await db.collection("cmsPreviewQueue").get()).size).toBe(1);
    expect((await db.collection("admin_logs").get()).size).toBe(1);
  });

  it.each(["deactivated", "unregistered"])("refuses the same bearer token after the account is %s", async state => {
    const queueId = await accepted(target, "news-editor");
    expect((await status("news-editor", { queueId })).statusCode).toBe(200);
    if (state === "deactivated") await db.doc("users/news-editor").update({ active: false });
    else await db.doc("users/news-editor").delete();
    expect((await accept("news-editor", target)).statusCode).toBe(403);
    for (const body of statusRequests(queueId)) {
      const response = await status("news-editor", body);
      expect(response.statusCode).toBe(403);
      expect(response.body).toEqual({ error: refusalFor(state) });
    }
    expect((await db.collection("cmsPreviewQueue").get()).size).toBe(1);
  });

  it("hides an accepted job when its current record is missing", async () => {
    const queueId = await accepted(target);
    expect((await status("admin", { queueId })).statusCode).toBe(200);
    await db.doc(`${target.collection}/${target.pageId}`).delete();
    for (const body of [{ queueId }, { queueId, waitMs: 5000, observedStatus: "pending" }, { queueId: "missingjob" }]) {
      const response = await status("admin", body);
      expect(response.statusCode).toBe(404);
      expect(response.body).toEqual({ error: "Preview request not found" });
    }
  });

  it.each(["deactivated", "unregistered"])("rechecks an account %s during a real status wait", async state => {
    const queueId = await accepted(target, "news-editor");
    const queueRef = db.doc(`cmsPreviewQueue/${queueId}`);
    let observedInitial;
    const listening = new Promise(resolve => { observedInitial = resolve; });
    // Observe the SDK stream only to synchronize the account change. The real
    // Firestore listener and the default principal loader remain in use.
    const prototype = Object.getPrototypeOf(queueRef);
    const subscribe = prototype.onSnapshot;
    vi.spyOn(prototype, "onSnapshot").mockImplementation(function (next, ...rest) {
      return subscribe.call(this, snapshot => { next(snapshot); observedInitial(); }, ...rest);
    });
    const pending = status("news-editor", { queueId, waitMs: 5000, observedStatus: "pending" });
    await listening;
    if (state === "deactivated") await db.doc("users/news-editor").update({ active: false });
    else await db.doc("users/news-editor").delete();
    await queueRef.update({ status: "ready", previewUrl: `https://preview.example.test/p/${queueId}/` });
    const response = await pending;
    expect(response.statusCode).toBe(403);
    expect(response.body).toEqual({ error: refusalFor(state) });
  });

  // Jules's October 17 preview rule is separate from revision-history access.
  it.each(["history", "accepted job"])("shares an older preview across areas while preserving history access: %s", async source => {
    let queueId;
    if (source === "accepted job") queueId = await accepted(target, "news-editor");
    await db.doc("cmsVersionHistory/saved-seven").set({
      collection: target.collection, documentId: target.pageId, after: draft(target),
      at: new Date(NOW).toISOString(),
    });
    await db.doc(`${target.collection}/${target.pageId}`).update({ section: "watch", version: 8 });

    const history = await revision("watch-editor", target);
    expect(history.statusCode).toBe(200);
    expect(history.body.revision.after).toMatchObject({ section: "news", version: 7 });
    const current = await accept("watch-editor", target);
    expect(current.statusCode).toBe(202);
    if (queueId) expect(current.body.queueId).toBe(queueId);
    queueId = current.body.queueId;
    const snapshot = (await db.doc(`cmsPreviewQueue/${queueId}`).get()).data().snapshot;
    expect(snapshot.version).toBe(7);
    expect(target.collection === "cmsPosts" ? snapshot.published.metadata.title : snapshot.title).toBe("Saved version seven");
    expect((await status("watch-editor", { queueId })).statusCode).toBe(200);

    // Every access level reads the whole site, so history is no longer refused by
    // area; stored scoped grants confer nothing (scope removal: #750).
    expect((await revision("news-editor", target)).statusCode).toBe(200);
    expect((await accept("news-editor", { ...target, section: "news" })).statusCode).toBe(202);
    expect(await status("news-editor", { queueId })).toMatchObject({
      statusCode: 200, body: { queueId, status: "pending" },
    });
    expect((await db.collection("cmsPreviewQueue").get()).size).toBe(1);
  });
});

// Release v2.28.0 sends these bodies and headers from `admin/src/lib/functions.ts`. Its open tabs
// call the Functions of a later release.
describe.each(targets)("the preview requests of the v2.28.0 Admin: $collection", target => {
  const send = (handler, body) => {
    const response = {
      statusCode: null, body: null, headersSent: false,
      set() { return this; },
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; this.headersSent = true; return this; },
    };
    return handler({ method: "POST", body, headers: {
      "content-type": "application/json", authorization: "Bearer writer",
    } }, response).then(() => response);
  };
  const pagePath = target.collection === "cmsPosts" ? "/posts/preview-fixture/" : "/preview-fixture/";

  it("get the answers that the v2.28.0 Functions gave", async () => {
    const requestBody = { ...target, persistent: false, sourceVersion: 7 };
    const first = await send(preview.createCmsPreviewHandler(deps()), requestBody);
    const queueId = first.body.queueId;
    expect(first).toMatchObject({ statusCode: 202 });
    expect(first.body).toEqual({
      success: true, queueId, ...target, sourceVersion: 7, rendererSha, dispatched: false, status: "pending",
      transport: "serializer", pagePath, previewUrl: null,
    });

    const pending = {
      success: true, queueId, status: "pending", ...target, pagePath, sourceVersion: 7, rendererSha,
      transport: "serializer", previewUrl: null, error: null, requestedAt: new Date(NOW).toISOString(),
      completedAt: null, expiresAt: new Date(NOW + 24 * 60 * 60 * 1000).toISOString(),
    };
    expect(await status("writer", { queueId })).toMatchObject({ statusCode: 200, body: pending });

    const previewUrl = `https://preview.njpbs.org/p/${queueId}/`;
    await db.doc(`cmsPreviewQueue/${queueId}`).update({ status: "ready", previewUrl,
      completedAt: admin.firestore.Timestamp.fromMillis(NOW) });
    const ready = { ...pending, status: "ready", previewUrl, completedAt: new Date(NOW).toISOString() };
    const waited = await send(preview.createCmsPreviewStatusHandler(deps()),
      { queueId, waitMs: 5000, observedStatus: "pending" });
    expect(waited.statusCode).toBe(200);
    expect(waited.body).toEqual(ready);

    // v2.28.0 also sent `retryAfterMs: 0` here. Its Admin names the field in a type and never reads it.
    const again = await send(preview.createCmsPreviewHandler(deps()), requestBody);
    expect(again.statusCode).toBe(202);
    const { retryAfterMs: _, ...reused } = again.body;
    expect(reused).toEqual({ ...ready, dispatched: false, reused: true });
  });
});

describe("an open editor's request for a warm renderer", () => {
  async function wake(uid) {
    const headers = {};
    const response = {
      statusCode: null, body: null, headersSent: false,
      set(name, value) { headers[name] = value; return this; },
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; this.headersSent = true; return this; },
    };
    await preview.createCmsPreviewStatusHandler(deps())(
      { method: "POST", headers: { authorization: `Bearer ${uid}` }, body: { wake: true } }, response);
    return { statusCode: response.statusCode, body: response.body, headers };
  }
  const runtime = (fields) => db.doc("system/cmsPreviewRuntime").set({
    schemaVersion: 1, phase: "ready", rendererSha, serializerId: "cloud-preview", ...fields,
  });

  it("names the ready renderer for signed-in staff and queues nothing", async () => {
    await runtime();
    expect(await wake("writer")).toEqual({
      statusCode: 202, body: { success: true, waking: true }, headers: { "x-njpbs-preview-wake": rendererSha },
    });
    expect((await db.collection("cmsPreviewQueue").get()).size).toBe(0);
  });
  it("names the selected renderer of a retained pair", async () => {
    await db.doc("system/cmsPreviewRuntime").set({
      schemaVersion: 2, phase: "ready", epoch: 1, selectedPairId: "preview-new", recoveryPairId: "preview-old",
      rendererSha, serializerId: "preview-new",
    });
    expect((await wake("writer")).headers).toEqual({
      "x-njpbs-preview-wake": rendererSha, "x-njpbs-preview-pair": "preview-new",
    });
  });
  it.each(["inactive", "unknown"])("refuses %s without a wake", async (uid) => {
    await runtime();
    const refused = await wake(uid);
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    expect(refused.headers).toEqual({});
  });
  it("sends no wake while the renderer is updating or absent, or spending is stopped", async () => {
    const quiet = { statusCode: 200, body: { success: true, waking: false }, headers: {} };
    expect(await wake("writer")).toEqual(quiet);
    await runtime({ phase: "paused" });
    expect(await wake("writer")).toEqual(quiet);
    await runtime({ schemaVersion: 2 });
    expect(await wake("writer")).toEqual(quiet);
    await runtime();
    await db.doc("system/billing").set({ disabled: true });
    const stopped = await wake("writer");
    expect(stopped.statusCode).toBeGreaterThanOrEqual(400);
    expect(stopped.headers).toEqual({});
  });
});

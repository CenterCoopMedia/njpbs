import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import adminPkg from "../helpers/firebase-admin.js";
import restoreRevision from "../../functions/restore-revision.js";
import revisions from "../../functions/revisions.js";
import save from "../../functions/save.js";

const PROJECT = "demo-njpbs";
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const person = (uid) => () => ({ uid, email: `${uid}@example.com`, principal: { id: uid, grants: [{ role: "editor" }] } });
const divider = (id) => ({ id, type: "divider", order: 0, visible: true, data: {} });

let db;
// Each write gets its own time, as in production.
let clock;
const now = () => new Date(Date.UTC(2026, 11, 24, 12, 0, clock++)).toISOString();

async function call(handler, body) {
  const res = { statusCode: null, body: null, headersSent: false };
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (payload) => ((res.body = payload), (res.headersSent = true), res);
  await handler({ method: "POST", body, headers: {}, ip: "203.0.113.21" }, res);
  return res;
}
const target = { collection: "cmsPages", id: "about" };
const saveAs = (uid, title, baseVersion, deps = {}) =>
  call(save.createCmsSaveHandler({ firestore: db, requirePrincipalFn: person(uid), now, ...deps }), {
    ...target, ...(baseVersion === null ? { createOnly: true } : { baseVersion }),
    document: { title, template: "programLanding", status: "draft", blocks: [divider(`block-${title}`)] },
  });
const restoreAs = (uid, revisionId, baseVersion, deps = {}) =>
  call(restoreRevision.createCmsRestoreRevisionHandler({ firestore: db, requirePrincipalFn: person(uid), now, ...deps }),
    { ...target, revisionId, baseVersion });
const list = async () => (await call(revisions.createCmsListRevisionsHandler({ firestore: db, requirePrincipalFn: person("reader") }), target)).body.entries;
const detail = async (revisionId) =>
  (await call(revisions.createCmsGetRevisionHandler({ firestore: db, requirePrincipalFn: person("reader") }), { ...target, revisionId })).body.revision;
const stored = async () => (await db.doc("cmsPages/about").get()).data();

/** Every version that a person was told is saved is in the history, whole, once. */
async function expectNothingLost(titles) {
  const entries = await list();
  expect(entries.map(({ version }) => version)).toEqual(titles.map((_, index) => titles.length - index));
  const saved = await Promise.all(entries.map(({ id }) => detail(id)));
  expect(saved.map(({ after }) => after.title).reverse()).toEqual(titles);
  for (const { after } of saved) expect(after.blocks).toHaveLength(1);
  expect((await stored()).title).toBe(titles.at(-1));
  expect((await stored()).version).toBe(titles.length);
}

describe("two people on one Page while one restores an earlier version", () => {
  let first;
  beforeAll(() => {
    if (!adminPkg.apps.length) adminPkg.initializeApp({ projectId: PROJECT });
    db = isolatedFirestore("restore-two-editors.test.js");
  });
  beforeEach(async () => {
    clock = 0;
    await clearEmulatorFirestore(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" }, db);
    // Ann has a name in Boardwalk. Ben has only an address.
    await db.doc("users/ann").set({ displayName: "Ann Reyes", email: "ann@example.com" });
    await db.doc("users/ben").set({ displayName: " ", email: "ben@example.com" });
    const created = await saveAs("ann", "one", null);
    expect(created.body).toMatchObject({ success: true });
    expect((await saveAs("ann", "two", 1)).statusCode).toBe(200);
    first = (await list()).find(({ version }) => version === 1).id;
  });

  it("restore, then the save of the person who opened the Page before it", async () => {
    expect((await restoreAs("ann", first, 2)).statusCode).toBe(200);
    const late = await saveAs("ben", "ben", 2);
    expect(late.statusCode).toBe(409);
    // Ben is told who did what.
    expect(late.body).toMatchObject({ versionConflict: true, currentChange: { kind: "restored", by: "Ann Reyes", byId: "ann", restoredVersion: 1 } });
    expect((await list())[0]).toMatchObject({ action: "restore", actorEmail: "ann@example.com", restoredVersion: 1 });
    await expectNothingLost(["one", "two", "one"]);
    // Ben reads the current version and saves over it on purpose.
    expect((await saveAs("ben", "ben", 3)).statusCode).toBe(200);
    await expectNothingLost(["one", "two", "one", "ben"]);
  });

  it("save, then the restore of the person who opened the Page before it", async () => {
    expect((await saveAs("ben", "ben", 2)).statusCode).toBe(200);
    const late = await restoreAs("ann", first, 2);
    expect(late.statusCode).toBe(409);
    expect(late.body).toMatchObject({ versionConflict: true, currentChange: { kind: "saved", by: "ben@example.com" } });
    await expectNothingLost(["one", "two", "ben"]);
    expect((await restoreAs("ann", first, 3)).statusCode).toBe(200);
    await expectNothingLost(["one", "two", "ben", "one"]);
  });

  it.each(["restore", "save"])("both at once, with the %s first in its transaction", async (leader) => {
    let other;
    const follow = leader === "restore" ? () => saveAs("ben", "ben", 2) : () => restoreAs("ann", first, 2);
    const currentPrincipalFn = async (_req, actor) => {
      other ??= follow();
      return actor.principal;
    };
    const led = leader === "restore"
      ? await restoreAs("ann", first, 2, { currentPrincipalFn })
      : await saveAs("ben", "ben", 2, { currentPrincipalFn });
    const followed = await other;
    // One of the two wins, and the other is told so.
    expect([led.statusCode, followed.statusCode].sort()).toEqual([200, 409]);
    const restoreWon = (leader === "restore") === (led.statusCode === 200);
    await expectNothingLost(["one", "two", restoreWon ? "one" : "ben"]);
  });

  it("still refuses the late save when the reason cannot be read", async () => {
    expect((await restoreAs("ann", first, 2)).statusCode).toBe(200);
    const firestore = new Proxy(db, { get(source, key) {
      if (key === "collection") return (name) => {
        const collection = source.collection(name);
        if (name === "cmsVersionHistory") collection.where = () => { throw new Error("The database did not answer"); };
        return collection;
      };
      const value = Reflect.get(source, key);
      return typeof value === "function" ? value.bind(source) : value;
    } });
    const late = await saveAs("ben", "ben", 2, { firestore, log: { warn() {}, error() {}, info() {} } });
    expect(late.statusCode).toBe(409);
    expect(late.body.versionConflict).toBe(true);
    expect(late.body).not.toHaveProperty("currentChange");
    await expectNothingLost(["one", "two", "one"]);
  });
});

import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import admin from "../helpers/firebase-admin.js";
import storyLists from "../../functions/story-lists.js";

const person = (id, grants) => ({ uid: id, email: `${id}@example.org`, principal: { id, grants } });
const publisher = person("publisher", [{ role: "admin" }]);
const contributor = person("contributor", [{ role: "contributor" }]);
const desk = (section) => person(`desk-${section}`, [{ role: "editor", sections: [section] }]);
const LIST = "list-one-0000000001";
const OTHER = "list-two-0000000002";
const CONTEXT = "system/publicDeployment/contexts/public";

const post = (title, { live = true, section = "news", ...rest } = {}) => ({
  type: "post",
  title,
  section,
  createdBy: "author",
  status: live ? "published" : "draft",
  version: 3,
  ...(live
    ? {
        publiclyVisible: true,
        published: {
          sourceVersion: 3,
          publishedAt: "2026-12-02T15:00:00.000Z",
          metadata: { type: "post", date: "2026-12-02", title, slug: title.toLowerCase().replaceAll(" ", "-") },
        },
      }
    : {}),
  ...rest,
});

describe("Story lists in Boardwalk", () => {
  let db;
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Use the Firestore emulator for story list tests.");
    if (!admin.apps.length) admin.initializeApp({ projectId: "demo-njpbs" });
    db = isolatedFirestore("story-lists.test.js");
  });
  beforeEach(async () => {
    await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/demo-njpbs/databases/(default)/documents`, { method: "DELETE" }, db);
    await Promise.all([
      db.doc("cmsPosts/one").set(post("Story one")),
      db.doc("cmsPosts/two").set(post("Story two")),
      db.doc("cmsPosts/three").set(post("Story three", { live: false })),
      db.doc("cmsPosts/arts").set(post("Arts story", { section: "arts" })),
      db.doc(CONTEXT).set({ schemaVersion: 1, revision: 1 }),
    ]);
    log.error.mockClear();
  });

  async function api(body, user = publisher) {
    const res = { statusCode: 0, body: null };
    res.status = (code) => { res.statusCode = code; return res; };
    res.set = () => res;
    res.json = (value) => { res.body = value; return res; };
    await storyLists.createCmsStoryListsHandler({ firestore: db, requirePrincipalFn: async () => user, log })(
      { method: "POST", body, headers: { "content-type": "application/json" } }, res);
    return res;
  }
  const change = (over = {}) => ({ action: "save", id: LIST, baseVersion: 0, name: "Clean water", postIds: ["one", "two"], ...over });
  async function done(body, user) {
    const result = await api(body, user);
    expect(result.statusCode, JSON.stringify(result.body)).toBe(200);
    return result.body;
  }
  const revision = async () => (await db.doc(CONTEXT).get()).data().revision;
  const stored = async (id = LIST) => (await db.doc(`cmsStoryLists/${id}`).get()).data();

  it("keeps a draft private, then publishes it and tells the public pages", async () => {
    const saved = await done(change({ name: "  Clean water ", postIds: ["one", "three", "two"] }));
    expect(saved.list).toMatchObject({ id: LIST, name: "Clean water", version: 1, published: false });
    expect(saved.stories).toEqual([
      { id: "one", title: "Story one", state: "live", date: "2026-12-02" },
      { id: "three", title: "Story three", state: "not_live" },
      { id: "two", title: "Story two", state: "live", date: "2026-12-02" },
    ]);
    expect(await stored()).not.toHaveProperty("published");
    expect(await revision()).toBe(1);

    const published = await done(change({ action: "publish", baseVersion: 1, postIds: ["one", "three", "two"] }));
    expect(published.list).toMatchObject({ version: 2, published: true, unpublishedChanges: false });
    expect((await stored()).published).toMatchObject({ name: "Clean water", postIds: ["one", "three", "two"] });
    expect(await revision()).toBe(2);

    const edited = await done(change({ baseVersion: 2, name: "Water" }));
    expect(edited.list).toMatchObject({ version: 3, published: true, unpublishedChanges: true });
    expect((await stored()).published.name).toBe("Clean water");
    expect(await revision()).toBe(2);

    expect((await done({ action: "list" })).lists).toEqual([edited.list]);
    expect((await done({ action: "get", id: LIST })).stories.map(({ id }) => id)).toEqual(["one", "two"]);
    const logs = (await db.collection("admin_logs").get()).docs.map((row) => row.data().action).sort();
    expect(logs).toEqual(["story_list_publish", "story_list_save", "story_list_save"]);
    expect((await db.collection("cmsVersionHistory").get()).size).toBe(3);
  });

  it("lists every story list, also beyond 500", async () => {
    const writer = db.bulkWriter();
    for (let index = 0; index < 501; index += 1)
      void writer.set(db.doc(`cmsStoryLists/list-${String(index).padStart(12, "0")}`), { name: `List ${index}`, postIds: [], version: 1 });
    await writer.close();
    expect((await done({ action: "list" })).lists).toHaveLength(501);
  });

  it("answers a repeated request with its own result", async () => {
    await done(change());
    expect(await done(change())).toMatchObject({ changed: false, list: { version: 1 } });
    await done(change({ action: "publish", baseVersion: 1 }));
    expect(await done(change({ action: "publish", baseVersion: 1 }))).toMatchObject({ changed: false, list: { version: 2 } });
    expect(await revision()).toBe(2);
    await done({ action: "remove", id: LIST, baseVersion: 2 });
    expect(await done({ action: "remove", id: LIST, baseVersion: 2 })).toMatchObject({ removed: true, changed: false });
    expect(await revision()).toBe(3);
  });

  it("does not overwrite a newer change", async () => {
    await done(change());
    await done(change({ baseVersion: 1, name: "Newer name" }));
    const late = await api(change({ baseVersion: 1, name: "Late name" }));
    expect(late).toMatchObject({ statusCode: 409, body: { code: "story_list_conflict" } });
    expect((await stored()).name).toBe("Newer name");
    await done({ action: "remove", id: LIST, baseVersion: 2 });
    expect(await api(change({ baseVersion: 2, name: "Late name" }))).toMatchObject({ statusCode: 409, body: { code: "story_list_conflict" } });
    expect(await stored()).toBeUndefined();
  });

  it("keeps a story in one list, in the draft and on the public site", async () => {
    await done(change({ action: "publish" }));
    const taken = await api(change({ id: OTHER, name: "Schools", postIds: ["three", "two"] }));
    expect(taken).toMatchObject({ statusCode: 409, body: { code: "story_in_other_list", error: "“Story two” is already in the list “Clean water”. A story can be in one list." } });
    // The draft let the story go, but readers still see it in the first list.
    await done(change({ baseVersion: 1, postIds: ["one"] }));
    const live = await api(change({ id: OTHER, name: "Schools", postIds: ["three", "two"] }));
    expect(live.body.error).toBe("Readers still see “Story two” in the list “Clean water”. Publish that list first.");
    expect(await stored(OTHER)).toBeUndefined();
    await done({ action: "unpublish", id: LIST, baseVersion: 2 });
    await done(change({ id: OTHER, name: "Schools", postIds: ["three", "two"] }));
  });

  it("takes a list off the pages without a change to its stories", async () => {
    await done(change({ action: "publish" }));
    const before = (await db.doc("cmsPosts/one").get()).data();
    const hidden = await done({ action: "unpublish", id: LIST, baseVersion: 1 });
    expect(hidden.list).toMatchObject({ published: false, version: 2, postIds: ["one", "two"] });
    expect(await revision()).toBe(3);
    await done({ action: "remove", id: LIST, baseVersion: 2 });
    // The list was not public at that time, so no page changes.
    expect(await revision()).toBe(3);
    expect((await db.doc("cmsPosts/one").get()).data()).toEqual(before);
    const history = (await db.collection("cmsVersionHistory").where("action", "==", "remove").get()).docs[0].data();
    expect(history).toMatchObject({ collection: "cmsStoryLists", documentId: LIST, before: { postIds: ["one", "two"] }, after: null });
  });

  it("finds the list of a story for the story editor", async () => {
    await done(change({ action: "publish" }));
    await done(change({ baseVersion: 1, postIds: ["one"] }));
    expect((await done({ action: "story", postId: "one" })).list).toMatchObject({ id: LIST });
    expect((await done({ action: "story", postId: "two" })).list).toMatchObject({ id: LIST, unpublishedChanges: true });
    expect((await done({ action: "story", postId: "three" })).list).toBeNull();
  });

  it("limits changes to people with the right for each story", async () => {
    expect((await api(change(), contributor)).statusCode).toBe(403);
    await done(change(), desk("news"));
    const mixed = change({ baseVersion: 1, postIds: ["one", "two", "arts"] });
    expect((await api(mixed, desk("news"))).body.error).toBe("This list has a story from an area that you cannot change.");
    await done({ ...mixed, action: "publish" });
    // Its removal would change the arts page too.
    expect((await api({ action: "unpublish", id: LIST, baseVersion: 2 }, desk("news"))).statusCode).toBe(403);
    expect((await api({ action: "remove", id: LIST, baseVersion: 2 }, desk("arts"))).statusCode).toBe(403);
    expect((await stored()).version).toBe(2);
    expect(await revision()).toBe(2);
  });

  it("accepts a list with a story that was deleted, but not a new missing story", async () => {
    await done(change({ postIds: ["one", "two", "three"] }));
    await db.doc("cmsPosts/three").update({ deleted: true });
    const kept = await done(change({ baseVersion: 1, name: "Water", postIds: ["one", "two", "three"] }));
    expect(kept.stories[2]).toEqual({ id: "three", title: "Story no longer available", state: "gone" });
    expect((await api(change({ baseVersion: 2, postIds: ["one", "nothing"] }))).statusCode).toBe(409);
  });

  it.each([
    [{ action: "guess" }, "Choose a story list action."],
    [change({ note: "x" }), "Unknown story list field."],
    [change({ id: "short" }), "Choose a valid list."],
    [change({ name: " " }), "Enter a name for the list."],
    [change({ postIds: ["one", "one"] }), "Each story can appear once in a list."],
    [change({ action: "publish", postIds: ["one"] }), "Add at least two stories before you publish the list."],
    [{ action: "story", postId: "a/b" }, "Choose a valid story."],
  ])("refuses a bad request %#", async (body, error) => {
    expect(await api(body)).toMatchObject({ statusCode: 400, body: { error } });
    expect((await db.collection("cmsStoryLists").get()).empty).toBe(true);
  });
});

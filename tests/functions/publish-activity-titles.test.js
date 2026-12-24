import { beforeAll, describe, expect, it, vi } from "vitest";
import { isolatedFirestore } from "../helpers/emulator-firestore.js";
import listContent from "../../functions/list-content.js";
import titlesModule from "../../functions/lib/publish-activity-titles.js";

const { createCmsListContentHandler } = listContent;
const { MAX_TITLE_TARGETS, parseTitleTargets } = titlesModule;
const firestore = isolatedFirestore("publish-activity-titles");

const response = () => {
  const res = { statusCode: null, body: null };
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (body) => ((res.body = body), res);
  return res;
};
async function titles(targets, grants = [{ role: "super_admin" }], store = firestore, people = undefined) {
  const res = response();
  await createCmsListContentHandler({
    firestore: store,
    requirePrincipalFn: async () => ({ uid: "person-1", principal: { id: "person-1", grants } }),
    log: { warn: vi.fn(), error: vi.fn() },
  })({ method: "POST", body: { view: "publish_activity_titles", targets, ...(people === undefined ? {} : { people }) }, headers: {} }, res);
  return res;
}

describe("publish_activity_titles", () => {
  beforeAll(async () => {
    await Promise.all([
      firestore
        .doc("cmsPosts/story-1")
        .set({ type: "post", title: " Harbor path ", status: "published", body: "secret" }),
      firestore.doc("cmsPosts/sponsor-1").set({ type: "sponsor", name: "Example Foundation", status: "published" }),
      firestore.doc("cmsPosts/story-2").set({ type: "post", title: "Old notice", deleted: true }),
      firestore.doc("cmsPages/about").set({ title: "About us", status: "published" }),
    ]);
  });

  it("gives the present title and kind, and no other field", async () => {
    const res = await titles(["cmsPosts/story-1", "cmsPosts/sponsor-1", "cmsPages/about"]);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      titles: [
        { target: "cmsPosts/story-1", kind: "post", title: "Harbor path" },
        { target: "cmsPosts/sponsor-1", kind: "sponsor", title: "Example Foundation" },
        { target: "cmsPages/about", kind: "page", title: "About us" },
      ],
      people: [],
    });
  });

  it("gives the name of each account, and leaves out one without a usable name", async () => {
    await Promise.all([
      firestore.doc("users/person-7").set({ displayName: " Jordan Avery ", email: "jordan@example.org" }),
      // An address is not a name. The row keeps the address that it has.
      firestore.doc("users/person-8").set({ displayName: "sam@example.org" }),
    ]);
    const res = await titles([], undefined, undefined, ["person-7", "person-7", "person-8", "person-9"]);
    expect(res.body).toEqual({ success: true, titles: [], people: [{ id: "person-7", name: "Jordan Avery" }] });
    for (const bad of ["person-7", ["a/b"], [7], Array.from({ length: MAX_TITLE_TARGETS + 1 }, (_, n) => `p${n}`)]) {
      expect((await titles([], undefined, undefined, bad)).statusCode).toBe(400);
    }
  });

  it("says that a deleted or absent record is deleted, without its old title", async () => {
    const res = await titles(["cmsPosts/story-2", "cmsPosts/never"]);
    expect(res.body.titles).toEqual([
      { target: "cmsPosts/story-2", kind: "post", deleted: true },
      { target: "cmsPosts/never", kind: null, deleted: true },
    ]);
  });

  it("reads every address once, in one batch", async () => {
    const getAll = vi.fn((...input) => firestore.getAll(...input));
    await titles(["cmsPosts/story-1", "cmsPosts/story-1", "cmsPages/about"], undefined, {
      doc: (path) => firestore.doc(path),
      getAll,
    });
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll.mock.calls[0]).toHaveLength(3);
  });

  it("refuses a person who may not open Publish activity before it reads anything", async () => {
    const getAll = vi.fn();
    for (const grants of [[], [{ role: "editor" }], [{ role: "contributor" }]]) {
      const res = await titles(["cmsPosts/story-1"], grants, { doc: vi.fn(), getAll });
      expect(res.statusCode).toBe(403);
    }
    expect(getAll).not.toHaveBeenCalled();
  });

  it("leaves out a record that the person may not read", async () => {
    // The page's capability without content access: the read decision for each record still applies.
    const readTitles = titlesModule.readPublishActivityTitles;
    const input = { firestore, targets: ["cmsPosts/story-1", "cmsPosts/never", "cmsPages/about"] };
    expect(await readTitles({ ...input, principal: { id: "x", grants: [] } })).toEqual([]);
    expect(
      await readTitles({
        ...input,
        principal: { id: "x", grants: [{ role: "super_admin" }] },
        hidden: "cmsPages/about",
      }),
    ).toHaveLength(2);
  });

  it("accepts only a bounded list of story and page addresses", async () => {
    for (const bad of [undefined, "cmsPosts/a", ["cmsUsers/person-1"], ["cmsPosts/a/b"], ["cmsPosts/.."], [7]]) {
      expect((await titles(bad)).statusCode).toBe(400);
    }
    expect(parseTitleTargets(Array.from({ length: MAX_TITLE_TARGETS + 1 }, (_, n) => `cmsPosts/p${n}`))).toBeNull();
    expect(parseTitleTargets([])).toEqual([]);
  });
});

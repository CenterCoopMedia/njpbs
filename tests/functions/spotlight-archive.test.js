import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { importSpotlightArchive } from "../../scripts/import-spotlight-archive.mjs";
import { importArchivePosts } from "../../scripts/import-wordpress-archive-posts.mjs";
import { projectPublishedPostRead } from "../../site/src/lib/published-post-shadow.ts";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

const require = createRequire(import.meta.url);
const { readMediaUsage } = require("../../functions/list-media-usage.js");
const { createSpotlightArchiveHandler } = require("../../functions/spotlight-archive.js");
const { archiveHoldsSlug, indexDocuments, readArchiveStory } = require("../../functions/lib/spotlight-archive.js");

const fixture = fileURLToPath(new URL("../fixtures/wordpress-archive/interchange.ndjson", import.meta.url));
const firestore = isolatedFirestore("spotlight-archive");
const id = "wp-example-news-62";
let slug;

beforeEach(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  await clearEmulatorFirestore(`http://${host}/emulator/v1/projects/${firestore.projectId}/databases/(default)/documents`,
    { method: "DELETE" });
  await importSpotlightArchive({ firestore, file: fixture, apply: true });
  slug = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data().slug;
});
afterEach(() => vi.unstubAllEnvs());

async function call(body, { role = "admin", enabled = () => true } = {}) {
  const handler = createSpotlightArchiveHandler({
    firestore, enabled,
    requirePrincipalFn: async () => ({ uid: "editor-1", email: "editor@example.org",
      principal: { id: "editor-1", grants: [{ role }] } }),
  });
  const reply = {};
  const res = { status: code => ({ json: value => Object.assign(reply, { code, value }) }), set: () => {} };
  await handler({ method: "POST", body, headers: {} }, res);
  return reply;
}

it("serves a story that no Post holds, in the shape the public renderer reads", async () => {
  const read = await readArchiveStory(firestore, slug);
  const content = projectPublishedPostRead(read, slug, "a".repeat(40), new Date());
  expect(content.target).toMatchObject({ documentId: id, pagePath: `/njspotlight/${slug}/` });
  expect(content.posts[0]).toMatchObject({ slug, summary: "Riders get a new line" });
  expect(await readArchiveStory(firestore, "no-such-story")).toBeNull();
  expect((await firestore.collection("cmsPosts").get()).size).toBe(0);
});

it("finds a story by title, byline and date", async () => {
  const [{ title, date, byline }] = (await call({ action: "search" })).value.stories;
  for (const search of [{ query: title.toUpperCase() }, { query: byline.split(" ").reverse().join(" ") }, { from: date, to: date }])
    expect((await call({ action: "search", ...search })).value.stories.map(story => story.id)).toContain(id);
  for (const search of [{ query: "zebra" }, { query: `${title} zebra` }, { from: "2999-01-01" }])
    expect((await call({ action: "search", ...search })).value.total).toBe(0);
  expect((await call({ action: "search", from: "yesterday" })).code).toBe(400);
});

it("moves a story into Posts once, as the draft that the Posts importer makes", async () => {
  expect(await call({ action: "edit", id })).toEqual({ code: 200, value: { id, created: true } });
  expect((await call({ action: "edit", id })).value.created).toBe(false);
  const moved = (await firestore.doc(`cmsPosts/${id}`).get()).data();
  expect(moved).toMatchObject({ slug, status: "draft", unassignedDraft: true, spotlightNews: true, createdBy: "editor-1" });
  expect(moved.published).toBeUndefined();
  expect((await call({ action: "search" })).value.stories.find(story => story.id === id).inPosts).toBe(true);
  // Readers keep the archive copy until staff publish the Post.
  expect(await readArchiveStory(firestore, slug)).not.toBeNull();
  // A Post that staff published and then unpublished must not bring the archive copy back.
  await firestore.doc(`cmsPosts/${id}`).update({ firstPublishedAt: "2026-12-22T12:00:00.000Z" });
  expect(await readArchiveStory(firestore, slug)).toBeNull();
  const [record, history, log] = await Promise.all([
    firestore.doc(`wordpressArchivePosts/${id}`).get(),
    firestore.collection("cmsVersionHistory").get(), firestore.collection("admin_logs").get(),
  ]);
  expect([record.data().postId, history.size, log.size]).toEqual([id, 1, 1]);

  const other = isolatedFirestore("spotlight-archive-posts");
  await importArchivePosts({ firestore: other, file: fixture, only: new Set(["62"]), apply: true });
  const imported = (await other.doc(`cmsPosts/${id}`).get()).data();
  const { createdAt, createdBy, updatedAt, updatedBy, publishAt } = imported;
  expect({ ...moved, createdAt, createdBy, updatedAt, updatedBy, publishAt }).toEqual(imported);
});

it("refuses an address that a Post holds, a caller without edit rights, and every call outside development", async () => {
  await firestore.doc("cmsPosts/other").set({ type: "post", slug: "elsewhere", previousSlugs: [slug] });
  expect((await call({ action: "edit", id })).code).toBe(409);
  expect((await call({ action: "edit", id }, { role: "contributor" })).code).toBe(403);
  expect((await call({ action: "edit", id: "../x" })).code).toBe(400);
  expect((await call({ action: "search" }, { enabled: () => false })).code).toBe(503);
});

it("names an archive story as a user of its photo", async () => {
  await firestore.doc("media_assets/photo-1").set({ assetId: "photo-1", lifecycle: "active", kind: "image", source: "upload", category: "content" });
  await firestore.doc(`spotlightArchiveStories/${id}/mediaUsage/published`).update({ assetIds: ["photo-1"] });
  const user = { uid: "editor-1", principal: { id: "editor-1", grants: [{ role: "admin" }] } };
  const query = { assetId: "photo-1", scope: "active", state: "published", page: 1, pageSize: 25 };
  const { items } = await readMediaUsage(firestore, user, query);
  const { title } = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data().published.metadata;
  expect(items).toEqual([expect.objectContaining({ collection: "spotlightArchiveStories", documentId: id, title })]);
});

it("keeps an archive address from a new Post on development only", async () => {
  const holds = owner => firestore.runTransaction(tx => archiveHoldsSlug(tx, firestore, slug, owner));
  expect(await holds()).toBe(false);
  vi.stubEnv("CMS_DEPLOYMENT_ENVIRONMENT", "development");
  expect(await holds()).toBe(true);
  expect(await holds(id)).toBe(false);
});

it("splits the search rows below the document size limit", () => {
  const rows = Array.from({ length: 4_100 }, (_, n) =>
    [`wp-example-news-${n}`, "Título ".repeat(30), "2020-01-01", "Ann Writer, ".repeat(20), `a-slug-${n}`]);
  const parts = indexDocuments(rows);
  expect(Math.max(...parts.map(part => Buffer.byteLength(part.rows)))).toBeLessThan(1_000_000);
  expect(parts.flatMap(part => JSON.parse(part.rows))).toHaveLength(4_100);
  expect(indexDocuments([])).toEqual([]);
});

it("takes back a story whose address a Post took during the load", async () => {
  const racing = new Proxy(firestore, {
    get(target, name) {
      if (name !== "bulkWriter") return typeof target[name] === "function" ? target[name].bind(target) : target[name];
      return () => {
        const writer = target.bulkWriter();
        const close = writer.close.bind(writer);
        writer.close = async () => {
          await target.doc("cmsPosts/other").set({ type: "post", slug });
          return close();
        };
        return writer;
      };
    },
  });
  const summary = await importSpotlightArchive({ firestore: racing, file: fixture, apply: true });
  expect(summary.review["address-taken"]).toBe(1);
  expect((await firestore.doc(`spotlightArchiveStories/${id}`).get()).exists).toBe(false);
  expect((await call({ action: "search" })).value.stories.map(story => story.id)).not.toContain(id);
});

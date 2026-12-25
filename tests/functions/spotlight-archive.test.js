import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { Firestore, Query } from "firebase-admin/firestore";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copySpotlightArchiveMedia } from "../../scripts/copy-spotlight-archive-media.mjs";
import { fillSpotlightStories } from "../../scripts/fill-spotlight-stories.mjs";
import { fillSpotlightFiles } from "../../scripts/fill-spotlight-files.mjs";
import { importSpotlightArchive } from "../../scripts/import-spotlight-archive.mjs";
import { indexSpotlightAuthors } from "../../scripts/index-spotlight-authors.mjs";
import { importArchivePosts } from "../../scripts/import-wordpress-archive-posts.mjs";
import { archiveMediaAssetId, uploadPath } from "../../scripts/lib/wordpress-archive-posts.mjs";
import { projectPublishedPostRead } from "../../site/src/lib/published-post-shadow.ts";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

const require = createRequire(import.meta.url);
const { readPublishedPost } = require("../../functions/published-post-reader.js");
const { readMediaUsage } = require("../../functions/list-media-usage.js");
const { createSpotlightArchiveHandler } = require("../../functions/spotlight-archive.js");
const { initialPublicDeploymentPointer } = require("../../functions/lib/public-deployment.js");
const { archiveHoldsSlug, claimReplacement, indexDocuments, readArchiveStory } =
  require("../../functions/lib/spotlight-archive.js");
const { readArchiveAuthor } = require("../../functions/lib/spotlight-authors.js");

const fixture = fileURLToPath(new URL("../fixtures/wordpress-archive/interchange.ndjson", import.meta.url));
const firestore = isolatedFirestore("spotlight-archive");
const id = "wp-example-news-62";
let slug;

const clear = () => clearEmulatorFirestore(
  `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${firestore.projectId}/databases/(default)/documents`,
  { method: "DELETE" });

beforeEach(async () => {
  await clear();
  await importSpotlightArchive({ firestore, file: fixture, apply: true });
  slug = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data().slug;
});
afterEach(() => vi.unstubAllEnvs());

/** The fixture with changes to its stories, files and authors, by their WordPress ids. */
async function writeChanged(path, changes) {
  const lines = (await readFile(fixture, "utf8")).trimEnd().split("\n").map(line => {
    const { revision, ...row } = JSON.parse(line);
    if (!changes[row.postId]) return line;
    const story = { ...row, ...changes[row.postId] };
    const canonical = JSON.stringify(Object.fromEntries(Object.entries(story).sort(([a], [b]) => (a < b ? -1 : 1))));
    return JSON.stringify({ ...story, revision: { ...revision, sha256: createHash("sha256").update(canonical).digest("hex") } });
  });
  await writeFile(path, `${lines.join("\n")}\n`);
}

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
  expect(content.posts[0]).toMatchObject({ postId: id, slug, summary: "Riders get a new line" });
  expect(await readArchiveStory(firestore, "no-such-story")).toBeNull();
  expect((await firestore.collection("cmsPosts").get()).size).toBe(0);
});

it("lists the related stories that editors chose, as readers see each one now", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "spotlight-related-")), "changed.ndjson");
  const others = ["71", "72", "73", "74"].map(number => `wp-example-news-${number}`);
  await writeChanged(file, { 62: { meta: { related_features: 'a:8:{i:0;s:2:"71";i:1;s:2:"72";i:2;s:2:"73";i:3;s:2:"62";i:4;s:2:"74";i:5;s:2:"71";i:6;s:2:"75";i:7;s:2:"76";}' } } });
  await importSpotlightArchive({ firestore, file, apply: true });
  const { published } = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data();
  // A Post holds up to five.
  expect(published.metadata.relatedPostIds).toEqual([...others, "wp-example-news-75"]);
  const copy = (number) => ({ ...published, metadata: { ...published.metadata, title: `Story ${number}`, slug: `story-${number}` } });
  // The archive holds 71, 72 and 73. Nobody has 74.
  for (const other of others.slice(0, 3))
    await firestore.doc(`spotlightArchiveStories/${other}`).set({ slug: `story-${other.slice(-2)}`, published: copy(other.slice(-2)) });
  await firestore.doc("system/publicDeployment/noBuildPosts/capability").set({ schemaVersion: 2, rendererSha: "a".repeat(40),
    servingEnabled: true, generation: 1, spotlightRouteVersion: 1 });
  const titles = async () => (await readArchiveStory(firestore, slug)).relatedLinks?.map(({ title, path }) => `${title} ${path}`);

  expect(await titles()).toBeUndefined();
  vi.stubEnv("CMS_DEPLOYMENT_ENVIRONMENT", "development");
  expect(await titles()).toEqual(["71", "72", "73"].map(number => `Story ${number} /njspotlight/story-${number}/`));
  // Staff removed 71, corrected 72 as a Post, and put 73 into an NJ PBS Post.
  const post = { type: "post", status: "published", version: 1, publiclyVisible: true, deleted: false, firstPublishedAt: "2026-12-22T12:00:00.000Z" };
  await firestore.doc(`cmsPosts/${others[0]}`).set({ ...post, publiclyVisible: false, published: copy("71") });
  await firestore.doc(`cmsPosts/${others[1]}`).set({ ...post, published: copy("72b") });
  await firestore.doc("cmsPosts/njpbs-copy").set({ ...post, published: copy("73b") });
  await firestore.doc(`wordpressArchivePosts/${others[2]}`).set({ postId: "njpbs-copy" });
  const now = ["Story 72b /njspotlight/story-72b/", "Story 73b /njspotlight/story-73b/"];
  expect(await titles()).toEqual(now);
  const read = (body, options) => call({ action: "titles", ...body }, options);
  expect((await read({ ids: others })).value.titles).toEqual({ [others[0]]: null, [others[1]]: "Story 72b", [others[2]]: "Story 73b", [others[3]]: null });
  for (const ids of [undefined, [], ["../x"], [...others, id, "wp-example-news-75"]]) expect((await read({ ids })).code).toBe(400);
  expect((await read({ ids: others }, { role: "none" })).code).toBe(403);
  // A list can name a story and the Post that took it over. Readers see it once, and never the open story itself.
  await firestore.doc(`spotlightArchiveStories/${id}`).update({ "published.metadata.relatedPostIds": [...others.slice(1), "njpbs-copy"] });
  expect(await titles()).toEqual(now);
  const taken = await readPublishedPost({ firestore, slug: "story-73b", now: new Date() });
  expect(taken.relatedLinks.map(({ title }) => title)).toEqual(["Story 72b"]);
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

it("links a story of one load to a story of an earlier load, also after Edit", async () => {
  const folder = await mkdtemp(join(tmpdir(), "spotlight-archive-"));
  const file = join(folder, "linked.ndjson");
  const permalink = "https://example.org/2020/06/second/";
  await writeChanged(file, {
    62: { html: `<p><a href="${permalink}">Read it</a></p>` },
    64: { sourceStatus: "publish", permalink, authorLogin: "reporter", html: "<p>Text.</p>", slug: "second",
      postDate: "2020-06-01T08:00:00", postDateUtc: "2020-06-01T12:00:00Z" },
  });
  const load = postId => importSpotlightArchive({ firestore, file, apply: true, only: new Set([postId]) });
  const linked = async () => {
    await load("62");
    const { published } = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data();
    return JSON.stringify(published.blocks).includes('"/njspotlight/second/"');
  };
  await load("64");
  expect(await linked()).toBe(true);
  expect((await call({ action: "edit", id: "wp-example-news-64" })).value).toMatchObject({ created: true });
  expect(await linked()).toBe(true);
  await rm(folder, { recursive: true });
});

it("reads for some stories only these stories and what they name", async () => {
  const folder = await mkdtemp(join(tmpdir(), "spotlight-reads-"));
  const file = join(folder, "linked.ndjson");
  const permalink = "https://example.org/2020/06/second/";
  await writeChanged(file, {
    62: { html: `<p><a href="${permalink}">Read it</a></p>` },
    64: { sourceStatus: "publish", permalink, authorLogin: "reporter", html: "<p>Text.</p>", slug: "second" },
  });
  await importSpotlightArchive({ firestore, file, apply: true });
  const readsOf = async (options) => {
    let reads = 0;
    const count = (target, name, size) => {
      const original = target[name];
      return vi.spyOn(target, name).mockImplementation(async function (...args) {
        const found = await original.apply(this, args);
        reads += Math.max(1, size(found));
        return found;
      });
    };
    const spies = [count(Query.prototype, "get", ({ size }) => size), count(Firestore.prototype, "getAll", ({ length }) => length)];
    await importSpotlightArchive({ firestore, file, ...options });
    for (const spy of spies) spy.mockRestore();
    return reads;
  };
  const only = new Set(["62"]);
  const small = [await readsOf({ only }), await readsOf({ only, apply: true })];
  const full = await readsOf({});
  const story = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data();
  const source = { source: "example-news" };
  for (let number = 1; number <= 20; number++) {
    await firestore.doc(`spotlightArchiveStories/wp-example-news-${9000 + number}`).set({ ...story, slug: `other-${number}` });
    await firestore.doc(`spotlightArchiveMedia/other-${number}`).set({ record: { archiveImport: { ...source, postId: `${9000 + number}` } } });
  }
  expect([await readsOf({ only }), await readsOf({ only, apply: true })]).toEqual(small);
  // The whole archive reads each of the 40 new records one time.
  expect(await readsOf({}) - full).toBeLessThanOrEqual(40);
  await rm(folder, { recursive: true });
});

it("keeps the stories of two loads beside each other in the search", async () => {
  const folder = await mkdtemp(join(tmpdir(), "spotlight-beside-"));
  const file = join(folder, "two.ndjson");
  await writeChanged(file, { 64: { sourceStatus: "publish", permalink: "https://example.org/2020/06/second/", authorLogin: "reporter",
    html: "<p>Text.</p>", slug: "second", title: "Second story", postDate: "2020-06-01T08:00:00" } });
  for (const only of [new Set(["62"]), null]) {
    await clear();
    await importSpotlightArchive({ firestore, file: fixture, apply: true });
    let started = false;
    // The other load begins and ends when this one is about to write the search.
    const racing = new Proxy(firestore, { get(target, key) {
      if (key === "runTransaction") return async (...args) => {
        if (!started) {
          started = true;
          await importSpotlightArchive({ firestore, file, apply: true, only: new Set(["64"]) });
        }
        return target.runTransaction(...args);
      };
      return typeof target[key] === "function" ? target[key].bind(target) : target[key];
    } });
    await importSpotlightArchive({ firestore: racing, file: fixture, apply: true, only });
    expect(started).toBe(true);
    const { stories } = (await call({ action: "search" })).value;
    expect(stories.map((story) => story.id).sort()).toEqual([id, "wp-example-news-64"]);
    // No parts of a search that nobody reads stay behind.
    expect((await firestore.collection("spotlightArchiveIndex/state/parts").get()).size).toBe(1);
  }
  await rm(folder, { recursive: true });
});

it("shows the other player or the text of a story whose video is gone", async () => {
  const folder = await mkdtemp(join(tmpdir(), "spotlight-archive-"));
  const file = join(folder, "gone.ndjson");
  const track = encodeURIComponent("https://api.soundcloud.com/tracks/8500001");
  await writeChanged(file, { 62: {
    meta: { _coveam_cove_player_id: "3000000001", _coveam_youtube_id: "AbC123xYz_0" }, postType: "njt_video",
    html: `<p>Text.</p><iframe src="https://w.soundcloud.com/player/?url=${track}"></iframe>` +
      '<iframe src="https://player.vimeo.com/video/7600001"></iframe><p>End.</p>' +
      '<!-- wp:html --><div class="flourish-embed" data-src="visualisation/9900001"><script src="https://public.flourish.studio/resources/embed.js"></script></div><!-- /wp:html -->' +
      '<iframe src="https://e.infogram.com/chart-1?src=embed&caption=100%"></iframe>',
  } });
  const load = async (...gone) => {
    await importSpotlightArchive({ firestore, file, apply: true, gonePlayers: new Set(gone) });
    const { published } = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data();
    return [published.metadata.leadMedia?.data.url, published.blocks.map(({ type }) => type).join()];
  };
  const pbs = "https://player.pbs.org/widget/partnerplayer/3000000001/";
  expect(await load("unknown-id")).toEqual([expect.stringContaining("AbC123xYz_0"), "prose,embed,embed,prose,html,embed"]);
  expect(await load("AbC123xYz_0", "8500001", "chart-1")).toEqual([pbs, "prose,embed,prose,html"]);
  expect(await load("AbC123xYz_0", "3000000001", "8500001", "7600001", "9900001", "chart-1")).toEqual([undefined, "prose,prose"]);
  await writeChanged(file, { 62: { meta: { _coveam_cove_player_id: "3000000001" }, postType: "njt_video", html: "" } });
  // A story that was only a lost player says so in one line.
  const line = async (gone) => {
    await load(gone);
    const { published } = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data();
    return JSON.stringify(published.blocks).match(/"text":"([^"]*)"/g);
  };
  expect(await line("3000000001")).toEqual(['"text":"This video is no longer available."']);
  for (const [src, gone, kind] of [
    ["https://www.youtube.com/embed/AbC123xYz_0", "AbC123xYz_0", "video"],
    [`https://w.soundcloud.com/player/?url=${track}`, "8500001", "recording"],
    ["https://e.infogram.com/chart-1?src=embed", "chart-1", "chart"],
  ]) {
    await writeChanged(file, { 62: { meta: {}, html: `<iframe src="${src}"></iframe>` } });
    expect(await line(gone)).toEqual([`"text":"This ${kind} is no longer available."`]);
  }
  await writeChanged(file, { 62: { meta: {}, postType: "njt_video", html: "" } });
  await expect(importSpotlightArchive({ firestore, file })).resolves.toMatchObject({ review: { "no-player-or-text": 1 } });
  await rm(folder, { recursive: true });
});

it("puts small tables in their stories and names what a person must look at", async () => {
  const folder = await mkdtemp(join(tmpdir(), "spotlight-archive-"));
  const file = join(folder, "tables.ndjson");
  const load = (rows) => importSpotlightArchive({
    firestore, file, apply: true, only: new Set(["62"]),
    tables: [{ slug: "hospital-stats", title: "Hospital data", csv: ["Hospital", ...Array(rows).fill("Mercy")].join("\n") }],
  });
  await writeChanged(file, { 62: { html: '<p>Text.</p>[datatable slug="Hospital stats"]' } });
  await expect(load(100)).resolves.toMatchObject({ archived: 1, review: {} });
  const { published } = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data();
  expect(published.blocks.map(({ type }) => type)).toEqual(["prose", "data_table"]);
  await expect(load(101)).rejects.toThrow("Table hospital-stats: Add 1–100 data rows");
  await writeChanged(file, { 62: { postType: "in-the-seat", taxonomy: [] } });
  await expect(load(1)).resolves.toMatchObject({ archived: 0, review: { "no-district-or-party": 1 } });
  await rm(folder, { recursive: true });
});

it("finds and loads only the stories that a new export changes", async () => {
  const folder = await mkdtemp(join(tmpdir(), "spotlight-changed-"));
  const file = join(folder, "changed.ndjson");
  const stories = firestore.collection("spotlightArchiveStories");
  const run = async (apply = true, from = file) => {
    const rows = [];
    const { late, archived } = await importSpotlightArchive({ firestore, file: from, changed: true, apply, report: async row => rows.push(row) });
    // The import can never build this story of the fixture.
    expect(rows.filter(({ title }) => title === "Evening report")).toEqual([expect.objectContaining({ action: "notLoaded" })]);
    late.notLoaded--;
    const names = rows.filter(({ title }) => title && title !== "Evening report").map(({ action, title }) => `${action}: ${title}`);
    return { late: Object.fromEntries(Object.entries(late).filter(([, count]) => count)), archived, names };
  };
  const nothing = { late: {}, archived: 0, names: [] };
  expect(await run(true, fixture)).toEqual(nothing);

  const planned = { sourceStatus: "publish", title: "Planned story", html: "<p>Text</p>", authorLogin: "reporter", postDate: "2020-06-01T08:00:00", postDateUtc: "2020-06-01T12:00:00Z" };
  await writeChanged(file, { 62: { title: "New title" }, 64: planned });
  const found = { late: { new: 1, changed: 1 }, archived: 2, names: ["changed: New title", "new: Planned story"] };
  expect(await run(false)).toEqual(found);
  expect((await stories.doc(id).get()).data().published.metadata.title).not.toBe("New title");
  expect(await run()).toEqual(found);
  expect((await stories.doc(id).get()).data()).toMatchObject({ slug, published: { metadata: { title: "New title" } } });
  expect(await run()).toEqual(nothing);

  // Only the old address changes, and the other story has no exact time.
  planned.postDateUtc = null;
  await writeChanged(file, { 62: { title: "New title", permalink: "https://www.example.org/news/2020/05/new-address/" }, 64: planned });
  expect(await run()).toEqual({ late: { changed: 2 }, archived: 2, names: ["changed: New title", "changed: Planned story"] });
  expect((await stories.doc(id).get()).data().record.permalink).toContain("/new-address/");
  expect(await run()).toEqual(nothing);
  await writeChanged(file, { 62: { title: "New title" }, 64: planned });
  await run();

  // Only the source of the text changes, so an Edit after this load starts from the new revision.
  const spaced = { title: "New title", html: "<!-- wp:paragraph --><p>A &amp; B.</p><!-- /wp:paragraph -->\n\n" };
  await writeChanged(file, { 62: spaced, 64: planned });
  const revision = async () => (await stories.doc(id).get()).data().record.sourceRevision.sha256;
  const before = await revision();
  expect(await run()).toEqual(nothing);
  const after = await revision();
  expect(after).not.toBe(before);
  expect(await readFile(file, "utf8")).toContain(after);
  // The stories of another old site do not count.
  await stories.doc("wp-other-1").set({ record: { sourceRef: { source: "other" } } });
  expect(await run(false)).toEqual(nothing);
  await stories.doc("wp-other-1").delete();
  await writeChanged(file, { 62: { title: "New title" }, 64: planned });

  // The photo of the first story arrives, and then it gets a new description.
  await writeFile(join(folder, "train.jpg"),
    await sharp({ create: { width: 800, height: 400, channels: 3, background: "#246" } }).jpeg().toBuffer());
  const storage = { putFinal: async () => ({ created: true }) };
  const copy = () => copySpotlightArchiveMedia({ firestore, file, originals: folder, apply: true,
    getStorage: () => storage, publicOrigin: "https://media.njpbs.org" });
  const again = { late: { changed: 1 }, archived: 1, names: ["changed: New title"] };
  await copy();
  expect(await run()).toEqual(again);
  expect(await run()).toEqual(nothing);
  await writeChanged(file, { 62: { title: "New title" }, 63: { excerpt: "A new caption" }, 64: planned });
  await copy();
  expect(await run()).toEqual(again);
  expect(await run()).toEqual(nothing);

  // Staff have the story in Boardwalk, and WordPress hides the other one.
  expect((await call({ action: "edit", id })).code).toBe(200);
  // A new address from staff is not a change on the old site.
  await firestore.doc(`cmsPosts/${id}`).update({ slug: "address-from-staff" });
  expect(await run()).toEqual(nothing);
  await writeChanged(file, { 62: { title: "Third title" }, 64: { ...planned, sourceStatus: "private" } });
  expect(await run()).toEqual({ late: { inBoardwalk: 1, notOnOldSite: 1 }, archived: 0,
    names: ["inBoardwalk: Third title", "notOnOldSite: Planned story"] });
  expect((await stories.doc("wp-example-news-64").get()).exists).toBe(true);

  // Some Posts are older than the archive, which has no copy of their story.
  await stories.doc(id).delete();
  expect(await run()).toMatchObject({ late: { inBoardwalk: 1 }, archived: 0 });
  // The new file does not have this story. A private story has its place.
  await writeChanged(file, { 62: { postId: "162", sourceStatus: "private" }, 64: { ...planned, sourceStatus: "private" } });
  expect(await run()).toMatchObject({ late: { notOnOldSite: 2 }, archived: 0 });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).exists).toBe(true);

  for (const number of [1, 2, 3]) await stories.doc(`wp-example-news-${number}`).set({ slug: `story-${number}`,
    record: { sourceRef: { source: "example-news" } } });
  await expect(run()).rejects.toThrow("Use an export of all stories");
});

it("loads the stories of a stopped run again", async () => {
  // The load writes the stories and stops before the last check.
  let written = false;
  const stopping = new Proxy(firestore, { get(target, key) {
    if (key === "bulkWriter") return () => { written = true; return target.bulkWriter(); };
    if (key === "collection") return name => {
      if (written && name === "media_assets") throw new Error("stopped");
      return target.collection(name);
    };
    return typeof target[key] === "function" ? target[key].bind(target) : target[key];
  } });
  await expect(importSpotlightArchive({ firestore: stopping, file: fixture, apply: true })).rejects.toThrow("stopped");
  const usage = firestore.doc(`spotlightArchiveStories/${id}/mediaUsage/published`);
  await usage.delete();
  const load = () => importSpotlightArchive({ firestore, file: fixture, changed: true, apply: true });
  expect(await load()).toMatchObject({ late: { changed: 1 }, archived: 1 });
  expect((await usage.get()).exists).toBe(true);
  expect(await load()).toMatchObject({ late: { changed: 0 }, archived: 0 });
});

it("leaves the mark off a story that another load wrote in between", async () => {
  const story = firestore.doc(`spotlightArchiveStories/${id}`);
  let written = false;
  const beside = new Proxy(firestore, { get(target, key) {
    if (key === "bulkWriter") return () => { written = true; return target.bulkWriter(); };
    if (key === "collection") return name => {
      const collection = target.collection(name);
      if (!written || name !== "media_assets") return collection;
      return { where: (...filter) => ({ select: () => ({ get: async () => {
        await story.update({ "published.metadata.title": "Title of the other load" });
        return collection.where(...filter).select().get();
      } }) }) };
    };
    return typeof target[key] === "function" ? target[key].bind(target) : target[key];
  } });
  await importSpotlightArchive({ firestore: beside, file: fixture, apply: true });
  expect((await story.get()).data().sha256).toBeUndefined();
  expect(await importSpotlightArchive({ firestore, file: fixture, changed: true, apply: true })).toMatchObject({ late: { changed: 1 } });
  expect((await story.get()).data().published.metadata.title).not.toBe("Title of the other load");

  // The same for a load that only has a new source revision.
  const file = join(await mkdtemp(join(tmpdir(), "spotlight-beside-")), "spaced.ndjson");
  await writeChanged(file, { 62: { html: "<!-- wp:paragraph --><p>A &amp; B.</p><!-- /wp:paragraph -->\n\n" } });
  const { sourceRevision } = (await story.get()).data().record;
  const during = new Proxy(firestore, { get(target, key) {
    if (key === "collection") return name => {
      const collection = target.collection(name);
      if (name !== "spotlightArchiveStories") return collection;
      return { select: (...fields) => ({ get: async () => {
        const found = await collection.select(...fields).get();
        await story.update({ importedAt: "other" });
        return found;
      } }) };
    };
    return typeof target[key] === "function" ? target[key].bind(target) : target[key];
  } });
  expect(await importSpotlightArchive({ firestore: during, file, changed: true, apply: true })).toMatchObject({ late: { changed: 0 } });
  expect((await story.get()).data()).toMatchObject({ importedAt: "other", record: { sourceRevision } });
});

it("links to a video that plays only on vimeo.com", async () => {
  const folder = await mkdtemp(join(tmpdir(), "spotlight-archive-"));
  const file = join(folder, "linked-video.ndjson");
  const player = (video) => `<iframe src="https://player.vimeo.com/video/${video}"></iframe>`;
  const by = '<a href="https://vimeo.com/user1">Ann</a> on <a href="https://vimeo.com">Vimeo</a>.</p>';
  const credited = `<!-- wp:html -->${player("7600003?h=77c76bed21")}\n<p><a href="https://vimeo.com/7600003">Vote</a> from ${by}<!-- /wp:html -->`;
  // Vimeo's credit line keeps the address as it is, with the key in any position.
  const captioned = `<figure>${player("7600001?h=aB12cd34ef")}<figcaption>The first forum</figcaption></figure><!-- wp:html -->${player("7600001?color=fff&amp;h=aB12cd34ef")}\n<p><a href="https://vimeo.com/7600001">Forum</a> from ${by}<!-- /wp:html -->`;
  await writeChanged(file, { 62: { meta: {}, html: captioned + player(7600002) + credited } });
  await importSpotlightArchive({ firestore, file, apply: true, gonePlayers: new Set(["7600003"]),
    linkedVideos: new Map([["7600001", "Water forum"]]) });
  const { published } = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data();
  const [first, second, other, ...rest] = published.blocks;
  expect(rest).toEqual([]);
  const line = [
    { type: "text", text: "Water forum: " },
    { type: "text", text: "Watch on Vimeo", marks: [{ type: "link", attrs: { href: "https://vimeo.com/7600001/aB12cd34ef" } }] },
  ];
  expect(first.data.content.content.map(({ content }) => content)).toEqual([line, [{ type: "text", text: "The first forum" }]]);
  expect(second.data.content.content.map(({ content }) => content)).toEqual([line]);
  expect(other.data.url).toContain("7600002");
  await rm(folder, { recursive: true });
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

it("shows a photo that only the archive holds, and Edit adds it to the media library", async () => {
  const uploads = await mkdtemp(join(tmpdir(), "archive-media-"));
  await writeFile(
    join(uploads, "train.jpg"),
    await sharp({ create: { width: 800, height: 400, channels: 3, background: "#246" } }).jpeg().toBuffer(),
  );
  const objects = new Map();
  const storage = {
    putFinal: async ({ key, body, mimeType, metadata }) => {
      if (objects.has(key)) return { created: false };
      objects.set(key, { contentLength: body.length, contentType: mimeType, metadata });
      return { created: true };
    },
    head: async (key) => objects.get(key),
  };
  const copy = () => copySpotlightArchiveMedia({ firestore, file: fixture, originals: uploads, apply: true,
    getStorage: () => storage, publicOrigin: "https://media.njpbs.org" });
  expect(await copy()).toMatchObject({ copied: 1, alreadyStored: 0, review: {} });
  // A run that stopped between the object and its record continues.
  await firestore.recursiveDelete(firestore.collection("spotlightArchiveMedia"));
  expect(await copy()).toMatchObject({ copied: 1 });
  expect(await copy()).toMatchObject({ copied: 0, alreadyStored: 1 });
  expect(objects.size).toBe(1);
  // A file of an unpublished story stays private.
  await writeChanged(join(uploads, "private.ndjson"), { 62: { sourceStatus: "private" } });
  expect(await copySpotlightArchiveMedia({ firestore: isolatedFirestore("spotlight-archive-private"),
    file: join(uploads, "private.ndjson"), originals: uploads })).toMatchObject({ copied: 0, review: { "not-public": 1 } });
  expect(uploadPath("https://example.org/wp-content/uploads/%20../private.pdf")).toBeNull();
  await expect(copySpotlightArchiveMedia({ firestore: isolatedFirestore("spotlight-archive-full"), file: fixture,
    originals: uploads, maxTotalBytes: 10 })).rejects.toThrow("storage limit");

  await firestore.doc("system/publicDeployment").set({ ...initialPublicDeploymentPointer(), activeGeneration: 1,
    lastReservedGeneration: 1, newestEligibleGeneration: 1, newestEligibleBuildBatchId: "baseline",
    activeDeploymentId: "11111111-1111-4111-8111-111111111111", activeCommitSha: "a".repeat(40), mediaLifecycleReady: true });
  // An old file address leads to the file as soon as a story shows it.
  expect(await fillSpotlightFiles({ firestore, file: fixture })).toEqual({ addresses: 0, notShown: 1, applied: false });
  await importSpotlightArchive({ firestore, file: fixture, apply: true });
  const parts = [];
  const save = async (part) => parts.push(part) && part.files.length;
  expect(await fillSpotlightFiles({ firestore, file: fixture, save })).toEqual({ addresses: 2, notShown: 0, applied: true });
  expect(parts).toEqual([{ run: expect.any(String), last: true,
    files: ["train.jpg", "/assets/20/0501/1200"].map(key =>
      ({ key, url: expect.stringMatching(/^https:\/\/media\.njpbs\.org\/cms-media\/.+\.jpg$/) })) }]);
  // Staff took another story to a Post and removed it, so its photo has no readers.
  const taken = isolatedFirestore("spotlight-archive-taken");
  const takenFile = join(uploads, "taken.ndjson");
  await writeChanged(takenFile, { 62: { sourceStatus: "private" }, 64: { sourceStatus: "publish", title: "Taken story",
    html: "<p>Text</p>", authorLogin: "reporter", postDate: "2020-06-01T08:00:00", postDateUtc: "2020-06-01T12:00:00Z",
    featuredAttachmentId: "63" } });
  await copySpotlightArchiveMedia({ firestore: taken, file: takenFile, originals: uploads, apply: true,
    getStorage: () => storage, publicOrigin: "https://media.njpbs.org" });
  await importSpotlightArchive({ firestore: taken, file: takenFile, apply: true });
  expect(await fillSpotlightFiles({ firestore: taken, file: takenFile })).toMatchObject({ addresses: 2, notShown: 0 });
  await taken.doc("cmsPosts/wp-example-news-64").set({ firstPublishedAt: "2026-12-01T12:00:00.000Z", publiclyVisible: false });
  expect(await fillSpotlightFiles({ firestore: taken, file: takenFile })).toMatchObject({ addresses: 0, notShown: 1 });
  const { assets } = await readArchiveStory(firestore, slug);
  expect(assets).toEqual([expect.objectContaining({ width: 800, url: expect.stringContaining("https://media.njpbs.org/") })]);
  expect((await firestore.collection("media_assets").get()).size).toBe(0);

  await firestore.doc("system/mediaDiscovery").set({ revision: 1, admission: { schema: 1, activeCount: 5_000, revision: 1 } });
  expect((await call({ action: "edit", id })).code).toBe(409);
  expect((await firestore.doc(`cmsPosts/${id}`).get()).exists).toBe(false);
  await firestore.doc("system/mediaDiscovery").delete();
  expect(await call({ action: "edit", id })).toEqual({ code: 200, value: { id, created: true } });
  const [asset] = (await firestore.collection("media_assets").get()).docs;
  expect(asset.data()).toMatchObject({ id: assets[0].id, lifecycle: "active", thumbnailStatus: "retryable" });

  // The caption changes on the old site. Another story keeps the photo, and the library keeps its words.
  const file = join(uploads, "caption.ndjson");
  await writeChanged(file, { 63: { excerpt: "A new caption" }, 64: { sourceStatus: "publish", title: "Next story",
    html: "<p>Text</p>", authorLogin: "reporter", postDate: "2020-06-01T08:00:00", postDateUtc: "2020-06-01T12:00:00Z",
    featuredAttachmentId: "63" } });
  const again = () => copySpotlightArchiveMedia({ firestore, file, originals: uploads, apply: true,
    getStorage: () => ({ putFinal: () => { throw new Error("The store already has this file."); } }),
    publicOrigin: "https://media.njpbs.org" });
  const load = async () => {
    await importSpotlightArchive({ firestore, file, apply: true });
    return (await firestore.doc("spotlightArchiveStories/wp-example-news-64/mediaUsage/published").get()).data().assetIds;
  };
  expect(await again()).toMatchObject({ copied: 1, review: {} });
  expect(await again()).toMatchObject({ copied: 0, alreadyStored: 1 });
  expect(await load()).toEqual([asset.id]);
  expect((await asset.ref.get()).data()).toEqual(asset.data());
  // The library also has files from before the archive copy.
  await firestore.doc(`spotlightArchiveMedia/${asset.id}`).delete();
  expect(await again()).toMatchObject({ copied: 1, review: {} });
  expect(await load()).toEqual([asset.id]);
  // A photo that staff removed stays removed.
  await firestore.doc(`spotlightArchiveMedia/${asset.id}`).delete();
  await asset.ref.update({ lifecycle: "purged" });
  expect(await again()).toMatchObject({ copied: 0, alreadyStored: 1 });
  expect(await load()).toEqual([]);
  await rm(uploads, { recursive: true });
});

it("leads the address before an edit to the edited file, unless it fits two files", async () => {
  const folder = await mkdtemp(join(tmpdir(), "spotlight-files-"));
  const file = join(folder, "edited.ndjson");
  const uploads = "https://example.org/uploads/";
  await writeChanged(file, { 63: { attachmentUrl: `${uploads}plan-e1579000000001.pdf`, guid: `${uploads}plan.pdf` } });
  const lines = (await readFile(file, "utf8")).trimEnd().split("\n");
  const { revision, ...first } = lines.map(line => JSON.parse(line)).find(({ postId }) => postId === "63");
  const second = { ...first, postId: "65", attachmentUrl: `${uploads}plan-e1579000000002.pdf` };
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(second).sort(([a], [b]) => (a < b ? -1 : 1))));
  const other = { ...second, revision: { ...revision, sha256: createHash("sha256").update(canonical).digest("hex") } };
  const summary = JSON.parse(lines.pop());
  summary.counts.attachment = 2;
  const both = join(folder, "both.ndjson");
  await writeFile(both, `${[...lines, JSON.stringify(other), JSON.stringify(summary)].join("\n")}\n`);
  for (const row of [{ ...first, revision }, other])
    await firestore.doc(`spotlightArchiveMedia/${archiveMediaAssetId("example-news", row.postId)}`).set({ record: {
      archiveImport: { source: "example-news", postId: row.postId, revisionSha256: row.revision.sha256 },
      lifecycle: "active", kind: "document", mimeType: "application/pdf", url: `https://media.njpbs.org/${row.postId}.pdf` } });
  const addresses = async (from) => {
    let found;
    await fillSpotlightFiles({ firestore, file: from, save: async ({ files }) => (found = files.map(({ key }) => key)).length });
    return found;
  };
  expect(await addresses(file)).toEqual(["plan-e1579000000001.pdf", "plan.pdf"]);
  expect(await addresses(both)).toEqual(["plan-e1579000000001.pdf", "plan-e1579000000002.pdf"]);
  await rm(folder, { recursive: true });
});

const oldUploads = "https://example.org/wp-content/uploads";
it.each([
  ["report.pdf", "application/pdf", "%PDF-1.5 write-protected", `<p>Read <a href="${oldUploads}/report.pdf">it</a>.</p>`],
  ["bird.mp3", "audio/mpeg", "ID3 a bird", `<figure class="wp-block-audio"><audio src="${oldUploads}/bird.mp3"></audio></figure>`],
  ["old.pdf", "application/pdf", "%PDF-1.4 write-protected", '<p>Read [spotlight-asset asset="/assets/18/0906/2259" title="it"].</p>'],
])("stores %s, which the library refuses, unchanged for the story that links to it", async (name, type, text, html) => {
  const uploads = await mkdtemp(join(tmpdir(), "archive-linked-"));
  const file = join(uploads, "linked.ndjson");
  const link = { html };
  const attachment = { attachmentUrl: `${oldUploads}/${name}`, guid: "/assets/18/0906/2259" };
  await writeChanged(file, { 62: link, 63: attachment });
  await writeFile(join(uploads, name), text);
  const objects = new Map();
  let body = (key) => objects.get(key).body;
  const storage = {
    putFinal: async (object) => ({ created: Boolean(objects.set(object.key, object)) }),
    get: async (key) => body(key),
  };
  const copy = (options) => copySpotlightArchiveMedia({ firestore, file, originals: uploads, apply: true,
    getStorage: () => storage, publicOrigin: "https://media.njpbs.org", ...options });

  body = () => Buffer.from("other");
  await expect(copy()).rejects.toThrow("differs from its source");
  expect((await firestore.collection("spotlightArchiveMedia").get()).size).toBe(0);
  body = (key) => objects.get(key).body;
  expect(await copy()).toMatchObject({ copied: 1, review: {} });
  expect(await copy()).toMatchObject({ copied: 0, alreadyStored: 1 });
  const [[key, stored]] = objects;
  expect([stored.mimeType, String(stored.body)]).toEqual([type, text]);

  await importSpotlightArchive({ firestore, file, apply: true });
  expect(await call({ action: "edit", id })).toEqual({ code: 200, value: { id, created: true } });
  const { blocks } = (await firestore.doc(`cmsPosts/${id}`).get()).data();
  expect(JSON.stringify(blocks)).toContain(`"https://media.njpbs.org/${key}"`);
  expect((await firestore.collection("media_assets").get()).size).toBe(0);

  // A file that no story links to, or that is not what its name says, is not stored.
  const other = { firestore: isolatedFirestore("spotlight-archive-linked"), apply: false };
  await writeChanged(file, { 63: attachment });
  expect(await copy(other)).toMatchObject({ copied: 0 });
  await writeChanged(file, { 62: link, 63: attachment });
  await writeFile(join(uploads, name), "<html>");
  expect(await copy(other)).toMatchObject({ copied: 0, review: { "invalid-media-content": 1 } });
  await rm(uploads, { recursive: true });
});

it("puts a story into the NJ PBS Post of the same story, which keeps its address and history", async () => {
  const post = "njpbs-copy";
  await firestore.doc(`cmsPosts/${post}`).set({ id: post, type: "post", status: "draft", version: 3, contentVersion: 1,
    title: "Rail line returns", slug: "rail-line-returns", previousSlugs: ["old-rail-line"], locale: "en", section: "news",
    summary: "Old text", date: "2020-05-02", credits: [{ kind: "custom", name: "NJ PBS" }], categories: [], tags: [], blocks: [],
    createdBy: "editor-1" });
  const replace = (body = {}) => call({ action: "replace", id, post, baseVersion: 3, ...body });
  expect((await replace({ baseVersion: 2 })).code).toBe(409);
  await firestore.doc("cmsPosts/other-copy").set({ type: "post", version: 1 });
  await claimReplacement(firestore, id, { postId: "other-copy" });
  expect((await replace()).value.error).toContain("another replacement");
  await expect(claimReplacement(firestore, "wp-njspotlight-news-1", { postId: "other-copy" })).rejects.toThrow("another replacement");
  await firestore.doc(`wordpressArchivePosts/${id}`).delete();
  expect((await replace({ post: "missing" })).code).toBe(400);
  // Staff corrected the story in Posts before they chose to replace the NJ PBS copy.
  const corrections = [{ date: "2020-05-03", text: "The line is 9 miles long." }];
  const archive = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data().published;
  await firestore.doc(`cmsPosts/${id}`).set({ ...archive.metadata, blocks: archive.blocks, corrections });
  expect((await replace()).value).toEqual({ id: post, version: 4 });

  const saved = (await firestore.doc(`cmsPosts/${post}`).get()).data();
  const { published } = (await firestore.doc(`spotlightArchiveStories/${id}`).get()).data();
  const { title, summary, date, credits } = published.metadata;
  expect(saved).toMatchObject({ title, summary, date, credits, slug: "rail-line-returns", previousSlugs: ["old-rail-line"],
    spotlightNews: true, corrections, blocks: published.blocks.map(({ type, data }) => ({ type, data })) });
  const history = await firestore.collection("cmsVersionHistory").where("documentId", "==", post).get();
  expect(history.docs[0].data()).toMatchObject({ before: { title: "Rail line returns" }, after: { title } });

  // The archive page stays until the Post is public with this story, and then leads to the Post.
  const target = firestore.doc(`cmsPosts/${post}`);
  expect(await readArchiveStory(firestore, slug)).toMatchObject({ kind: "published-post" });
  await target.update({ publiclyVisible: true, firstPublishedAt: "2020-05-02", published: { metadata: { slug: "rail-line-returns" }, blocks: [] } });
  expect(await readArchiveStory(firestore, slug)).toMatchObject({ kind: "published-post" });
  await target.update({ "published.metadata.spotlightNews": true });
  expect(await readArchiveStory(firestore, slug)).toEqual({ kind: "moved-story", slug: "rail-line-returns" });
  await target.update({ publiclyVisible: false });
  expect(await readArchiveStory(firestore, slug)).toBeNull();

  // Staff find the story in that Post only, also after another load.
  expect((await call({ action: "search" })).value.stories.find(story => story.id === id).inPosts).toBe(true);
  expect((await call({ action: "edit", id })).value).toEqual({ id: post, created: false });
  expect((await replace({ baseVersion: 4 })).code).toBe(409);
  expect(await importSpotlightArchive({ firestore, file: fixture, apply: true })).toMatchObject({ alreadyPosts: 1, next: expect.stringContaining("index-spotlight-authors.mjs") });
});

it("joins a story with the Post that staff published here with the label", async () => {
  await clear();
  const title = "Transit & the Café";
  const post = (name, metadata, fields = {}) => firestore.doc(`cmsPosts/${name}`).set({ type: "post", status: "published",
    publiclyVisible: true, firstPublishedAt: "2020-05-02", slug: name, previousSlugs: [], ...fields,
    published: { metadata: { title, date: "2020-05-02", slug: name, spotlightNews: true, credits: [{ kind: "custom", name: "Ann Reed" }], ...metadata }, blocks: [] } });
  const load = (options) => importSpotlightArchive({ firestore, file: fixture, apply: true, ...options });
  let unclear;
  const joins = async (options) => {
    const rows = [];
    const { unclearPosts } = await load({ apply: false, ...options, report: async (row) => rows.push(row) });
    unclear = rows.filter(({ action }) => action === "unclear-post").map(({ id: story, posts }) => [story, posts]);
    expect(unclearPosts).toBe(unclear.length);
    return rows.filter(({ action }) => action === "joins-post").map(({ id: story, post: to }) => [story, to]);
  };
  // Another day, no label, another title, or a Post that readers cannot open: not the same story.
  await post("transit", { date: "2020-05-03" });
  await post("no-label", { spotlightNews: false });
  await post("other-title", { title: "Transit" });
  await post("removed", {}, { publiclyVisible: false });
  expect(await joins()).toEqual([]);
  expect(unclear).toEqual([]);
  // Two stories fit one Post, and one of them also fits another Post. A load of one story does not decide it either.
  const twins = join(await mkdtemp(join(tmpdir(), "spotlight-twins-")), "twins.ndjson");
  await writeChanged(twins, { 67: { title, postDate: "2020-05-03T12:00:00", postDateUtc: "2020-05-03T16:00:00Z" } });
  await post("first", {});
  expect(await joins({ file: twins })).toEqual([]);
  expect(unclear).toEqual([[id, ["first"]], ["wp-example-news-67", ["first", "transit"]]]);
  expect(await joins({ file: twins, only: new Set(["62"]) })).toEqual([]);
  // Two Posts fit, so a person decides.
  await post("second", { date: "2020-04-30" });
  expect(await joins()).toEqual([]);
  expect(unclear).toEqual([[id, ["first", "second"]]]);
  await firestore.doc("cmsPosts/second").delete();
  expect(await joins()).toEqual([[id, "first"]]);
  expect((await firestore.doc(`wordpressArchivePosts/${id}`).get()).exists).toBe(false);

  expect(await load()).toMatchObject({ alreadyPosts: 1 });
  expect((await firestore.doc(`spotlightArchiveStories/${id}`).get()).exists).toBe(false);
  expect((await firestore.doc(`wordpressArchivePosts/${id}`).get()).data()).toMatchObject({ postId: "first",
    permalink: "https://example.org/2020/05/transit/", postType: "post" });
  // The story has one row, at the address of the Post and with its old address.
  const rows = new Map([["first", { slug: "first" }]]);
  const save = async (changes) => {
    for (const { id: story, row } of changes) row ? rows.set(story, row) : rows.delete(story);
    return rows.size;
  };
  await fillSpotlightStories({ firestore, save });
  expect([...rows].filter(([, row]) => row.slug === "first").map(([story, row]) => [story, row.oldPaths])).toEqual([
    [id, ["/2020/05/transit/"]]]);
  // Without the label the story has no page here, and it is back with the label.
  const label = (on) => firestore.doc("cmsPosts/first").update({ "published.metadata.spotlightNews": on });
  await label(false);
  await fillSpotlightStories({ firestore, save });
  expect(rows.has(id)).toBe(false);
  await label(true);
  await fillSpotlightStories({ firestore, save });
  expect(rows.get(id)).toMatchObject({ slug: "first", oldPaths: ["/2020/05/transit/"] });
  // Its author has it too, under the byline of the Post.
  await indexSpotlightAuthors({ firestore, map: { same: {}, staff: {} }, apply: true });
  expect((await readArchiveAuthor(firestore, "/authors/ann-reed/")).stories.map((story) => story.slug)).toEqual(["first"]);
  // The next load leaves the pair alone, also with a Post that comes later.
  await post("later", {});
  expect(await joins()).toEqual([]);
  expect(await load({ changed: true })).toMatchObject({ alreadyPosts: 1 });
});

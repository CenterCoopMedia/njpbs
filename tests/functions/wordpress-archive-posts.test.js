import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEV_TARGETS } from "../../scripts/assert-dev-cms-targets.mjs";
import { importArchivePosts, loadBylineMap } from "../../scripts/import-wordpress-archive-posts.mjs";
import {
  archiveMediaAssetId,
  assertDevArchiveProject,
  convertStory,
  mediaIndex,
  parseBylineMap,
  storyLookup,
} from "../../scripts/lib/wordpress-archive-posts.mjs";
import { checkImportedSlug } from "../../scripts/lib/wordpress-archive-posts-verify.mjs";
import { verifyArchivePosts } from "../../scripts/verify-wordpress-archive-posts.mjs";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

const require = createRequire(import.meta.url);
const { mediaProjection } = require("../../functions/lib/media-contract.js");
const { mediaApprovalVersions } = require("../../functions/lib/media-library.js");

const fixture = fileURLToPath(new URL("../fixtures/wordpress-archive/interchange.ndjson", import.meta.url));
const firestore = isolatedFirestore("wordpress-archive-posts");
const id = "wp-example-news-62";
const only = new Set(["62"]);

let scratch;
beforeEach(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  await clearEmulatorFirestore(`http://${host}/emulator/v1/projects/${firestore.projectId}/databases/(default)/documents`,
    { method: "DELETE" });
});
afterEach(async () => {
  if (scratch) await rm(scratch, { recursive: true });
  scratch = undefined;
});

// The fixture's published story with changed fields, re-hashed as the extractor would.
// With `repeat`, the changed story follows the original as a second occurrence.
async function changedFixture(changes = { title: "Changed at source" }, { repeat = false } = {}) {
  const lines = (await readFile(fixture, "utf8")).trimEnd().split("\n");
  const { revision, ...story } = { ...JSON.parse(lines[2]), ...changes };
  const canonical = Object.fromEntries(Object.keys(story).sort().map(key => [key, story[key]]));
  const changed = JSON.stringify({ ...story, revision: { ...revision,
    sha256: createHash("sha256").update(JSON.stringify(canonical)).digest("hex") } });
  if (repeat) {
    // The second occurrence goes before the summary row, which counts it.
    const summary = JSON.parse(lines.pop());
    summary.counts.story += 1;
    lines.push(changed, JSON.stringify(summary));
  } else lines[2] = changed;
  scratch = await mkdtemp(join(tmpdir(), "wordpress-posts-test-"));
  const file = join(scratch, "archive.ndjson");
  await writeFile(file, `${lines.join("\n")}\n`);
  return file;
}

it("previews without writing, then creates one draft Post per published story with its records", async () => {
  const plan = await importArchivePosts({ firestore, file: fixture });
  expect(plan.actions).toEqual({ create: 2 });
  expect(await firestore.listCollections()).toHaveLength(0);

  const summary = await importArchivePosts({ firestore, file: fixture, apply: true });
  expect(summary).toMatchObject({
    phase: "apply-complete", actions: { create: 2 }, conversion: { complete: 2 },
    stories: { "post|publish": 1, "post|future": 1, "njt_video|publish": 1 },
    excluded: { "status:future": 1 },
    totals: { stories: 3, imported: 2, excluded: 1, balanced: true },
  });
  const post = (await firestore.doc(`cmsPosts/${id}`).get()).data();
  expect(post).toMatchObject({
    id, type: "post", status: "draft", version: 1, title: "Transit & the café", slug: "transit",
    summary: "Riders get a new line", categories: ["Transit"], tags: ["Rail"], spotlightNews: true, unassignedDraft: true,
    date: "2020-05-01", credits: [{ kind: "custom", name: "Archive Reporter" }], blocks: [{ type: "prose" }],
  });
  expect((await firestore.doc(`wordpressArchivePosts/${id}`).get()).data()).toMatchObject({
    sourceRef: { source: "example-news", postId: "62" }, permalink: "https://example.org/2020/05/transit/",
    postDateUtc: "2020-05-01T12:00:00Z", featuredAttachmentId: "63", conversion: { status: "complete" },
  });
  expect((await firestore.doc("cmsPosts/wp-example-news-67").get()).data()).toMatchObject({
    title: "Evening report", credits: [{ kind: "custom", name: "Guest Anchor" }],
    leadMedia: { kind: "embed", data: { url: "https://player.pbs.org/widget/partnerplayer/3000000001/" } },
  });
  const history = await firestore.collection("cmsVersionHistory").where("documentId", "==", id).get();
  expect(history.docs.map(doc => doc.data())).toMatchObject([{ action: "create", before: null, after: post }]);
  expect((await firestore.collection("admin_logs").where("target", "==", `cmsPosts/${id}`).get()).size).toBe(1);
});

it("skips Posts it already created and sends a changed source or a foreign Post to review", async () => {
  await importArchivePosts({ firestore, only, file: fixture, apply: true });
  await expect(importArchivePosts({ firestore, only, file: fixture, apply: true }))
    .resolves.toMatchObject({ actions: { skip: 1 }, reasons: { "already-imported": 1 } });
  await expect(importArchivePosts({ firestore, only, file: await changedFixture(), apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "source-revision-conflict": 1 } });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).data().title).toBe("Transit & the café");

  await firestore.doc(`wordpressArchivePosts/${id}`).delete();
  await expect(importArchivePosts({ firestore, only, file: fixture, apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "post-exists-without-import-record": 1 } });
});

it("previews a repeated source id as the apply would", async () => {
  const file = await changedFixture({ title: "Changed at source" }, { repeat: true });
  await expect(importArchivePosts({ firestore, only, file }))
    .resolves.toMatchObject({ actions: { create: 1, review: 1 }, reasons: { "source-revision-conflict": 1 } });
  await expect(importArchivePosts({ firestore, only, file, apply: true }))
    .resolves.toMatchObject({ actions: { create: 1, review: 1 }, reasons: { "source-revision-conflict": 1 } });
});

it("gives the draft the next free slug when another Post holds the WordPress slug", async () => {
  await firestore.doc("cmsPosts/current-story").set({ type: "post", slug: "transit", previousSlugs: [] });
  await firestore.doc("cmsPosts/renamed-story").set({ type: "post", slug: "renamed", previousSlugs: ["transit-2"] });
  await expect(importArchivePosts({ firestore, only, file: fixture, apply: true }))
    .resolves.toMatchObject({ actions: { create: 1 }, slugChanged: 1 });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).data().slug).toBe("transit-3");
});

it("sends a draft over the Firestore size budget to review and finishes the run", async () => {
  // The converter limits HTML by characters; three-byte characters make the draft too large.
  const file = await changedFixture({ html: `<p>${"\u4e2d".repeat(500000)}</p>` });
  await expect(importArchivePosts({ firestore, only, file, apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "draft-size-limit": 1 }, totals: { balanced: true } });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).exists).toBe(false);
  expect((await firestore.doc(`wordpressArchivePosts/${id}`).get()).exists).toBe(false);
});

it("sends a byline term with no name in the export to review", async () => {
  const fixtureStory = JSON.parse((await readFile(fixture, "utf8")).split("\n")[2]);
  const file = await changedFixture({ taxonomy: [...fixtureStory.taxonomy,
    { label: "missing-writer", slug: "cap-missing-writer", taxonomy: "author" }] });
  await expect(importArchivePosts({ firestore, only, file, apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "unresolved-byline": 1 } });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).exists).toBe(false);
});

it("keeps an excerpt that only repeats the first lines out of the summary", async () => {
  const fixtureStory = JSON.parse((await readFile(fixture, "utf8")).split("\n")[2]);
  const meta = { ...fixtureStory.meta, njspotlight_subhead: "" };
  const file = await changedFixture({ meta, excerpt: "Riders get a new line today", html: "<p>Riders get a new line today, and more.</p>" });
  await importArchivePosts({ firestore, only, file, apply: true });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).data())
    .toMatchObject({ summary: "", excerpt: "Riders get a new line today" });
});

it("keeps the title and description that editors wrote for search, and only when they add something", async () => {
  const fixtureStory = JSON.parse((await readFile(fixture, "utf8")).split("\n")[2]);
  const seo = async (title, description) => {
    const meta = { _yoast_wpseo_metadesc: description, _yoast_wpseo_title: title, ...fixtureStory.meta };
    const file = await changedFixture({ meta });
    await importArchivePosts({ firestore, only, file, apply: true });
    const post = (await firestore.doc(`cmsPosts/${id}`).get()).data();
    for (const name of ["cmsPosts", "wordpressArchivePosts"]) await firestore.recursiveDelete(firestore.collection(name));
    await rm(scratch, { recursive: true });
    scratch = undefined;
    return post.seo;
  };
  const cases = [
    ["NJ's new rail line | %%sitename%%", "Where the <b>trains</b> will run", { title: "NJ’s new rail line", description: "Where the trains will run" }],
    ["More on: %%title%% %%page%% %%sep%% %%sitename%%", "", { title: "More on: Transit & the café" }],
    ["Rail in 2020 | NJ Spotlight News", "See: %%excerpt%%", { title: "Rail in 2020", description: "See: Riders get a new line" }],
    ["%%title%% | %%sitename%%", "%%excerpt%%", undefined],
    ["%%title%% |", "", undefined],
  ];
  for (const [title, description, kept] of cases) expect(await seo(title, description), title).toEqual(kept);
});

it("sends a story over the converter's limits to review, not an empty Post", async () => {
  const file = await changedFixture({ html: `${"<div>".repeat(501)}Deep${"</div>".repeat(501)}` });
  await expect(importArchivePosts({ firestore, only, file, apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "body-limit": 1 } });
});

it("sends a draft that Firestore would nest too deep to review", async () => {
  const file = await changedFixture({ html: `${"<blockquote>".repeat(8)}Deep${"</blockquote>".repeat(8)}` });
  await expect(importArchivePosts({ firestore, only, file, apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "draft-depth-limit": 1 } });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).exists).toBe(false);
});

it("refuses non-dev Firebase targets outside a local demo emulator", () => {
  expect(() => assertDevArchiveProject(DEV_TARGETS.FIREBASE_PROJECT_ID, null)).not.toThrow();
  expect(() => assertDevArchiveProject("example-prod-project", null)).toThrow(/target only/i);
  expect(() => assertDevArchiveProject("demo-archive", "127.0.0.1:8080")).not.toThrow();
  expect(() => assertDevArchiveProject(DEV_TARGETS.FIREBASE_PROJECT_ID, "127.0.0.1:8080")).toThrow(/demo project/i);
  expect(() => assertDevArchiveProject("demo-archive", "10.0.0.5:8080")).toThrow(/loopback/i);
});

it("resolves unexported byline slugs from the byline map while keeping export profiles authoritative", async () => {
  const fixtureStory = JSON.parse((await readFile(fixture, "utf8")).split("\n")[2]);
  const file = await changedFixture({
    taxonomy: [
      ...fixtureStory.taxonomy,
      { label: "guest-anchor", slug: "cap-guest-anchor", taxonomy: "author" },
      { label: "missing-writer", slug: "cap-missing-writer", taxonomy: "author" },
      { label: "cap-jane", slug: "cap-cap-jane", taxonomy: "author" },
    ],
  });
  const mapFile = join(scratch, "bylines.json");
  await writeFile(
    mapFile,
    JSON.stringify({
      "cap-missing-writer": "Missing &amp; Writer",
      "cap-cap-jane": "Jane Cap",
      "cap-guest-anchor": "Should Not Override Guest",
    }),
  );
  const extraBylines = await loadBylineMap(mapFile);
  await expect(importArchivePosts({ firestore, only, file, apply: true, extraBylines })).resolves.toMatchObject({
    actions: { create: 1 },
    totals: { balanced: true },
  });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).data().credits).toEqual([
    { kind: "custom", name: "Guest Anchor" },
    { kind: "custom", name: "Missing & Writer" },
    { kind: "custom", name: "Jane Cap" },
  ]);

  expect(() => parseBylineMap("[]")).toThrow(/JSON object/);
  expect(() => parseBylineMap(JSON.stringify({ "cap-a": "One", a: "Two" }))).toThrow(/conflicting/);
  expect(() => parseBylineMap(JSON.stringify({ "cap-a": "   " }))).toThrow(/non-empty/);
});

function archiveImageRecord(assetId, revisionSha256, overrides = {}) {
  return {
    id: assetId,
    name: "Train",
    originalName: "train.jpg",
    category: "general",
    categories: ["general"],
    tags: [],
    description: "A train at the station.",
    altText: "A train alongside a platform",
    license: null,
    credit: "Archive Photography",
    mimeType: "image/jpeg",
    kind: "image",
    sizeBytes: 1234,
    width: 800,
    height: 600,
    contentHash: "a".repeat(64),
    storageKey: `general/${assetId}-${"a".repeat(64)}.jpg`,
    url: `https://media.example.org/general/${assetId}-${"a".repeat(64)}.jpg`,
    lifecycle: "active",
    source: "upload",
    version: 1,
    createdAt: "2026-12-09T00:00:00.000Z",
    createdBy: "system:wordpress-archive-media",
    updatedAt: "2026-12-09T00:00:00.000Z",
    updatedBy: "system:wordpress-archive-media",
    archiveImport: { source: "example-news", postId: "63", revisionSha256 },
    ...overrides,
  };
}

it("shows the opening photo once, without file labels or a repeated headline or credit", () => {
  const url = "https://example.org/wp-content/uploads/2017/03/table.png";
  const lead = ({ width = 1200, title = "Rail map", description = "", html }) => {
    const asset = { assetId: "archive-photo", kind: "image", altText: "", sourceUrl: url, description, credit: "(Example Photo)" };
    const { blocks, leadMedia } = convertStory(
      {
        postId: "1",
        title: "Trains return",
        permalink: "https://example.org/trains/",
        html,
        meta: {},
        taxonomy: [],
        featuredAttachmentId: "2",
      },
      {
        source: "example-news",
        lookup: { ...storyLookup([]), attachment: () => ({ attachmentUrl: url, title }) },
        media: mediaIndex([{ ...asset, width }]),
        links: new Map(),
      },
    );
    return { caption: leadMedia.data.caption, body: JSON.stringify(blocks) };
  };

  expect(lead({ title: "Budget 2016 table", description: "Budget 2016 table", html: "<p>Text.</p>" }).caption).toBe(
    undefined,
  );
  expect(lead({ title: "Ada Example", description: "Ada Example", html: "<p>Text.</p>" }).caption).toBe("Ada Example");

  const credited = lead({ description: "File photo", html: "<p>File photo: (Example Photo)</p><p>Text.</p>" });
  expect(credited.caption).toBe("File photo");
  expect(credited.body).not.toContain("Example Photo");
  expect(lead({ html: "<p>Trains return</p><p>Text.</p>" }).body).not.toContain("Trains return");

  // The page leaves out a small lead, so the copy in the text must stay.
  const html = `<p>Text.</p><p><img src="${url}"></p>`;
  expect(lead({ html }).body).not.toContain("archive-photo");
  expect(lead({ html, width: 300 }).body).toContain("archive-photo");
});

it("shows no photo in an article before 2020, except a map that the newsroom made", () => {
  const file = (name) => `https://example.org/wp-content/uploads/2019/12/${name}`;
  const asset = (postId, name) => ({ assetId: archiveMediaAssetId("example-news", postId), kind: "image", altText: "",
    description: "", credit: "", width: 1200, sourceUrl: file(name), publicUrl: `https://media.example.org/cms-media/${name}` });
  const media = mediaIndex([asset("2", "photo.jpg"), asset("3", "map.png")]);
  const story = { postId: "1", postType: "post", title: "Trains", permalink: "https://example.org/trains/", meta: {}, taxonomy: [],
    featuredAttachmentId: "2", html: `<p>Text with <a href="${file("photo.jpg")}">a picture</a>, <a href="https://example.org/a.pdf">a report</a>, <a href="https://flyers.example/wp-content/uploads/flyer.jpg">a flyer</a>.</p>
<figure><img src="${file("photo.jpg")}"><figcaption>Riders wait</figcaption></figure><figure><img src="${file("photo.jpg")}"><figcaption>Photo by <em>Ann Example</em></figcaption></figure><p>Between.</p><figure><img src="${file("map.png")}"></figure>` };
  const convert = (changes, keptPhotos) => {
    const { blocks, leadMedia } = convertStory({ ...story, ...changes }, { source: "example-news", media, keptPhotos,
      lookup: { ...storyLookup([]), attachment: () => ({ attachmentUrl: file("photo.jpg"), title: "Photo" }) },
      links: { get: (url) => media.find(url)?.publicUrl } });
    expect(blocks.map(({ order }) => order)).toEqual(blocks.map((_, order) => order));
    return { leadMedia, blocks: blocks.map(({ type }) => type).join(), body: JSON.stringify(blocks) };
  };
  const old = { postDate: "2019-12-31T23:59:59" };

  const hidden = convert(old);
  expect(hidden).toMatchObject({ leadMedia: null, blocks: "prose,prose" });
  expect(hidden.body).not.toMatch(/Riders wait|Ann Example|photo\.jpg|map\.png/);
  expect(hidden.body).toContain("a picture");
  expect(hidden.body).toContain("a.pdf");
  expect(hidden.body).toContain("flyer.jpg");
  expect(convert(old, ["3"]).blocks).toBe("prose,prose,image");
  expect(convert(old, ["2"]).leadMedia.data.assetId).toBe(asset("2", "").assetId);

  const player = { meta: { _coveam_cove_player_id: "3000000001" } };
  expect(convert({ ...old, ...player })).toMatchObject({ leadMedia: { kind: "embed", posterAssetId: asset("2", "").assetId },
    blocks: "prose,prose" });
  expect(convert({ ...old, ...player, postType: "njt_video" }).blocks).toContain("image");
  // A video entry whose player is gone is an article.
  expect(convert({ ...old, postType: "njt_video" })).toMatchObject({ leadMedia: null, blocks: "prose,prose" });
  const gallery = { html: `<figure class="wp-block-gallery"><img src="${file("photo.jpg")}"><img src="${file("map.png")}"><figcaption>Two pictures</figcaption></figure><p>Text.</p>` };
  expect(convert({ postDate: "2020-01-01T00:00:00", ...gallery }).blocks).toBe("image_gallery,prose");
  expect(convert({ ...old, ...gallery })).toMatchObject({ leadMedia: null, blocks: "prose" });
  expect(convert({ ...old, ...gallery }).body).not.toContain("Two pictures");
  const later = convert({ postDate: "2020-01-01T00:00:00" });
  expect(later).toMatchObject({ leadMedia: { kind: "image" }, blocks: "prose,image,prose,image" });
  expect(later.body).toContain("Ann Example");
});

it("wires active registered archive media into body image blocks, draft leadMedia, and working mediaUsage", async () => {
  const attachment = JSON.parse((await readFile(fixture, "utf8")).split("\n")[3]);
  const assetId = archiveMediaAssetId("example-news", "63");
  const mediaRecord = archiveImageRecord(assetId, attachment.revision.sha256);
  await firestore.doc(`media_assets/${assetId}`).set(mediaRecord);
  await firestore.doc(`media_assets_public/${assetId}`).set(mediaProjection(mediaRecord));
  const file = await changedFixture({
    html: '<p>Lead text.</p><p><a href="https://example.org/report/"><img src="https://example.org/uploads/train.jpg" alt="Train photo"></a></p>',
  });
  await expect(importArchivePosts({ firestore, only, file, apply: true })).resolves.toMatchObject({
    actions: { create: 1 },
    conversion: { complete: 1 },
    leadMediaAttached: 1,
    registeredMedia: 1,
  });
  const post = (await firestore.doc(`cmsPosts/${id}`).get()).data();
  expect(post.leadMedia).toEqual({
    kind: "image",
    data: {
      assetId,
      alt: "A train alongside a platform",
      caption: "A train at the station.",
    },
  });
  expect(post.blocks.find((block) => block.type === "image")).toMatchObject({
    type: "image",
    data: { assetId, alt: "Train photo" },
  });
  expect((await firestore.doc(`cmsPosts/${id}/mediaUsage/working`).get()).data()).toEqual({
    state: "working",
    sourceVersion: 1,
    assetIds: [assetId],
    occurrenceCount: 2,
    assetVersions: {
      [assetId]: {
        original: mediaApprovalVersions(assetId, mediaRecord).original,
        originalName: mediaRecord.originalName,
      },
    },
  });
});

it("sends a draft to review when a registered image is unavailable at transaction commit time", async () => {
  const attachment = JSON.parse((await readFile(fixture, "utf8")).split("\n")[3]);
  const assetId = archiveMediaAssetId("example-news", "63");
  const mediaRecord = archiveImageRecord(assetId, attachment.revision.sha256);
  // Private asset exists without its public projection, so prepareMediaUsageWrite refuses it.
  await firestore.doc(`media_assets/${assetId}`).set(mediaRecord);
  await expect(importArchivePosts({ firestore, only, file: fixture, apply: true })).resolves.toMatchObject({
    actions: { review: 1 },
    reasons: { "media-usage-unavailable": 1 },
  });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).exists).toBe(false);
  expect((await firestore.doc(`cmsPosts/${id}/mediaUsage/working`).get()).exists).toBe(false);
});

it("ignores inactive media_assets records during import", async () => {
  const attachment = JSON.parse((await readFile(fixture, "utf8")).split("\n")[3]);
  const assetId = archiveMediaAssetId("example-news", "63");
  await firestore.doc(`media_assets/${assetId}`).set(
    archiveImageRecord(assetId, attachment.revision.sha256, {
      lifecycle: "deleted",
      altText: "Deleted photo",
    }),
  );
  await importArchivePosts({ firestore, only, file: fixture, apply: true });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).data().leadMedia).toBeUndefined();
});

it("ignores stale-revision media_assets records during import", async () => {
  const assetId = archiveMediaAssetId("example-news", "63");
  await firestore.doc(`media_assets/${assetId}`).set(
    archiveImageRecord(assetId, "0".repeat(64), {
      altText: "Stale revision photo",
    }),
  );
  await importArchivePosts({ firestore, only, file: fixture, apply: true });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).data().leadMedia).toBeUndefined();
});

it("accepts collision slugs starting with 1 such as -10 while rejecting invalid suffixes", () => {
  const story = { slug: "transit", title: "Transit" };
  expect(checkImportedSlug(story, "transit-10", "transit-10")).toEqual({ ok: true, slugChanged: true });
  expect(checkImportedSlug(story, "transit-100", "transit-100")).toEqual({ ok: true, slugChanged: true });
  expect(checkImportedSlug(story, "transit-1", "transit-1")).toEqual({ ok: false, slugChanged: true });
  expect(checkImportedSlug(story, "transit-02", "transit-02")).toEqual({ ok: false, slugChanged: true });
});

it("verifies imported counts, permalinks, taxonomy, slugs, and random sample fields", async () => {
  await firestore.doc("cmsPosts/existing-transit").set({ type: "post", slug: "transit", previousSlugs: [] });
  await importArchivePosts({ firestore, only, file: fixture, apply: true });

  const rows = [];
  const summary = await verifyArchivePosts({
    firestore,
    only,
    file: fixture,
    sampleSize: 100,
    seed: 42,
    report: async (row) => rows.push(row),
  });
  expect(summary).toMatchObject({
    phase: "verify-complete",
    seed: 42,
    ok: true,
    corpus: { checked: 1, matched: 1, mismatched: 0, taxonomyMatched: 1, permalinksMatched: 1 },
    sample: {
      checked: 1,
      matched: 1,
      mismatched: 0,
      slugChanged: 1,
      sourceTextComparison: { exact: 1 },
    },
    excluded: { "not-selected": 2 },
    totals: { stories: 3, eligible: 1, excluded: 2, balanced: true },
  });
  expect(rows.find((row) => row.phase === "sample")).toMatchObject({
    postId: "62",
    ok: true,
    mismatches: [],
    slugChanged: true,
    sourceTextComparison: "exact",
  });
});

it("classifies manual_review body differences as known conversion gaps and catches tampering", async () => {
  const file = await changedFixture({
    html: '<p>Opening paragraph.</p><p>[spotlight-img id="99"]</p>',
  });
  await importArchivePosts({ firestore, only, file, apply: true });

  const clean = await verifyArchivePosts({ firestore, only, file, sampleSize: 10, seed: 7 });
  expect(clean).toMatchObject({
    ok: true,
    sample: {
      checked: 1,
      matched: 1,
      sourceTextComparison: { "known-conversion-gap": 1 },
      conversionIssues: { shortcode: 1 },
    },
  });

  // Tamper with categories, permalink, title, bylines, and body to verify detection.
  await firestore.doc(`cmsPosts/${id}`).update({
    title: "Tampered title",
    categories: ["Wrong"],
    credits: [{ kind: "custom", name: "Someone Else" }],
    blocks: [{ id: "b0", type: "prose", order: 0, visible: true, data: { content: { type: "doc", content: [] } } }],
  });
  await firestore.doc(`wordpressArchivePosts/${id}`).update({ permalink: "https://example.org/wrong/" });

  const tampered = await verifyArchivePosts({ firestore, only, file, sampleSize: 10, seed: 7 });
  expect(tampered.ok).toBe(false);
  expect(tampered.corpus).toMatchObject({
    mismatched: 1,
    taxonomyMatched: 0,
    permalinksMatched: 0,
    reasons: { "categories-mismatch": 1, "permalink-mismatch": 1 },
  });
  expect(tampered.sample.mismatchFields).toMatchObject({
    title: 1,
    bylines: 1,
    categories: 1,
    permalink: 1,
    body: 1,
  });
});

it("fails body verification when blocks are hidden or reordered", async () => {
  const file = await changedFixture({
    html: '<p>First paragraph.</p><p>Second paragraph.</p>',
  });
  await importArchivePosts({ firestore, only, file, apply: true });
  const stored = (await firestore.doc(`cmsPosts/${id}`).get()).data();
  const [block] = stored.blocks;

  // Hide the sole block: rendered body disappears and verification must fail.
  await firestore.doc(`cmsPosts/${id}`).update({ blocks: [{ ...block, visible: false }] });
  const hidden = await verifyArchivePosts({ firestore, only, file, sampleSize: 10, seed: 7 });
  expect(hidden.ok).toBe(false);
  expect(hidden.sample.mismatchFields).toMatchObject({ body: 1 });

  // Split into two visible prose blocks with reversed `order` values: render order flips.
  const first = {
    ...block,
    id: "b-first",
    order: 1,
    visible: true,
    data: { content: { type: "doc", content: [block.data.content.content[0]] } },
  };
  const second = {
    ...block,
    id: "b-second",
    order: 0,
    visible: true,
    data: { content: { type: "doc", content: [block.data.content.content[1]] } },
  };
  await firestore.doc(`cmsPosts/${id}`).update({ blocks: [first, second] });
  const reordered = await verifyArchivePosts({ firestore, only, file, sampleSize: 10, seed: 7 });
  expect(reordered.ok).toBe(false);
  expect(reordered.sample.mismatchFields).toMatchObject({ body: 1 });
});

it("samples deterministically by seed across multiple imported posts", async () => {
  const lines = (await readFile(fixture, "utf8")).trimEnd().split("\n");
  const baseStory = JSON.parse(lines[2]);
  const summary = JSON.parse(lines.pop());
  for (let n = 100; n < 104; n++) {
    const { revision, ...story } = {
      ...baseStory,
      postId: String(n),
      slug: `story-${n}`,
      title: `Story ${n}`,
      permalink: `https://example.org/2020/05/story-${n}/`,
    };
    const canonical = Object.fromEntries(Object.keys(story).sort().map((key) => [key, story[key]]));
    lines.push(
      JSON.stringify({
        ...story,
        revision: { ...revision, sha256: createHash("sha256").update(JSON.stringify(canonical)).digest("hex") },
      }),
    );
    summary.counts.story += 1;
  }
  lines.push(JSON.stringify(summary));
  scratch = await mkdtemp(join(tmpdir(), "wordpress-posts-sample-"));
  const file = join(scratch, "multi.ndjson");
  await writeFile(file, `${lines.join("\n")}\n`);

  await importArchivePosts({ firestore, file, apply: true });
  const runA = [];
  const runB = [];
  const resA = await verifyArchivePosts({
    firestore,
    file,
    sampleSize: 3,
    seed: 12345,
    report: async (row) => {
      if (row.phase === "sample") runA.push(row.postId);
    },
  });
  const resB = await verifyArchivePosts({
    firestore,
    file,
    sampleSize: 3,
    seed: 12345,
    report: async (row) => {
      if (row.phase === "sample") runB.push(row.postId);
    },
  });
  expect(resA.ok).toBe(true);
  expect(resB.ok).toBe(true);
  expect(runA).toHaveLength(3);
  expect(runA).toEqual(runB);
});

it("writes no archive story to the Posts of a real project", async () => {
  vi.stubEnv("FIRESTORE_EMULATOR_HOST", undefined);
  try {
    await expect(importArchivePosts({ firestore, file: fixture, apply: true })).rejects.toThrow("import-spotlight-archive.mjs");
  } finally {
    vi.unstubAllEnvs();
  }
  expect((await firestore.collection("cmsPosts").get()).size).toBe(0);
});

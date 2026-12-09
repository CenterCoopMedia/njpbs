import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { importArchivePosts } from "../../scripts/import-wordpress-archive-posts.mjs";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

const fixture = fileURLToPath(new URL("../fixtures/wordpress-archive/interchange.ndjson", import.meta.url));
const firestore = isolatedFirestore("wordpress-archive-posts");
const id = "wp-example-news-62";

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
  expect(plan.actions).toEqual({ create: 1 });
  expect(await firestore.listCollections()).toHaveLength(0);

  const summary = await importArchivePosts({ firestore, file: fixture, apply: true });
  expect(summary).toMatchObject({
    phase: "apply-complete", actions: { create: 1 }, conversion: { complete: 1 },
    stories: { "post|publish": 1, "post|future": 1, "njt_video|publish": 1 },
    excluded: { "status:future": 1, "post-type:njt_video": 1 },
    totals: { stories: 3, imported: 1, excluded: 2, balanced: true },
  });
  const post = (await firestore.doc(`cmsPosts/${id}`).get()).data();
  expect(post).toMatchObject({
    id, type: "post", status: "draft", version: 1, title: "Transit & the café", slug: "transit",
    summary: "Story summary.", categories: ["Transit"], tags: ["Rail"], spotlightNews: true, unassignedDraft: true,
    date: "", credits: [{ kind: "custom", name: "Archive Reporter" }], blocks: [{ type: "prose" }],
  });
  expect((await firestore.doc(`wordpressArchivePosts/${id}`).get()).data()).toMatchObject({
    sourceRef: { source: "example-news", postId: "62" }, permalink: "https://example.org/2020/05/transit/",
    postDateUtc: "2020-05-01T12:00:00Z", featuredAttachmentId: "63", conversion: { status: "complete" },
  });
  const history = await firestore.collection("cmsVersionHistory").where("documentId", "==", id).get();
  expect(history.docs.map(doc => doc.data())).toMatchObject([{ action: "create", before: null, after: post }]);
  expect((await firestore.collection("admin_logs").where("target", "==", `cmsPosts/${id}`).get()).size).toBe(1);
});

it("skips Posts it already created and sends a changed source or a foreign Post to review", async () => {
  await importArchivePosts({ firestore, file: fixture, apply: true });
  await expect(importArchivePosts({ firestore, file: fixture, apply: true }))
    .resolves.toMatchObject({ actions: { skip: 1 }, reasons: { "already-imported": 1 } });
  await expect(importArchivePosts({ firestore, file: await changedFixture(), apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "source-revision-conflict": 1 } });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).data().title).toBe("Transit & the café");

  await firestore.doc(`wordpressArchivePosts/${id}`).delete();
  await expect(importArchivePosts({ firestore, file: fixture, apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "post-exists-without-import-record": 1 } });
});

it("previews a repeated source id as the apply would", async () => {
  const file = await changedFixture({ title: "Changed at source" }, { repeat: true });
  await expect(importArchivePosts({ firestore, file }))
    .resolves.toMatchObject({ actions: { create: 1, review: 1 }, reasons: { "source-revision-conflict": 1 } });
  await expect(importArchivePosts({ firestore, file, apply: true }))
    .resolves.toMatchObject({ actions: { create: 1, review: 1 }, reasons: { "source-revision-conflict": 1 } });
});

it("gives the draft the next free slug when another Post holds the WordPress slug", async () => {
  await firestore.doc("cmsPosts/current-story").set({ type: "post", slug: "transit", previousSlugs: [] });
  await firestore.doc("cmsPosts/renamed-story").set({ type: "post", slug: "renamed", previousSlugs: ["transit-2"] });
  await expect(importArchivePosts({ firestore, file: fixture, apply: true }))
    .resolves.toMatchObject({ actions: { create: 1 }, slugChanged: 1 });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).data().slug).toBe("transit-3");
});

it("sends a draft over the Firestore size budget to review and finishes the run", async () => {
  // The converter limits HTML by characters; three-byte characters make the draft too large.
  const file = await changedFixture({ html: `<p>${"\u4e2d".repeat(500000)}</p>` });
  await expect(importArchivePosts({ firestore, file, apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "draft-size-limit": 1 }, totals: { balanced: true } });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).exists).toBe(false);
  expect((await firestore.doc(`wordpressArchivePosts/${id}`).get()).exists).toBe(false);
});

it("sends a byline term with no name in the export to review", async () => {
  const fixtureStory = JSON.parse((await readFile(fixture, "utf8")).split("\n")[2]);
  const file = await changedFixture({ taxonomy: [...fixtureStory.taxonomy,
    { label: "missing-writer", slug: "cap-missing-writer", taxonomy: "author" }] });
  await expect(importArchivePosts({ firestore, file, apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "unresolved-byline": 1 } });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).exists).toBe(false);
});

it("sends a draft that Firestore would nest too deep to review", async () => {
  // The history row holds the Post one level down, so a three-level list passes the
  // Post's own depth check and still fails there.
  const file = await changedFixture({ html: "<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li></ul>" });
  await expect(importArchivePosts({ firestore, file, apply: true }))
    .resolves.toMatchObject({ actions: { review: 1 }, reasons: { "draft-depth-limit": 1 } });
  expect((await firestore.doc(`cmsPosts/${id}`).get()).exists).toBe(false);
});

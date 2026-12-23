import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";
import { beforeAll, afterEach, describe, expect, it } from "vitest";
import deployment from "../../functions/lib/public-deployment.js";
import mediaContract from "../../functions/lib/media-contract.js";
import readerModule from "../../functions/published-post-reader.js";
import editions from "../../functions/lib/spanish-edition.js";
import "../../functions/lib/firebase.js";
import { chromeSettings, newsPageId } from "../../site/tests/fixtures/shadow-posts/chrome";
import fixture from "../../site/tests/fixtures/shadow-posts/post.json";
import { projectPublishedPostRead } from "../../site/src/lib/published-post-shadow";
import { resolvePublicCreditLinks } from "../../site/src/lib/public-author-links";
const db = isolatedFirestore("published-post-reader.test.ts");

const now = new Date("2026-10-07T13:00:00Z");
const records: string[] = [];
const authorId = `au_${"1".repeat(32)}`;
const otherAuthorId = `au_${"2".repeat(32)}`;
// Same public Ada fields as posts-authors.e2e.test.ts; no private working row.
function authorSnapshot(overrides: Record<string, unknown> = {}) {
  return { authorId, slug: "ada-reporter", previousSlugs: ["a-reporter"], displayName: "Ada Reporter",
    jobTitle: "Statehouse reporter", bio: "Covers the Legislature for NJ PBS.", photo: null,
    links: { x: { handle: "adareporter", url: "https://x.com/adareporter" } }, pinnedPostId: null,
    hiddenPostIds: [], publishedAt: "2026-08-20T14:00:00.000Z", snapshotVersion: 2, ...overrides };
}
function authorDocument() {
  const value = document();
  Object.assign(value.published.metadata, { credits: [
    { kind: "registered", authorId, displayName: "Ada at publication", slug: "old-ada" },
    { kind: "custom", name: "Ada Reporter" },
  ] });
  return value;
}
async function put(path: string, value: object) {
  records.push(path);
  await db.doc(path).set(value);
}
function document(overrides = {}) {
  return structuredClone({ ...fixture.document, version: 8, publicSourceVersion: 7, ...overrides });
}
function readFixture() {
  return readerModule.readPublishedPost({ firestore: db, slug: "shadow-fixture", now });
}
async function readPublishedFixture() {
  const result = await readFixture();
  expect(result.kind).toBe("published-post");
  return result;
}
async function expectRefusal(readerCode: string) {
  await expect(readFixture()).rejects.toMatchObject({ readerCode });
}
beforeAll(async () => {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") ||
      process.env.GCLOUD_PROJECT !== "demo-njpbs") throw new Error("This suite requires the local demo Firestore emulator");
  // The reader also checks chrome. Do not inherit another file's Page fixtures.
  const cleared = await clearEmulatorFirestore(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${db.projectId}/databases/(default)/documents`, { method: "DELETE" }, db);
  if (!cleared.ok) throw new Error("Cannot reset the published Post reader fixture");
  await db.doc("cmsPosts/reader-emulator-readiness").get();
});
afterEach(async () => { for (const path of records.splice(0)) await db.doc(path).delete(); });

describe("published Post reader with the real Firestore emulator", () => {
  it("reads reciprocal canonical paths only while both editions are public", async () => {
    const originalId = "reader-fixture";
    const editionId = editions.spanishPostEditionId(originalId);
    const edition = document({ publiclyVisible: false });
    Object.assign(edition.published.metadata, { slug: "es/shadow-fixture", locale: "es", editionOf: originalId });
    await put(`cmsPosts/${originalId}`, document());
    await put(`cmsPosts/${editionId}`, edition);
    const read = (slug: string) => readerModule.readPublishedPost({ firestore: db, slug, now });
    expect(await read("shadow-fixture")).not.toHaveProperty("alternatePath");
    expect(await read("es/shadow-fixture")).toEqual({ kind: "not-found" });
    await db.doc(`cmsPosts/${editionId}`).update({ publiclyVisible: true });
    expect(await read("shadow-fixture")).toMatchObject({ alternatePath: "/es/posts/shadow-fixture/" });
    const spanish = await read("es/shadow-fixture");
    expect(spanish).toMatchObject({ alternatePath: "/posts/shadow-fixture/" });
    expect(projectPublishedPostRead(spanish, "es/shadow-fixture", "a".repeat(40), now)?.target.pagePath).toBe("/es/posts/shadow-fixture/");
    await db.doc(`cmsPosts/${originalId}`).update({ publiclyVisible: false });
    expect(await read("es/shadow-fixture")).not.toHaveProperty("alternatePath");
    await db.doc(`cmsPosts/${editionId}`).update({ publiclyVisible: false });
    expect(await read("es/shadow-fixture")).toEqual({ kind: "not-found" });
  });
  it("links related Posts only while each one is live", async () => {
    const post = document();
    post.published.metadata.relatedPostIds = ["related-a", "related-b", "related-missing", "reader-fixture"];
    const related = (slug: string, title: string, overrides = {}) => {
      const value = document(overrides);
      Object.assign(value.published.metadata, { slug, title });
      return value;
    };
    await put("cmsPosts/reader-fixture", post);
    await put("cmsPosts/related-a", related("related-a", "First related story"));
    await put("cmsPosts/related-b", related("related-b", "Second related story", { publiclyVisible: false }));
    const first = { title: "First related story", path: "/posts/related-a/" };
    const second = { title: "Second related story", path: "/posts/related-b/" };
    const links = async () => (await readPublishedFixture()).relatedLinks;
    expect(await links()).toEqual([first]);
    await db.doc("cmsPosts/related-b").update({ publiclyVisible: true });
    const both = await readPublishedFixture();
    expect(both.relatedLinks).toEqual([first, second]);
    expect(projectPublishedPostRead(both, "shadow-fixture", "a".repeat(40), now)?.relatedLinks).toEqual([first, second]);
    await db.doc("cmsPosts/related-a").update({ publiclyVisible: false });
    await db.doc("cmsPosts/related-b").update({ deleted: true });
    const none = await readPublishedFixture();
    expect(none).not.toHaveProperty("relatedLinks");
    expect(projectPublishedPostRead(none, "shadow-fixture", "a".repeat(40), now)).not.toHaveProperty("relatedLinks");
  });
  it("shows a published story list with its live members only, in list order (#351)", async () => {
    const member = (slug: string, title: string, overrides = {}) => {
      const value = document(overrides);
      Object.assign(value.published.metadata, { slug, title, date: "2026-10-05" });
      return value;
    };
    await put("cmsPosts/reader-fixture", document());
    await put("cmsPosts/member-a", member("member-a", "First story"));
    await put("cmsPosts/member-b", member("member-b", "Draft story", { publiclyVisible: false }));
    const own = fixture.document.published.metadata.title;
    const content = { name: "The cost of clean water", postIds: ["member-a", "member-b", "gone", "reader-fixture"] };
    const list = async () => {
      const read = await readPublishedFixture();
      return projectPublishedPostRead(read, "shadow-fixture", "a".repeat(40), now)?.storyList;
    };
    // A draft list is not public.
    await put("cmsStoryLists/water", { version: 1, ...content });
    expect(await list()).toBeUndefined();
    await db.doc("cmsStoryLists/water").update({ published: { ...content, sourceVersion: 1 } });
    const shown = await list();
    expect(shown?.name).toBe("The cost of clean water");
    expect(shown?.items.map(({ title, path, date, current }) => ({ title, path, date, current }))).toEqual([
      { title: "First story", path: "/posts/member-a/", date: "2026-10-05", current: undefined },
      { title: own, path: "/posts/shadow-fixture/", date: expect.any(String), current: true },
    ]);
    // A story that is published later takes its place; the stored list does not change.
    await db.doc("cmsPosts/member-b").update({ publiclyVisible: true });
    expect((await list())?.items.map((item) => item.title)).toEqual(["First story", "Draft story", own]);
    // The list goes when this is the only live story in it, and the page stays.
    await db.doc("cmsPosts/member-a").update({ deleted: true });
    await db.doc("cmsPosts/member-b").update({ publiclyVisible: false });
    expect(await list()).toBeUndefined();
  });
  it.each([
    ["no name", { name: "", postIds: ["member-a", "reader-fixture"] }],
    ["a repeated story", { name: "Water", postIds: ["reader-fixture", "reader-fixture"] }],
    ["an unusable id", { name: "Water", postIds: ["reader-fixture", "a/b"] }],
  ])("serves the story without a list that has %s (#351)", async (_, published) => {
    await put("cmsPosts/reader-fixture", document());
    const value = document();
    value.published.metadata.slug = "member-a";
    await put("cmsPosts/member-a", value);
    await put("cmsStoryLists/water", { version: 1, published });
    const read = await readPublishedFixture();
    expect(read).not.toHaveProperty("storyList");
  });
  it("shows a list without a member's picture that may not be public (#351)", async () => {
    const value = document();
    Object.assign(value.published.metadata, { slug: "member-a", title: "First story", heroImage: "private-picture" });
    await put("cmsPosts/reader-fixture", document());
    await put("cmsPosts/member-a", value);
    await put("cmsStoryLists/water", { version: 1, published: { name: "Water", postIds: ["member-a", "reader-fixture"] } });
    const read = await readPublishedFixture();
    expect(read.storyList.items[0]).toMatchObject({ title: "First story" });
    expect(read.storyList.assets.map((asset: { id: string }) => asset.id)).not.toContain("private-picture");
    const page = projectPublishedPostRead(read, "shadow-fixture", "a".repeat(40), now);
    expect(page?.storyList?.items[0]).not.toHaveProperty("image");
    // Unusable list data from the reader never takes the page down.
    for (const storyList of [{}, { name: "Water", items: [] }, { ...read.storyList, items: [{ title: "x" }] }, "list"])
      expect(projectPublishedPostRead({ ...read, storyList }, "shadow-fixture", "a".repeat(40), now)?.posts).toHaveLength(1);
  });
  it("passes the original UTC time from the approved archive snapshot to the renderer", async () => {
    const value = document({ archivePublishedAt: "2026-10-07T12:00:00Z" });
    Object.assign(value.published.metadata, {
      spotlightArchive: true, date: "2012-02-29", editorialDateSource: "backdated",
      archivePublishedAt: "2012-03-01T02:30:00Z",
    });
    await put("cmsPosts/reader-fixture", value);
    const result = await readPublishedFixture();
    expect(projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)?.posts[0]).toMatchObject({
      displayDate: "2012-02-29", archivePublishedAt: "2012-03-01T02:30:00Z",
    });
  });

  it("reads live-blog update-only public profiles without consulting private reporter rows", async () => {
    const value = document();
    const stamp = value.published.publishedAt;
    Object.assign(value.published.metadata, { credits: [{ kind: "custom", name: "Example newsroom" }],
      liveBlog: { schemaVersion: 1, coverageState: "ongoing", updatedAt: stamp, updates: [{
        id: "reporter-update", headline: "Synthetic reporting", publishedAt: stamp, updatedAt: stamp, keyUpdate: false,
        body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Local proof only." }] }] },
        credits: [{ kind: "registered", authorId, displayName: "Ada at publication" },
          { kind: "registered", authorId: otherAuthorId, displayName: "Missing reporter" }],
      }] } });
    await put("cmsPosts/reader-fixture", value);
    await put(`cmsAuthorProfilesPublic/${authorId}`, authorSnapshot({ uid: "PRIVATE uid", email: "private@example.test" }));
    await put(`cmsAuthorProfiles/${otherAuthorId}`, { displayName: "PRIVATE working profile" });
    const result: any = await readPublishedFixture();
    expect(result.authors.map((author: any) => author.id)).toEqual([authorId]);
    expect(result.authors[0].bio).toBe("Covers the Legislature for NJ PBS.");
    expect(result.authors[0]).not.toHaveProperty("links");
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|private@example/);
    expect(projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)?.authors[0].jobTitle).toBe("Statehouse reporter");
    await db.doc(`cmsAuthorProfilesPublic/${authorId}`).delete();
    const withdrawn: any = await readPublishedFixture();
    expect(withdrawn.authors).toEqual([]);
    expect(withdrawn.document.published.metadata.liveBlog.updates[0].credits).toHaveLength(2);
  });

  it.each([
    ["  Covers state government.\nThis second sentence stays out of the card. ", "Covers state government."],
    ["Reports on \"what happens next?\" More background.", "Reports on \"what happens next?\""],
    ["Covers N.J. politics. More background.", "Covers N.J. politics."],
    ["Dr. Smith reports. More background.", "Dr. Smith reports."],
    ["U.S. Rep. X covers Congress. More background.", "U.S. Rep. X covers Congress."],
    ["A. B. Chen reports at 9 a.m. and 6 p.m. on weekdays. More background.", "A. B. Chen reports at 9 a.m. and 6 p.m. on weekdays."],
    ["A".repeat(160), `${"A".repeat(139)}…`],
    [null, undefined],
  ])("bounds the live-blog reporter profile bio for %j", async (bio, expected) => {
    const value = document();
    const stamp = value.published.publishedAt;
    Object.assign(value.published.metadata, { credits: [{ kind: "custom", name: "Example newsroom" }],
      liveBlog: { schemaVersion: 1, coverageState: "ongoing", updatedAt: stamp, updates: [{
        id: "bio-update", headline: "Synthetic reporting", publishedAt: stamp, updatedAt: stamp, keyUpdate: false,
        body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Local proof only." }] }] },
        credits: [{ kind: "registered", authorId, displayName: "Ada at publication" }],
      }] } });
    await put("cmsPosts/reader-fixture", value);
    await put(`cmsAuthorProfilesPublic/${authorId}`, authorSnapshot({ bio, uid: "PRIVATE uid", email: "private@example.test" }));
    const result: any = await readPublishedFixture();
    expect(result.authors[0].bio).toBe(expected);
    if (expected === undefined) expect(result.authors[0]).not.toHaveProperty("bio");
    else expect(Array.from(result.authors[0].bio)).toHaveLength(Array.from(expected).length);
    expect(result.authors[0]).not.toHaveProperty("links");
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|private@example/);
    expect(projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)?.authors[0].bio).toBe(expected ?? null);
  });

  it("reads follow-up public profiles and excludes withdrawn-parent audit authors", async () => {
    const value = document();
    const stamp = value.published.publishedAt;
    const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Local proof only." }] }] };
    const credits = [{ kind: "registered", authorId, displayName: "Ada at publication" },
      { kind: "registered", authorId: otherAuthorId, displayName: "Missing reporter" }];
    const auditAuthorId = `au_${"3".repeat(32)}`;
    const reply = { body, credits, publishedAt: stamp, updatedAt: stamp };
    Object.assign(value.published.metadata, { credits: [{ kind: "custom", name: "Example newsroom" }],
      liveBlog: { schemaVersion: 1, coverageState: "ongoing", updatedAt: stamp, updates: [{
        id: "follow-up-update", headline: "Synthetic reporting", publishedAt: stamp, updatedAt: stamp, keyUpdate: false,
        body, credits: [{ kind: "custom", name: "Example newsroom" }],
        followUps: [{ ...reply, id: "reply-one" }, { ...reply, id: "reply-two" }],
      }, {
        id: "withdrawn-update", headline: "Update withdrawn", publishedAt: "2026-10-07T11:59:00Z", updatedAt: stamp,
        keyUpdate: false, body: { type: "doc", content: [] }, credits: [{ kind: "custom", name: "Example newsroom" }],
        withdrawal: "The report could not be verified.",
        followUps: [{ ...reply, id: "audit-reply", credits: [{ kind: "registered", authorId: auditAuthorId, displayName: "PRIVATE audit reporter" }] }],
      }] } });
    await put("cmsPosts/reader-fixture", value);
    await put(`cmsAuthorProfilesPublic/${authorId}`, authorSnapshot());
    await put(`cmsAuthorProfilesPublic/${auditAuthorId}`, authorSnapshot({ authorId: auditAuthorId, slug: "audit-reporter" }));
    await put(`cmsAuthorProfiles/${otherAuthorId}`, { displayName: "PRIVATE working profile" });
    const result: any = await readPublishedFixture();
    expect(result.authors.map((author: any) => author.id)).toEqual([authorId]);
    expect(result.document.published.metadata.liveBlog.updates[0].followUps[1].credits).toEqual(credits);
    expect(result.document.published.metadata.liveBlog.updates[1]).not.toHaveProperty("followUps");
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    const content = projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)!;
    expect(content.authors.map(author => author.authorId)).toEqual([authorId]);
    expect((await db.doc("cmsPosts/reader-fixture").get()).data()?.published.metadata.liveBlog.updates[1].followUps).toHaveLength(1);
  });

  it("bounds live-blog profile reads at 100 while preserving every reporting credit", async () => {
    const value = document();
    const stamp = value.published.publishedAt;
    const ids = Array.from({ length: 101 }, (_, index) => `au_${index.toString(16).padStart(32, "0")}`);
    Object.assign(value.published.metadata, { credits: [{ kind: "custom", name: "Example newsroom" }],
      liveBlog: { schemaVersion: 1, coverageState: "ongoing", updatedAt: stamp, updates: ids.map((id, index) => ({
        id: `budget-${index}`, headline: "Synthetic reporting", publishedAt: stamp, updatedAt: stamp, keyUpdate: false,
        body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Local proof only." }] }] },
        credits: [{ kind: "registered", authorId: id, displayName: `Reporter ${index}` }],
      })) } });
    await put("cmsPosts/reader-fixture", value);
    await put(`cmsAuthorProfilesPublic/${ids[0]}`, authorSnapshot({ authorId: ids[0] }));
    await put(`cmsAuthorProfilesPublic/${ids[100]}`, authorSnapshot({ authorId: ids[100], slug: "overflow-profile" }));
    const result: any = await readPublishedFixture();
    expect(result.authors.map((author: any) => author.id)).toEqual([ids[0]]);
    expect(result.document.published.metadata.liveBlog.updates).toHaveLength(101);
    expect(result.document.published.metadata.liveBlog.updates[100].credits[0].displayName).toBe("Reporter 100");
    expect(projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)?.posts[0].liveBlog?.updates).toHaveLength(101);
  });
  it("round-trips only allowed published fields while a newer draft remains private", async () => {
    const value = document();
    Object.assign(value, { title: "Private draft", privateNotes: "Staff only" });
    Object.assign(value.published, { publishedBy: "Private actor", staffToken: "Private field",
      previousVideoCopies: [{ assetId: "retired-video", url: "https://media.njpbs.org/cms-media/video/retired-video/" + "a".repeat(64) + ".mp4" }] });
    Object.assign(value.published.metadata, { firstPublishedBy: "Private actor", meaningfulUpdatedBy: "Private actor",
      unknown: "Private field", seo: { title: "Public SEO", staffNote: "Private field" } });
    const prose = value.published.blocks[0];
    Object.assign(prose, { internalNote: "Private field" });
    Object.assign(prose.data.content.content[0], { attrs: { staffNote: "Private field" } });
    await put("cmsPosts/reader-fixture", value);
    const result = await readPublishedFixture() as any;
    expect(result.document).toEqual({ id: "reader-fixture", status: "published", publiclyVisible: true, deleted: false,
      publishAt: "2026-10-07T12:00:00.000Z", published: { sourceVersion: 7, publishedAt: "2026-10-07T12:00:00.000Z",
        metadata: { type: "post", title: "A published fixture", slug: "shadow-fixture", previousSlugs: [], summary: "Published fixture summary.",
          date: "2026-10-07", editorialDateSource: "editorial", categories: [], tags: [], locale: "en", spotlightNews: false, seo: { title: "Public SEO" } },
        blocks: fixture.document.published.blocks } });
    expect(result.assets).toEqual([]);
    expect(result.authors).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/Private|Staff only|staffNote|publishedBy|previousVideoCopies|retired-video/);
  });

  it("reads only referenced public author fields and preserves ordered frozen credits", async () => {
    const value = authorDocument();
    Object.assign((value.published.metadata as any).credits[0], { uid: "Private credit UID", email: "credit@example.test" });
    await put("cmsPosts/reader-fixture", value);
    await put(`cmsAuthorProfiles/${authorId}`, { displayName: "Private working name", uid: "Private account", email: "private@example.test" });
    await put(`cmsStaffRecords/${authorId}`, { displayName: "Private staff name" });
    await put(`cmsAuthorProfilesPublic/${otherAuthorId}`, authorSnapshot({ authorId: otherAuthorId, slug: "unreferenced", displayName: "Unreferenced profile" }));
    await put(`cmsAuthorProfilesPublic/${authorId}`, authorSnapshot({ uid: "Private public pollution", email: "public@example.test",
      links: { x: { handle: "adareporter", url: "https://x.com/adareporter", staffToken: "Private token" } },
      photo: { url: "https://media.njpbs.org/cms-media/ada.jpg", mimeType: "image/jpeg", width: 800, height: 800,
        focalX: 0.25, focalY: 0.75, credit: "Portrait credit", privateKey: "Private photo key",
        thumbnails: [{ url: "https://media.njpbs.org/cms-media/ada-w960.webp", width: 960, height: 960, storageKey: "Private object key" }] } }));
    const result: any = await readPublishedFixture();
    expect(result.document.published.metadata.credits).toEqual([
      { kind: "registered", authorId, displayName: "Ada at publication", slug: "old-ada" },
      { kind: "custom", name: "Ada Reporter" },
    ]);
    expect(result.authors).toEqual([{ id: authorId, authorId, slug: "ada-reporter", previousSlugs: ["a-reporter"],
      displayName: "Ada Reporter", jobTitle: "Statehouse reporter", bio: "Covers the Legislature for NJ PBS.",
      photo: { url: "https://media.njpbs.org/cms-media/ada.jpg", mimeType: "image/jpeg", width: 800, height: 800,
        focalX: 0.25, focalY: 0.75, credit: "Portrait credit",
        thumbnails: [{ url: "https://media.njpbs.org/cms-media/ada-w960.webp", width: 960, height: 960 }] },
      links: { x: { handle: "adareporter", url: "https://x.com/adareporter" } }, hiddenPostIds: [], snapshotVersion: 2 }]);
    const content = projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)!;
    expect(resolvePublicCreditLinks(content.posts[0].credits, content.authors)).toEqual([
      { authorId, name: "Ada Reporter", slug: "ada-reporter" }, { name: "Ada Reporter" },
    ]);
    expect(content.authors[0].photo).toMatchObject({ displayUrl: "https://media.njpbs.org/cms-media/ada-w960.webp", focalX: 25, focalY: 75 });
    expect(JSON.stringify(result)).not.toMatch(/Private|private@example|public@example|credit@example|Unreferenced|uid|email|storageKey|staffToken/);
  });

  it("uses current public names and links without moving the Post version or reading private edits", async () => {
    await put("cmsPosts/reader-fixture", authorDocument());
    await put(`cmsAuthorProfilesPublic/${authorId}`, authorSnapshot());
    await put(`cmsAuthorProfiles/${authorId}`, { displayName: "Private initial name" });
    const resolve = (result: any) => {
      const content = projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)!;
      expect(content.posts[0].sourceVersion).toBe(7);
      expect(content.posts[0].credits[0].name).toBe("Ada at publication");
      return resolvePublicCreditLinks(content.posts[0].credits, content.authors);
    };
    const first: any = await readPublishedFixture();
    expect(resolve(first)[0]).toEqual({ authorId, name: "Ada Reporter", slug: "ada-reporter" });
    await db.doc(`cmsAuthorProfiles/${authorId}`).update({ displayName: "Private edited name" });
    expect(await readPublishedFixture()).toEqual(first);
    await db.doc(`cmsAuthorProfilesPublic/${authorId}`).update({ displayName: "Ada Current", slug: "ada-current", previousSlugs: ["ada-reporter", "a-reporter"], snapshotVersion: 3 });
    expect(resolve(await readPublishedFixture())[0]).toEqual({ authorId, name: "Ada Current", slug: "ada-current" });
    await db.doc(`cmsAuthorProfilesPublic/${authorId}`).delete();
    const withdrawn: any = await readPublishedFixture();
    expect(withdrawn.authors).toEqual([]);
    expect(resolve(withdrawn)[0]).toEqual({ authorId, name: "Ada at publication" });
    await db.doc(`cmsAuthorProfilesPublic/${authorId}`).set(authorSnapshot());
    expect(resolve(await readPublishedFixture())[0]).toEqual({ authorId, name: "Ada Reporter", slug: "ada-reporter" });
  });

  it.each([{ slug: "Ada Reporter" }, { displayName: " " }, { snapshotVersion: 0 }, { displayName: { email: "Private malformed name" } }])(
    "uses the full-build fallback for an unusable public profile %j", async overrides => {
      await put("cmsPosts/reader-fixture", authorDocument());
      await put(`cmsAuthorProfilesPublic/${authorId}`, authorSnapshot(overrides));
      const result: any = await readPublishedFixture();
      const content = projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)!;
      expect(content.authors).toEqual([]);
      expect(resolvePublicCreditLinks(content.posts[0].credits, content.authors)[0]).toEqual({ authorId, name: "Ada at publication" });
      expect(JSON.stringify(result)).not.toContain("Private malformed name");
    });

  it("refuses a public profile whose stored identity disagrees with its path", async () => {
    await put("cmsPosts/reader-fixture", authorDocument());
    await put(`cmsAuthorProfilesPublic/${authorId}`, authorSnapshot({ authorId: otherAuthorId }));
    await expectRefusal("reader_invalid_snapshot");
  });

  it("admits twelve distinct frozen registered credits without requiring public profiles", async () => {
    const value = document();
    const credits = Array.from({ length: 12 }, (_, index) => ({ kind: "registered",
      authorId: `au_${(index + 3).toString(16).padStart(32, "0")}`, displayName: `Registered ${index + 1}` }));
    Object.assign(value.published.metadata, { credits });
    await put("cmsPosts/reader-fixture", value);
    const result: any = await readPublishedFixture();
    expect(result.document.published.metadata.credits).toEqual(credits);
    expect(result.authors).toEqual([]);
    const content = projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)!;
    expect(content.posts[0].authorIds).toEqual(credits.map(credit => credit.authorId));
  });

  it.each([
    [{ kind: "registered", authorId, displayName: "" }],
    [{ kind: "registered", authorId: "private-uid", displayName: "Ada Reporter" }],
    [{ kind: "registered", authorId: `${authorId}\n`, displayName: "Ada Reporter" }],
    [{ kind: "registered", authorId, displayName: "Ada Reporter", slug: "bad/route" }],
    [{ kind: "registered", authorId, displayName: "Ada Reporter" }, { kind: "registered", authorId, displayName: "Ada duplicate" }],
    Array.from({ length: 13 }, () => ({ kind: "custom", name: "Guest writer" })),
  ].map(credits => ({ credits })))("refuses malformed frozen credits %j", async ({ credits }) => {
    const value = document();
    Object.assign(value.published.metadata, { credits });
    await put("cmsPosts/reader-fixture", value);
    await expectRefusal("reader_invalid_snapshot");
  });

  it.each([undefined, false, true])("carries published Spotlight attribution %s through the reader and shadow projection", async spotlightNews => {
    const value = document({ spotlightNews: spotlightNews !== true });
    if (spotlightNews !== undefined) Object.assign(value.published.metadata, { spotlightNews });
    await put("cmsPosts/reader-fixture", value);
    const result: any = await readPublishedFixture();
    expect(result.document.published.metadata.spotlightNews).toBe(spotlightNews === true);
    const content = projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now)!;
    expect(content.posts[0].spotlightNews).toBe(spotlightNews === true);
  });

  it("refuses malformed published Spotlight attribution", async () => {
    const value = document();
    Object.assign(value.published.metadata, { spotlightNews: "true" });
    await put("cmsPosts/reader-fixture", value);
    await expectRefusal("reader_invalid_snapshot");
  });

  it("reads current published chrome and page paths without exposing their drafts", async () => {
    await put("cmsPosts/reader-fixture", document());
    for (const setting of chromeSettings()) {
      const { id, ...data } = setting;
      await put(`cmsSettings/${id}`, { ...data, values: { private: "Private draft setting" } });
    }
    await put(`cmsPages/${newsPageId}`, { status: "draft", publiclyVisible: true, version: 8,
      title: "Private page title", slug: "private-draft-slug", template: "genericPage",
      published: { sourceVersion: 7, publishedAt: "2026-10-07T12:00:00.000Z",
        metadata: { title: "Public news", description: "", slug: "in-the-news" }, blocks: [] } });
    const first: any = await readPublishedFixture();
    expect(first.settings).toEqual(chromeSettings().map(({ id, published }) => ({ id, version: 3, published })));
    expect(first.navigationPages).toEqual([{ pageId: newsPageId, path: "/in-the-news/" }]);
    expect(JSON.stringify(first)).not.toMatch(/Private|private-draft-slug|Public news/);
    const next = chromeSettings("Station newsletter")[1];
    await db.doc("cmsSettings/public-site-chrome").update({ published: next.published });
    const second: any = await readPublishedFixture();
    expect(second.document.published.sourceVersion).toBe(first.document.published.sourceVersion);
    expect(second.settings[1].published.values.newsletterLabel).toBe("Station newsletter");
    await db.doc(`cmsPages/${newsPageId}`).update({ publiclyVisible: false });
    expect((await readPublishedFixture() as any).navigationPages).toEqual([]);
  });

  it("joins approved newsletter cards selected by published CTA rules without copying draft fields", async () => {
    const value = document();
    value.published.blocks.push(...Array.from({ length: 100 }, (_, index) => ({ id: `body-card-${index}`, type: "record_card", visible: true, order: index + 1,
      data: { recordKind: "newsletter", recordId: `absent-body-${index}` } })));
    await put("cmsPosts/reader-fixture", value);
    const approved = { type: "newsletter", status: "approved", version: 2, title: "Weekly reporting",
      signupUrl: "https://example.org/newsletter", imageAssetId: "missing-image", body: { type: "doc", content: [] } };
    await put("cmsPosts/cta-weekly", { ...approved, version: 3, status: "draft", title: "Private draft newsletter", signupUrl: "https://example.org/private" });
    await put("cmsVersionHistory/cta-weekly-approval", { collection: "cmsPosts", documentId: "cta-weekly", action: "approve", after: approved });
    const rule = { id: "weekly", label: "Weekly newsletter", enabled: true, target: { contentTypes: ["post"] },
      position: { kind: "after-paragraph", count: 2 }, content: { type: "newsletter_signup", data: { newsletterIds: ["bad/id", "cta-weekly"] } } };
    const published = { schemaVersion: 2, sourceVersion: 1, publishedAt: "2026-10-07T12:00:00.000Z", values: { rules: [rule] } };
    await put("cmsSettings/story-ctas", { schemaVersion: 2, version: 2, values: { rules: [] }, published });
    const read = await readPublishedFixture();
    expect(read.joinedRecords).toHaveLength(1);
    expect(read.joinedRecords[0]).toMatchObject({ id: "cta-weekly", approvedLibraryVersion: { title: "Weekly reporting", signupUrl: "https://example.org/newsletter" } });
    expect(read.joinedRecords[0].approvedLibraryVersion.imageAssetId).toBeUndefined();
    expect(read.document.published.blocks).toEqual(value.published.blocks);
    expect(JSON.stringify(read)).not.toContain("Private draft newsletter");
    const cardOnly = await readerModule.readPublishedPost({ firestore: db, slug: "shadow-fixture", now, cardsOnly: true });
    expect(cardOnly.joinedRecords).toEqual([]);
    await db.doc("cmsSettings/story-ctas").update({ "published.values.rules": [{ ...rule, enabled: false }] });
    expect((await readPublishedFixture()).joinedRecords).toEqual([]);
  });

  it("keeps an authored newsletter block while an opted-out story omits global CTA cards", async () => {
    const value = document();
    value.published.metadata.disableStoryCtas = true;
    value.published.blocks.push({ id: "authored-newsletter", type: "newsletter_signup", visible: true, order: 1,
      data: { heading: "From this story", newsletterIds: ["authored-weekly"] } });
    await put("cmsPosts/reader-fixture", value);
    for (const [id, title] of [["authored-weekly", "Authored weekly"], ["automatic-weekly", "Automatic weekly"]]) {
      const approved = { type: "newsletter", status: "approved", version: 2, title,
        signupUrl: `https://example.org/${id}`, body: { type: "doc", content: [] } };
      await put(`cmsPosts/${id}`, { ...approved, status: "draft", version: 3, title: `Private ${title}` });
      await put(`cmsVersionHistory/${id}-approval`, { collection: "cmsPosts", documentId: id, action: "approve", after: approved });
    }
    const rule = { id: "automatic-weekly", label: "Automatic newsletter", enabled: true, target: { contentTypes: ["post"] },
      position: { kind: "end" }, content: { type: "newsletter_signup", data: { newsletterIds: ["automatic-weekly"] } } };
    await put("cmsSettings/story-ctas", { schemaVersion: 2, version: 2, values: { rules: [] }, published: {
      schemaVersion: 2, sourceVersion: 1, publishedAt: "2026-10-07T12:00:00.000Z", values: { rules: [rule] },
    } });

    const read = await readPublishedFixture();
    expect(read.document.published.metadata.disableStoryCtas).toBe(true);
    expect(read.document.published.blocks).toEqual(value.published.blocks);
    expect(read.joinedRecords.map((record: { id: string }) => record.id)).toEqual(["authored-weekly"]);
    expect(read.joinedRecords[0].approvedLibraryVersion.title).toBe("Authored weekly");
    expect(JSON.stringify(read)).not.toMatch(/Automatic weekly|Private Authored weekly/);
  });

  it("keeps published Posts available when a built-in Page has an unmigrated block-only snapshot", async () => {
    await put("cmsPosts/reader-fixture", document());
    // The publisher's legacy Page fixture has no document-level publishAt.
    await put("cmsPages/contact", { status: "published", template: "genericPage",
      published: { blocks: [], publishedAt: "2026-10-07T12:00:00.000Z", publishedBy: "Private actor" } });
    const result = await readPublishedFixture();
    expect(result.document.published.sourceVersion).toBe(7);
    expect(result.navigationPages).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("Private actor");
  });

  it("uses the publisher fallback for missing, unpublished or invalid chrome", async () => {
    await put("cmsPosts/reader-fixture", document());
    expect((await readPublishedFixture() as any).settings).toEqual([]);
    await put("cmsSettings/public-site-chrome", { version: 1, values: { newsletterLabel: "Private draft" } });
    await put("cmsSettings/site-navigation", { version: 1, published: { schemaVersion: 1,
      sourceVersion: 1, publishedAt: now.toISOString(), values: { header: "invalid" } } });
    expect((await readPublishedFixture() as any).settings).toEqual([]);
  });

  it.each([
    ["draft-only", { publiclyVisible: false, published: null }],
    ["withdrawn", { publiclyVisible: false }],
    ["future", { published: { ...fixture.document.published, publishedAt: "2026-10-08T12:00:00Z" } }],
  ])("returns no published data for %s", async (_name, overrides) => {
    await put("cmsPosts/reader-fixture", document(overrides));
    expect(await readFixture()).toEqual({ kind: "not-found" });
  });
  it("returns not found for an unknown slug and gone for a deleted snapshot", async () => {
    expect(await readFixture()).toEqual({ kind: "not-found" });
    await put("cmsPosts/reader-fixture", document({ deleted: true, publiclyVisible: false }));
    expect(await readFixture()).toEqual({ kind: "gone" });
  });
  it("requires explicit public visibility even for a legacy published record", async () => {
    const value = document({ status: "published" });
    delete (value as any).publiclyVisible;
    await put("cmsPosts/reader-fixture", value);
    expect(await readFixture()).toEqual({ kind: "not-found" });
  });
  it("preserves an absent legacy video public copy through the published Post projector", async () => {
    const value: any = document();
    const video = { id: "legacy-video", type: "video", order: 1, visible: true,
      data: { sourceId: "video-library", assetId: "legacy-video", title: "Legacy clip" } };
    value.published.blocks.push(video);
    await put("cmsPosts/reader-fixture", value);
    const result: any = await readPublishedFixture();
    expect(result.document.published.blocks[1].data).toEqual(video.data);
    expect(result.document.published.blocks[1].data).not.toHaveProperty("public");
    const projected = projectPublishedPostRead(result, "shadow-fixture", "a".repeat(40), now);
    expect(projected?.posts[0].blocks[1].data).toEqual(video.data);
  });
  it("reports a version fault as a reader refusal", async () => {
    await put("cmsPosts/reader-fixture", document({ publicSourceVersion: 9 }));
    await expectRefusal("reader_invalid_version");
  });
  it.each([{ publicSourceVersion: 9 }, { version: 6 }])("fails closed on an inconsistent source version %j", async overrides => {
    await put("cmsPosts/reader-fixture", document(overrides));
    await expectRefusal("reader_invalid_version");
  });
  it("does not let another record kind claim a Post namespace", async () => {
    await put("cmsPosts/reader-fixture", document());
    await put("cmsPosts/reader-program", document({ published: {
      ...fixture.document.published, metadata: { ...fixture.document.published.metadata, type: "program" } } }));
    await put("cmsPosts/reader-event", document({ published: {
      ...fixture.document.published, metadata: { ...fixture.document.published.metadata, type: "event", slug: "event-route",
        previousSlugs: ["shadow-fixture"] } } }));
    expect((await readPublishedFixture()).document.id).toBe("reader-fixture");
  });
  it("refuses collisions with another canonical owner or retired alias", async () => {
    await put("cmsPosts/reader-fixture", document());
    await put("cmsPosts/reader-collision", document());
    await expectRefusal("reader_ambiguous_route");
    await db.doc("cmsPosts/reader-collision").set(document({ published: {
      ...fixture.document.published, metadata: { ...fixture.document.published.metadata,
        slug: "renamed-post", previousSlugs: ["shadow-fixture"] } } }));
    await expectRefusal("reader_ambiguous_route");
  });
  it("returns only validated public media and refuses missing or retired media", async () => {
    await put("cmsPosts/reader-fixture", document({ published: { ...fixture.document.published,
      metadata: { ...fixture.document.published.metadata, heroImage: "reader-image" },
      blocks: [...fixture.document.published.blocks, { id: "required-body-image", type: "image", visible: true, order: 1,
        data: { assetId: "reader-image", alt: "County meeting" } }] } }));
    await expectRefusal("reader_media_ineligible");
    const media = { url: "https://media.njpbs.org/cms-media/station/reader.webp", altText: "Public alt",
      mimeType: "image/webp", width: 1200, height: 800 };
    await put("media_assets/reader-image", { ...media, lifecycle: "active", source: "site_seed", privateKey: "Private object" });
    await put("media_assets_public/reader-image", media);
    expect((await readPublishedFixture()).assets).toEqual([{ id: "reader-image", url: media.url, mimeType: "image/webp", width: 1200, height: 800 }]);
    await db.doc("media_assets/reader-image").update({ lifecycle: "tombstoned" });
    await expectRefusal("reader_media_ineligible");
  });
  it.each(["legacy", "image"])("omits a missing or retired %s lead-only image without refusing the Post", async kind => {
    await put("cmsPosts/reader-fixture", document({ published: { ...fixture.document.published,
      metadata: { ...fixture.document.published.metadata, heroImage: "reader-image",
        ...(kind === "image" ? { leadMedia: { kind: "image", data: { assetId: "reader-image", alt: "County meeting" } } } : {}) },
    } }));
    expect((await readPublishedFixture()).assets).toEqual([]);
    await put("media_assets/reader-image", { lifecycle: "tombstoned", source: "site_seed", mimeType: "image/webp" });
    expect((await readPublishedFixture()).assets).toEqual([]);
  });

  it.each(["legacy", "image"])("reads current %s lead credit, keeps frozen captions private-safe, and rejects stale pairs or lost readiness", async kind => {
    const value = document({ heroImageCaption: "Private draft caption", published: { ...fixture.document.published,
      metadata: { ...fixture.document.published.metadata, heroImage: "reader-image", heroImageCaption: "Frozen caption",
        ...(kind === "image" ? { leadMedia: { kind: "image", data: { assetId: "reader-image", alt: "County meeting" } } } : {}) },
    } });
    await put("cmsPosts/reader-fixture", value);
    const media = { url: "https://media.njpbs.org/cms-media/station/reader.webp", altText: "Library alt", credit: "First credit",
      mimeType: "image/webp", width: 1200, height: 800, source: "upload", lifecycle: "active", description: "Private description", storageKey: "Private key" };
    await put("media_assets/reader-image", media);
    await put("media_assets_public/reader-image", mediaContract.mediaProjection(media));
    await put("system/publicDeployment", { ...deployment.initialPublicDeploymentPointer(), activeGeneration: 1,
      activeDeploymentId: "11111111-1111-4111-8111-111111111111", activeCommitSha: "a".repeat(40),
      lastReservedGeneration: 1, newestEligibleGeneration: 1, newestEligibleBuildBatchId: "baseline", mediaLifecycleReady: true });
    for (const credit of ["First credit", "Changed <credit> & photographer", null]) {
      const updated = { ...media, credit };
      await db.doc("media_assets/reader-image").set(updated);
      if (credit !== "First credit") await expectRefusal("reader_media_ineligible");
      await db.doc("media_assets_public/reader-image").set(mediaContract.mediaProjection(updated));
      const result = await readPublishedFixture();
      expect(result.assets[0].credit).toBe(credit ?? undefined);
      expect(result.document.published.metadata.heroImageCaption).toBe("Frozen caption");
      expect(JSON.stringify(result)).not.toMatch(/Private|description|storageKey|Library alt/);
    }
    await db.doc("system/publicDeployment").update({ mediaLifecycleReady: false });
    await expectRefusal("reader_media_fence");
  });
});

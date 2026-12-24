import { createRequire } from "node:module";
import { beforeEach, expect, it } from "vitest";
import { indexSpotlightAuthors } from "../../scripts/index-spotlight-authors.mjs";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

const require = createRequire(import.meta.url);
const { archiveAuthorPaths, authorDocuments, readArchiveAuthor } = require("../../functions/lib/spotlight-authors.js");
const { createNoBuildPostConfirmationHandler } = require("../../functions/no-build-post-confirmation.js");
const firestore = isolatedFirestore("spotlight-authors");
const map = {
  same: { "Ann B. Reed": "Ann Reed" },
  staff: { "Lee Park": "lee-park", "Max J. Cole": "max-cole" },
};
const story = (number, ...names) => ({
  slug: `story-${number}`,
  published: { metadata: { title: `Story ${number}`, date: `2020-01-${String((number % 28) + 1).padStart(2, "0")}`,
    slug: `story-${number}`, credits: names.map(name => ({ kind: "custom", name })) } },
});
const save = (number, ...names) => firestore.doc(`spotlightArchiveStories/wp-example-news-${number}`).set(story(number, ...names));

beforeEach(() => clearEmulatorFirestore(
  `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${firestore.projectId}/databases/(default)/documents`,
  { method: "DELETE" }));

it("sends the other addresses of a person to the right page", async () => {
  await Promise.all([save(1, "Ann B. Reed"), save(2, "Max J. Cole")]);
  await firestore.doc("cmsAuthorSlugs/max-cole").set({});
  expect(await indexSpotlightAuthors({ firestore, map, apply: true })).toMatchObject({ authors: 2 });
  expect(await readArchiveAuthor(firestore, "/authors/ann-b-reed/")).toEqual({ moved: "/authors/ann-reed/" });
  expect(await readArchiveAuthor(firestore, "/authors/max-j-cole/")).toEqual({ moved: "/authors/max-cole/" });
  expect(await readArchiveAuthor(firestore, "/authors/ann-b-reed/2/")).toBeNull();
});

it("lists a person's stories on one page, and keeps organizations and staff pages out of it", async () => {
  await Promise.all([save(1, "Ann Reed"), save(2, "Ann B. Reed", "Lee Park"), save(3, "WNYC"), save(4, "Cole O’Dea, Example Radio")]);
  await firestore.doc("cmsAuthorSlugs/lee-park").set({});
  expect(await indexSpotlightAuthors({ firestore, map, apply: true })).toEqual({ stories: 4, authors: 3, staff: 1 });
  expect(await readArchiveAuthor(firestore, "/authors/ann-reed/")).toMatchObject({
    name: "Ann Reed", total: 2, page: 1, pages: 1, stories: [{ title: "Story 2" }, { title: "Story 1" }] });
  expect(await readArchiveAuthor(firestore, "/authors/lee-park/")).toEqual({ moved: "/authors/lee-park/njspotlight/", temporary: true });
  expect(await readArchiveAuthor(firestore, "/authors/lee-park/njspotlight/")).toMatchObject({ total: 1 });
  expect(await readArchiveAuthor(firestore, "/authors/cole-odea-example-radio/")).toMatchObject({ total: 1 });
  for (const path of ["/authors/ann-reed/1/", "/authors/ann-reed/2/", "/authors/ann-reed/njspotlight/", "/authors/wnyc/"])
    expect(await readArchiveAuthor(firestore, path)).toBeNull();
});

it("lists one of two equal stories, and the other when staff remove the first", async () => {
  const same = (number, title, date) => firestore.doc(`spotlightArchiveStories/wp-example-news-${number}`).set({ slug: `story-${number}`,
    published: { metadata: { title, date, slug: `story-${number}`, credits: [{ kind: "custom", name: "Ann Reed" }] } } });
  await Promise.all([same(1000, "rail ", "2012-01-02"), same(999, "Rail", "2012-01-02"), same(998, "Rail", "2012-01-03"), same(997, "Road", "2012-01-02")]);
  await indexSpotlightAuthors({ firestore, map, apply: true });
  const slugs = async () => (await readArchiveAuthor(firestore, "/authors/ann-reed/")).stories.map(({ slug }) => slug);
  expect(await slugs()).toEqual(["story-998", "story-997", "story-999"]);
  await firestore.doc("cmsPosts/wp-example-news-999").set({ firstPublishedAt: "2026-01-01", publiclyVisible: false });
  expect(await slugs()).toEqual(["story-998", "story-1000", "story-997"]);
});

it("shows what readers see of a story that staff edited or removed", async () => {
  await Promise.all([1, 2, 3].map(number => save(number, "Ann Reed")));
  await indexSpotlightAuthors({ firestore, map, apply: true });
  const post = (number, fields) => firestore.doc(`cmsPosts/wp-example-news-${number}`).set(fields);
  await post(1, { firstPublishedAt: "2026-01-01", publiclyVisible: false });
  await post(2, { firstPublishedAt: "2026-01-01", publiclyVisible: true,
    published: { metadata: { title: "New title", slug: "story-2" } } });
  await post(3, { status: "draft" });
  const { stories } = await readArchiveAuthor(firestore, "/authors/ann-reed/");
  expect(stories.map(({ title }) => title)).toEqual(["Story 3", "New title"]);
  // The next run counts without the removed story, and without a Post that a staff page lists.
  await post(3, { firstPublishedAt: "2026-01-01", publiclyVisible: true,
    published: { metadata: { title: "Story 3", date: "2020-01-04", slug: "story-3",
      credits: [{ kind: "registered", authorId: "au_1", displayName: "Lee Park" }] } } });
  await post(2, { firstPublishedAt: "2026-01-01", publiclyVisible: true,
    published: { metadata: { title: "New title", date: "2020-01-03", slug: "story-2", credits: [{ kind: "custom", name: "Ann Reed" }] } } });
  expect(await indexSpotlightAuthors({ firestore, map, apply: true })).toMatchObject({ stories: 2, authors: 1 });
  expect(await readArchiveAuthor(firestore, "/authors/ann-reed/")).toMatchObject({ total: 1 });
});

it("keeps the archive copy until staff publish the Post that replaces it", async () => {
  await save(1, "Ann Reed");
  await firestore.doc("wordpressArchivePosts/wp-example-news-1").set({ postId: "post-1" });
  const target = (publiclyVisible, metadata) => firestore.doc("cmsPosts/post-1").set({
    firstPublishedAt: "2020-01-01", publiclyVisible, published: { metadata: { title: "NJ PBS title", slug: "nj-pbs", date: "2020-01-02", ...metadata } } });
  const titles = async () => (await readArchiveAuthor(firestore, "/authors/ann-reed/")).stories.map(({ title }) => title);
  await firestore.doc("cmsPosts/post-1").set({ status: "draft", publiclyVisible: false });
  await indexSpotlightAuthors({ firestore, map, apply: true });
  expect(await titles()).toEqual(["Story 1"]);
  await target(true, { credits: [{ kind: "custom", name: "Lee Park" }] });
  expect(await indexSpotlightAuthors({ firestore, map, apply: true })).toMatchObject({ stories: 1, staff: 0 });
  expect(await titles()).toEqual(["Story 1"]);
  await target(true, { spotlightNews: true, credits: [{ kind: "custom", name: "Ann Reed" }] });
  expect(await titles()).toEqual(["NJ PBS title"]);
  // Staff unpublish the Post made from the story when the NJ PBS Post replaces it.
  await firestore.doc("cmsPosts/wp-example-news-1").set({ firstPublishedAt: "2026-01-01", publiclyVisible: false });
  expect(await titles()).toEqual(["NJ PBS title"]);
  await target(false, { spotlightNews: true });
  expect(await titles()).toEqual([]);
});

it("follows a publish, a corrected byline and an unpublish without another index run", async () => {
  await Promise.all([save(1, "Ann B. Reed"), save(2, "Ann Reed"), save(3, "Lee Park")]);
  await Promise.all(["lee-park", "new-hire"].map(slug => firestore.doc(`cmsAuthorSlugs/${slug}`).set({})));
  await indexSpotlightAuthors({ firestore, map, apply: true });
  const id = "wp-example-news-1";
  const confirm = async (postId, before = "pending") => createNoBuildPostConfirmationHandler({ firestore, archiveAuthors: true })({
    params: { queueId: "q" }, data: {
      before: { data: () => ({ status: before }) },
      after: { data: () => ({ transport: "post-no-build-v1", status: "success", noBuildPost: { postId } }) } } });
  const publish = (publiclyVisible, ...names) => firestore.doc(`cmsPosts/${id}`).set({ ...story(1, ...names), firstPublishedAt: "2026-01-01", publiclyVisible });
  const totals = async () => Object.fromEntries((await firestore.collection("spotlightArchiveAuthors").get()).docs
    .filter(doc => doc.data().total).map(doc => [doc.id, doc.data().total]));

  // The old spelling leads to one person, a new name gets a page, and a staff address stays untouched.
  await publish(true, "Ann B. Reed", "Cole Dean", "New Hire");
  await confirm(id);
  expect(await totals()).toEqual({ "ann-reed": 2, "cole-dean": 1, "lee-park": 1 });
  expect(await archiveAuthorPaths(firestore)).toEqual(["/authors/ann-reed/"]);
  await publish(true, "Lee Park", "Ann Reed.");
  await confirm(id, "success");
  expect(await totals()).toEqual({ "ann-reed": 2, "cole-dean": 1, "lee-park": 1 });
  await confirm(id);
  await confirm(id);
  expect(await totals()).toEqual({ "ann-reed": 1, "lee-park": 2 });
  expect(await archiveAuthorPaths(firestore)).toEqual(["/authors/lee-park/njspotlight/"]);
  await publish(false, "Lee Park");
  await confirm(id);
  expect(await totals()).toEqual({ "ann-reed": 1, "lee-park": 1 });

  // An NJ PBS Post that replaces a story takes the story's row with it.
  await firestore.doc("wordpressArchivePosts/wp-example-news-2").set({ postId: "post-1" });
  await firestore.doc("cmsPosts/post-1").set({ firstPublishedAt: "2020-01-01", publiclyVisible: true, published: { metadata: {
    title: "NJ PBS title", slug: "nj-pbs", date: "2020-01-02", spotlightNews: true, credits: [{ kind: "custom", name: "Cole Dean" }] } } });
  await confirm("post-1");
  await confirm("post-without-a-story");
  expect(await readArchiveAuthor(firestore, "/authors/ann-b-reed/")).toBeNull();
  expect(await totals()).toEqual({ "cole-dean": 1, "lee-park": 1 });
  expect(await readArchiveAuthor(firestore, "/authors/cole-dean/")).toMatchObject({ stories: [{ slug: "nj-pbs" }] });
});

it("divides many stories over pages and refuses an address with two owners", async () => {
  await Promise.all(Array.from({ length: 51 }, (_, number) => save(number, "Ann Reed")));
  await indexSpotlightAuthors({ firestore, map, apply: true });
  const second = await readArchiveAuthor(firestore, "/authors/ann-reed/2/");
  expect([second.page, second.pages, second.stories.length]).toEqual([2, 2, 1]);
  const rows = [{ id: "a", title: "A", date: "", slug: "a", names: ["Ann Reed", "Ann Reed."] }];
  expect(() => authorDocuments(rows, {}, new Set())).toThrow("Two authors");
  expect(() => authorDocuments([{ ...rows[0], names: ["Lee Park"] }], {}, new Set(["lee-park"]))).toThrow("staff list");
});

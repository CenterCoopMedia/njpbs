import { createRequire } from "node:module";
import { beforeEach, expect, it, vi } from "vitest";
import { fillSpotlightStories } from "../../scripts/fill-spotlight-stories.mjs";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

const require = createRequire(import.meta.url);
const { createNoBuildPostConfirmationHandler } = require("../../functions/no-build-post-confirmation.js");
const { saveStories } = require("../../functions/lib/spotlight-stories.js");
const firestore = isolatedFirestore("spotlight-stories");
const ID = "wp-example-news-1";
const text = (value, ...marks) => ({ type: "text", text: value, marks });
const paragraph = (...content) => ({ type: "paragraph", content });
const block = (type, data, rest) => ({ type, data, ...rest });
const published = (fields, blocks = []) => ({ published: { blocks, metadata: {
  title: "Story", slug: "story-1", date: "2020-01-02", summary: "Short", credits: [{ kind: "custom", name: "Ann Reed" }], ...fields } } });
const archive = (id, postType, ...story) => firestore.doc(`spotlightArchiveStories/${id}`).set({
  slug: "story-1", record: { postType, postDateUtc: "2020-01-02T05:00:00Z" }, ...published(...story) });
const post = (id, publiclyVisible, ...story) => firestore.doc(`cmsPosts/${id}`).set({
  firstPublishedAt: "2026-01-01T10:00:00Z", publiclyVisible, ...published(...story) });

/** The database, as a list in memory. */
function database() {
  const rows = new Map();
  const save = async changes => {
    for (const { id, row } of changes) if (row) rows.set(id, row); else rows.delete(id);
    return rows.size;
  };
  return { rows, save, titles: () => Object.fromEntries([...rows].map(([id, { title }]) => [id, title])) };
}

beforeEach(() => clearEmulatorFirestore(
  `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${firestore.projectId}/databases/(default)/documents`,
  { method: "DELETE" }));

it("fills the database with the stories that readers see", async () => {
  await archive(ID, "post", { categories: ["Education"], tags: ["Schools"], leadMedia: { kind: "embed", data: {} } }, [
    block("prose", { content: { type: "doc", content: [
      paragraph(text("Wa"), text("ter", { type: "bold" }), { type: "hardBreak" }, text("rises")),
      { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("One"))] }, { type: "listItem", content: [paragraph(text("Two"))] }] },
    ] } }),
    block("image", { caption: "A river", alt: "Not text" }), block("image", {}),
    block("image_gallery", { images: [{ caption: "First" }, {}] }),
    block("html", { html: "<style>p{}</style><p>Table</p>" }),
    block("bio_card", { name: "Author box" }),
    block("prose", { content: { type: "doc", content: [paragraph(text("Hidden"))] } }, { visible: false }),
  ]);
  await archive("wp-example-news-2", "njt_video", {});
  await archive("wp-example-news-3", "post", {});
  await post("wp-example-news-3", false, {});
  await firestore.doc("wordpressArchivePosts/wp-example-news-2").set({ postId: "replacement", postType: "njt_video", postDateUtc: "2020-01-02T05:00:00Z" });
  await post("replacement", true, { spotlightNews: true, title: "Replacement" });
  await post("new-story", true, { spotlightNews: true, title: "New story" });
  await post("nj-pbs-story", true, { spotlightNews: false });
  const { rows, save, titles } = database();
  expect(await fillSpotlightStories({ firestore, save })).toEqual({ stories: 3, notShown: 1, applied: true });
  expect(titles()).toEqual({ [ID]: "Story", "wp-example-news-2": "Replacement", "new-story": "New story" });
  const { body, ...row } = rows.get(ID);
  expect(row).toEqual({ id: ID, slug: "story-1", title: "Story", date: "2020-01-02", byline: "Ann Reed", summary: "Short",
    publishedAt: "2020-01-02T05:00:00Z", modifiedAt: "2020-01-02T05:00:00Z", video: false, topics: ["Education", "Schools"] });
  expect(body.split(/\s+/).filter(Boolean)).toEqual(["Water", "rises", "One", "Two", "A", "river", "First", "Table"]);
  expect(rows.get("wp-example-news-2").video).toBe(true);
  expect(rows.get("new-story")).toMatchObject({ publishedAt: "2026-01-01T10:00:00Z", video: false });
  // A database with a story that readers do not see is an error, not a success.
  await save([{ id: "left-over", row: {} }]);
  await expect(fillSpotlightStories({ firestore, save })).rejects.toThrow("holds 4 stories");
});

it("follows each publish and each removal", async () => {
  await archive(ID, "post", {});
  const { save, titles } = database();
  await fillSpotlightStories({ firestore, save });
  const confirm = postId => createNoBuildPostConfirmationHandler({ firestore, saveStories: save })({
    params: { queueId: "q" }, data: { before: { data: () => ({ status: "pending" }) },
      after: { data: () => ({ transport: "post-no-build-v1", status: "success", noBuildPost: { postId } }) } } });
  await post(ID, true, { title: "Edited" });
  await confirm(ID);
  expect(titles()).toEqual({ [ID]: "Edited" });
  await post(ID, false, { title: "Edited" });
  await confirm(ID);
  expect(titles()).toEqual({});
  await firestore.doc(`wordpressArchivePosts/${ID}`).set({ postId: "replacement" });
  await post("replacement", true, { spotlightNews: true, title: "Replacement" });
  await confirm("replacement");
  await post("nj-pbs-story", true, {});
  await confirm("nj-pbs-story");
  expect(titles()).toEqual({ [ID]: "Replacement" });
});

it("sends the changes with the server credential, and repeats after a refusal", async () => {
  const fetchImpl = vi.fn(async () => Response.json({ total: 7 }));
  expect(await saveStories([{ id: ID, row: null }], { secret: "fixture-edge", fetchImpl })).toBe(7);
  const [url, { headers, body }] = fetchImpl.mock.calls[0];
  expect([url, headers["x-njpbs-cms-edge"], body]).toEqual([
    "https://dev-api.example.org/_internal/spotlight-stories", "fixture-edge", `[{"id":"${ID}","row":null}]`]);
  fetchImpl.mockResolvedValue(new Response(null, { status: 503 }));
  await expect(saveStories([], { secret: "fixture-edge", fetchImpl })).rejects.toThrow("answered 503");
});

import { createRequire } from "node:module";
import { beforeEach, expect, it, vi } from "vitest";
import { fillSpotlightStories } from "../../scripts/fill-spotlight-stories.mjs";
import { clearEmulatorFirestore, isolatedFirestore } from "../helpers/emulator-firestore.js";

const require = createRequire(import.meta.url);
const { createNoBuildPostConfirmationHandler } = require("../../functions/no-build-post-confirmation.js");
const { saveCurrentStories, saveStories } = require("../../functions/lib/spotlight-stories.js");
const firestore = isolatedFirestore("spotlight-stories");
const ID = "wp-example-news-1";
const text = (value, ...marks) => ({ type: "text", text: value, marks });
const paragraph = (...content) => ({ type: "paragraph", content });
const block = (type, data, rest) => ({ type, data, visible: true, ...rest });
const published = (fields, blocks = []) => ({ published: { blocks, metadata: {
  title: "Story", slug: "story-1", date: "2020-01-02", summary: "Short", credits: [{ kind: "custom", name: "Ann Reed" }], ...fields } } });
const archive = (id, postType, ...story) => firestore.doc(`spotlightArchiveStories/${id}`).set({
  slug: "story-1", record: { postType, postDateUtc: "2020-01-02T05:00:00Z",
    permalink: `https://www.njspotlightnews.org/2020/01/${id}/`, legacyPath: id === ID ? "/stories/20/0102/0001/" : null }, ...published(...story) });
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
  const file = { url: "https://media.example.org/a.jpg", mimeType: "image/jpeg", width: 900, height: 600 };
  const thumbnails = [{ url: "https://media.example.org/a-480.webp", width: 480, height: 320 }];
  await firestore.doc("spotlightArchiveMedia/lead").set({ record: { ...file, altText: "" } });
  await archive(ID, "post", { categories: ["Education"], tags: ["Schools"], leadMedia: { kind: "image", data: { assetId: "lead" } } }, [
    block("prose", { content: { type: "doc", content: [
      paragraph(text("Wa"), text("ter", { type: "bold" }), { type: "hardBreak" }, text("rises")),
      { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("One"))] }, { type: "listItem", content: [paragraph(text("Two"))] }] },
    ] } }),
    block("image", { caption: "A river", alt: "Not text" }), block("image", {}),
    block("image_gallery", { images: [{ caption: "First" }, {}] }),
    block("html", { html: "<style>p{}</style><p>Pe&ntilde;a <b>w</b>on</p><blockquote>Big</blockquote><blockquote>Day</blockquote>" }),
    block("data_table", { title: "Votes", csv: '"County"\n"Essex"' }),
    block("bio_card", { name: "Author box" }),
    block("prose", { content: { type: "doc", content: [paragraph(text("Hidden"))] } }, { visible: false }),
    { ...block("row", { columns: [1] }, { visible: false }), id: "row" },
    block("prose", { content: { type: "doc", content: [paragraph(text("In a hidden row"))] } }, { layout: { rowId: "row", column: 0 } }),
  ]);
  await archive("wp-example-news-2", "njt_video", {});
  await archive("wp-example-news-3", "post", {});
  await post("wp-example-news-3", false, {});
  await firestore.doc("wordpressArchivePosts/wp-example-news-2").set({ postId: "replacement", postType: "njt_video", postDateUtc: "2020-01-02T05:00:00Z" });
  await post("replacement", true, { spotlightNews: true, title: "Replacement",
    leadMedia: { kind: "embed", data: { url: "https://player.pbs.org/widget/partnerplayer/300/", title: "Replacement" } } });
  await firestore.doc("media_assets_public/own").set({ ...file, altText: "" });
  await firestore.doc("media_assets/own").set({ ...file, animated: false, thumbnails: [{ ...thumbnails[0], storageKey: "private" }] });
  // The small files of a moving picture do not move.
  await firestore.doc("media_assets_public/moving").set({ ...file, altText: "" });
  await firestore.doc("media_assets/moving").set({ ...file, animated: true, thumbnails });
  await post("new-story", true, { spotlightNews: true, title: "New story", leadMedia: { kind: "image", data: { assetId: "own" } } });
  await post("nj-pbs-story", true, { spotlightNews: false });
  // This story was a draft in Posts before the archive existed, so the archive has no copy.
  await firestore.doc("wordpressArchivePosts/wp-example-news-4").set({ postId: "early", postType: "post", postDateUtc: null });
  await post("early", true, { spotlightNews: true, title: "Early", leadMedia: { kind: "image", data: { assetId: "moving" } } });
  // The player of this video is gone, so it is an article.
  await archive("wp-example-news-5", "njt_video", { title: "No time" });
  await firestore.doc("spotlightArchiveStories/wp-example-news-5").update({
    "record.postDateUtc": null, "published.publishedAt": "2026-02-02T00:00:00Z" });
  const { rows, save, titles } = database();
  expect(await fillSpotlightStories({ firestore, save })).toEqual({ stories: 5, notShown: 1, applied: true });
  expect(titles()).toEqual({ [ID]: "Story", "wp-example-news-2": "Replacement", "new-story": "New story",
    "wp-example-news-4": "Early", "wp-example-news-5": "No time" });
  const { body, ...row } = rows.get(ID);
  expect(row).toEqual({ id: ID, guid: "https://www.njspotlightnews.org/?p=1", image: file, slug: "story-1", title: "Story", date: "2020-01-02", byline: "Ann Reed", summary: "Short",
    publishedAt: "2020-01-02T05:00:00Z", modifiedAt: "2020-01-02T05:00:00Z", video: false, categories: ["Education"], tags: ["Schools"],
    oldPaths: [`/2020/01/${ID}/`, "/stories/20/0102/0001/"] });
  expect(body.split(/\s+/).filter(Boolean)).toEqual(["Water", "rises", "One", "Two", "A", "river", "First", "Peña", "won", "Big", "Day", "Votes", "\"County\"", "\"Essex\""]);
  expect(rows.get("wp-example-news-2")).toMatchObject({ video: true, image: null,
    guid: "https://www.njspotlightnews.org/?post_type=njt_video&p=2" });
  expect(rows.get("wp-example-news-5")).toMatchObject({ publishedAt: "2026-02-02T00:00:00Z", video: false });
  expect(rows.get("new-story").image).toEqual({ ...file, thumbnails });
  expect(rows.get("wp-example-news-4").image).toEqual(file);
  expect(rows.get("new-story")).toMatchObject({ oldPaths: [], publishedAt: "2026-01-01T10:00:00Z", video: false,
    guid: "urn:njpbs:content:post:new-story" });
  // A database with a story that readers do not see is an error, not a success.
  await save([{ id: "left-over", row: {} }]);
  await expect(fillSpotlightStories({ firestore, save })).rejects.toThrow("holds 6 stories");
});

it("fills only the stories of a small load", async () => {
  await archive(ID, "post", {});
  await archive("wp-example-news-2", "post", { title: "Joined" });
  await archive("wp-example-news-3", "post", { title: "Old" });
  await post("replacement", true, { spotlightNews: true, title: "Replacement" });
  const { save, titles } = database();
  await fillSpotlightStories({ firestore, save });
  await archive(ID, "post", { title: "New title" });
  await archive("wp-example-news-3", "post", { title: "Not in this load" });
  await firestore.doc("wordpressArchivePosts/wp-example-news-2").set({ postId: "replacement" });
  const fill = only => fillSpotlightStories({ firestore, save, only });
  expect(await fill([ID, "wp-example-news-2"])).toEqual({ stories: 2, notShown: 0, applied: true });
  // The Post that a story joined has its row at the id of that story.
  expect(titles()).toEqual({ [ID]: "New title", "wp-example-news-2": "Replacement", "wp-example-news-3": "Old" });
  await expect(fill(["62"])).rejects.toThrow("Not the id of an archive story: 62");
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

it("does not bring back a story that staff remove during the save", async () => {
  await post(ID, true, {});
  const { save, titles } = database();
  let removed = false;
  await saveCurrentStories(firestore, [ID], async changes => {
    if (!removed) await post(ID, false, {});
    removed = true;
    return save(changes);
  });
  expect(titles()).toEqual({});
});

it("sends the changes with the server credential, and repeats after a refusal", async () => {
  const fetchImpl = vi.fn(async () => Response.json({ total: 7 }));
  expect(await saveStories([{ id: ID, row: null }], { secret: "fixture-edge", fetchImpl })).toBe(7);
  const [url, { headers, body }] = fetchImpl.mock.calls[0];
  expect([url, headers["x-njpbs-cms-edge"], body]).toEqual([
    "https://api.example.org/_internal/spotlight-stories", "fixture-edge", `[{"id":"${ID}","row":null}]`]);
  fetchImpl.mockResolvedValue(new Response(null, { status: 503 }));
  await expect(saveStories([], { secret: "fixture-edge", fetchImpl })).rejects.toThrow("answered 503");
  fetchImpl.mockResolvedValue(Response.json({ error: "The story wp-1 has no real date" }, { status: 422 }));
  await expect(saveStories([], { secret: "fixture-edge", fetchImpl })).rejects.toThrow("The story wp-1 has no real date");
});

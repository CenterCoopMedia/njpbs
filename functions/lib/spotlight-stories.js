"use strict";

// Keeps the small database of published NJ Spotlight stories right: the search, the feed and the
// sitemap read it. The API Worker holds it (cms-api/src/spotlight-stories.ts).
//
// Development only until the move is approved (#1395).

const { CMS_EDGE_HEADER } = require("./cms-edge");
const { IMPORT_RECORDS, STORIES, STORY_ID, bylineText, takenOver } = require("./spotlight-archive");

const API_ORIGIN = "https://dev-api.example.org";

const richText = (node) => {
  if (node.type === "text") return node.text;
  const children = node.content ?? [];
  // Words in two paragraphs or on two lines stay two words. A mark inside a word does not divide it.
  return children.map(richText).join(children.some(({ type }) => type === "text") ? "" : "\n") || "\n";
};

/** The words that a reader finds in a story. Author boxes and lists of other stories are not part of it. */
const BLOCK_TEXT = {
  prose: ({ content }) => richText(content),
  image: ({ caption }) => caption,
  image_gallery: ({ images }) => images.map(({ caption }) => caption).join("\n"),
  html: ({ html }) => html.replace(/<(style|script)\b[\s\S]*?<\/\1>|<[^>]*>/gi, " "),
};
const storyText = (blocks) =>
  blocks.map(({ type, visible, data }) => (visible === false ? "" : (BLOCK_TEXT[type]?.(data) ?? ""))).join("\n");

/** Each ID with the story that readers see now, or with null when they see none. */
async function storyChanges(firestore, ids) {
  const read = (paths) => (paths.length ? firestore.getAll(...paths.map((path) => firestore.doc(path))) : []);
  const [copies, own, records] = await Promise.all(
    [STORIES, "cmsPosts", IMPORT_RECORDS].map((collection) => read(ids.map((id) => `${collection}/${id}`))),
  );
  const targetIds = ids.map((id, index) => {
    const postId = records[index].data()?.postId;
    return postId && postId !== id ? postId : null;
  });
  const targets = new Map(
    (await read([...new Set(targetIds.filter(Boolean))].map((id) => `cmsPosts/${id}`))).map((doc) => [
      doc.id,
      doc.data(),
    ]),
  );
  return ids.map((id, index) => {
    const post = own[index].data();
    const target = targets.get(targetIds[index]);
    // A Post that staff wrote here has no archive copy. It counts while it is an NJ Spotlight story.
    const metadata = STORY_ID.test(id) ? takenOver(post, target) : takenOver(undefined, post);
    const source = [target, post].find((doc) => metadata && doc?.published?.metadata === metadata);
    const published = metadata === undefined ? copies[index].data()?.published : source?.published;
    if (!published) return { id, row: null };
    const { slug, title, date, credits, summary, leadMedia, categories = [], tags = [] } = published.metadata;
    const { postDateUtc, postType } = records[index].data() ?? copies[index].data()?.record ?? {};
    const publishedAt = postDateUtc ?? source.firstPublishedAt;
    return {
      id,
      row: {
        id,
        slug,
        title,
        date,
        byline: bylineText(credits),
        summary: summary ?? "",
        publishedAt,
        modifiedAt: source?.published.publishedAt ?? publishedAt,
        video: postType ? postType === "njt_video" : Boolean(leadMedia && leadMedia.kind !== "image"),
        topics: [...categories, ...tags],
        body: storyText(published.blocks),
      },
    };
  });
}

/** Saves the changes and returns the number of stories in the database. */
async function saveStories(changes, { secret, origin = API_ORIGIN, fetchImpl = fetch }) {
  const response = await fetchImpl(`${origin}/_internal/spotlight-stories`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: { "content-type": "application/json", [CMS_EDGE_HEADER]: secret },
    body: JSON.stringify(changes),
  });
  if (!response.ok) throw new Error(`The NJ Spotlight story database answered ${response.status}`);
  return (await response.json()).total;
}

/** Brings the row of one Post up to date after its publish or its removal. */
async function followStoryRow(firestore, postId, save) {
  const record = STORY_ID.test(postId)
    ? null
    : (await firestore.collection(IMPORT_RECORDS).where("postId", "==", postId).limit(1).get()).docs[0];
  await save(await storyChanges(firestore, [record?.id ?? postId]));
}

module.exports = { followStoryRow, saveStories, storyChanges };

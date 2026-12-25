"use strict";

// Keeps the small database of published NJ Spotlight stories right: the search, the feed and the
// sitemap read it. The API Worker holds it (cms-api/src/spotlight-stories.ts).
//
// Development only until the move is approved (#1395).

const { isDeepStrictEqual } = require("node:util");
const { CMS_EDGE_HEADER } = require("./cms-edge");
const { visibleLayoutBlocks } = require("./content-layout");
const { admittedMediaThumbnails } = require("./media-library");
const { readArchiveMedia } = require("./spotlight-archive-media");
const { IMPORT_RECORDS, STORIES, STORY_ID, bylineText, takenOver } = require("./spotlight-archive");
const { API_ORIGIN } = require("./spotlight-story-reader");

const richText = (node) => {
  if (node.type === "text") return node.text;
  const children = node.content ?? [];
  // Words in two paragraphs or on two lines stay two words. A mark inside a word does not divide it.
  return children.map(richText).join(children.some(({ type }) => type === "text") ? "" : "\n") || "\n";
};

const INLINE_ELEMENT =
  /^(a|abbr|b|bdi|bdo|big|cite|code|data|del|dfn|em|font|i|ins|kbd|mark|q|rp|rt|ruby|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var|wbr)$/;
/** Entities become letters, and an inline tag inside a word does not divide it. */
const htmlText = (node) => {
  if (node.nodeName === "#text") return node.value;
  if (["script", "style"].includes(node.nodeName)) return "";
  const text = (node.childNodes ?? []).map(htmlText).join("");
  return INLINE_ELEMENT.test(node.nodeName) ? text : `\n${text}\n`;
};

/** The words that a reader finds in a story. Author boxes and lists of other stories are not part of it. */
const BLOCK_TEXT = {
  prose: ({ content }) => richText(content),
  image: ({ caption }) => caption,
  embed: ({ caption }) => caption,
  image_gallery: ({ images }) => images.map(({ caption }) => caption).join("\n"),
  data_table: ({ title, csv }) => `${title}\n${csv}`,
  html: ({ html }) => htmlText(require("parse5").parseFragment(html)),
};
const storyText = (blocks) =>
  visibleLayoutBlocks(blocks)
    .map(({ type, data }) => BLOCK_TEXT[type]?.(data) ?? "")
    .join("\n");

const leadAssetId = ({ leadMedia, heroImage }) =>
  leadMedia === undefined && typeof heroImage === "string"
    ? heroImage
    : leadMedia?.kind === "image"
      ? leadMedia.data.assetId
      : null;

/** The ID that WordPress gave the story in the old feed. */
const oldGuid = (id, postType) =>
  `https://www.njspotlightnews.org/?${postType === "post" ? "" : `post_type=${postType}&`}p=${id.split("-").at(-1)}`;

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
  const stories = ids.map((id, index) => {
    const post = own[index].data();
    const target = targets.get(targetIds[index]);
    // A Post that staff wrote here has no archive copy. It counts while it is an NJ Spotlight story.
    const metadata = STORY_ID.test(id) ? takenOver(post, target) : takenOver(undefined, post);
    const source = [target, post].find((doc) => metadata && doc?.published?.metadata === metadata);
    const published = metadata === undefined ? copies[index].data()?.published : source?.published;
    return { published, source, record: records[index].data() ?? copies[index].data()?.record ?? {} };
  });
  const assetIds = [
    ...new Set(stories.flatMap(({ published }) => (published && leadAssetId(published.metadata)) || [])),
  ];
  const media = await readArchiveMedia(firestore, assetIds, firestore);
  const images = new Map(
    assetIds.map((assetId, index) => {
      const { privateSnapshot, publicSnapshot } = media[index];
      const { animated, thumbnails } = privateSnapshot.data() ?? {};
      // The small files do not move.
      return [assetId, { ...publicSnapshot.data(), thumbnails: animated === false ? thumbnails : [] }];
    }),
  );
  return ids.map((id, index) => {
    const { published, source, record } = stories[index];
    if (!published) return { id, row: null };
    const { slug, title, date, credits, summary, leadMedia, categories = [], tags = [] } = published.metadata;
    const { postDateUtc, postType, permalink, legacyPath } = record;
    const image = images.get(leadAssetId(published.metadata));
    const thumbnails = admittedMediaThumbnails(image?.thumbnails);
    const publishedAt = postDateUtc ?? source?.firstPublishedAt ?? published.publishedAt;
    return {
      id,
      row: {
        id,
        guid: postType ? oldGuid(id, postType) : `urn:njpbs:content:post:${id}`,
        slug,
        title,
        date,
        byline: bylineText(credits),
        summary: summary ?? "",
        publishedAt,
        modifiedAt: source?.published.publishedAt ?? publishedAt,
        // A video entry of the old site whose player is gone is an article here.
        video: Boolean(leadMedia && leadMedia.kind !== "image") && (!postType || postType === "njt_video"),
        image: image?.url
          ? {
              url: image.url,
              mimeType: image.mimeType,
              width: image.width,
              height: image.height,
              ...(thumbnails.length ? { thumbnails } : {}),
            }
          : null,
        categories,
        tags,
        oldPaths: [permalink && new URL(permalink).pathname, legacyPath].filter(Boolean),
        body: storyText(published.blocks),
      },
    };
  });
}

/** Sends rows to the story database and returns the number of rows that it holds then. */
async function saveRows(name, rows, { secret, origin = API_ORIGIN, fetchImpl = fetch }) {
  const response = await fetchImpl(`${origin}/_internal/${name}`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: { "content-type": "application/json", [CMS_EDGE_HEADER]: secret },
    body: JSON.stringify(rows),
  });
  if (!response.ok) {
    const { error } = response.status === 422 ? await response.json() : {};
    throw new Error(error ?? `The NJ Spotlight story database answered ${response.status}`);
  }
  return (await response.json()).total;
}
const saveStories = (changes, target) => saveRows("spotlight-stories", changes, target);
/** The old addresses of files. */
const saveFiles = (changes, target) => saveRows("spotlight-files", changes, target);

/**
 * Saves the present state of these stories. A publish or a removal can come between the read and
 * the save, also from another run, so this reads again until the saved state is still the present one.
 */
async function saveCurrentStories(firestore, ids, save) {
  let changes = await storyChanges(firestore, ids);
  for (let attempt = 0; attempt < 5; attempt++) {
    const total = await save(changes);
    const current = await storyChanges(firestore, ids);
    if (isDeepStrictEqual(current, changes)) return { total, shown: current.filter(({ row }) => row).length };
    changes = current;
  }
  throw new Error("The NJ Spotlight stories changed during each save");
}

/** Brings the row of one Post up to date after its publish or its removal. */
async function followStoryRow(firestore, postId, save) {
  const record = STORY_ID.test(postId)
    ? null
    : (await firestore.collection(IMPORT_RECORDS).where("postId", "==", postId).limit(1).get()).docs[0];
  await saveCurrentStories(firestore, [record?.id ?? postId], save);
}

module.exports = { followStoryRow, saveCurrentStories, saveFiles, saveStories };

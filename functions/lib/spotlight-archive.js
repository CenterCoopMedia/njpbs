"use strict";

// The NJ Spotlight archive: stories that readers can open and staff can find, kept out of
// `cmsPosts` because Boardwalk and the public build read every Post. "Edit" copies a story
// into Posts at the same address. The Post then serves that address once it is published.
//
// Development only until management approves the move (#1395).

const { readPublishedPost } = require("../published-post-reader");
const { collectWorkingMediaUsage, prepareMediaUsageWrite } = require("./media-usage");
const { hasCapability } = require("./rbac");
const { addToLibrary, readArchiveMedia } = require("./spotlight-archive-media");
const { readFieldsInTransaction } = require("./transaction-field-read");

const STORIES = "spotlightArchiveStories";
const INDEX = "spotlightArchiveIndex";
const IMPORT_RECORDS = "wordpressArchivePosts";
const INDEX_BYTES = 900_000;
const PAGE_SIZE = 50;
const LIBRARY_FULL = "The media library is full. Delete files that nobody uses, then try again.";
const STORY_ID = /^wp-[a-z0-9][a-z0-9._-]{0,63}-\d{1,20}$/;

const spotlightArchiveEnabled = () => process.env.CMS_DEPLOYMENT_ENVIRONMENT === "development";

const maySearchArchive = (principal) =>
  hasCapability(principal, "content.view") || hasCapability(principal, "content.create");

const fold = (text) =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[‘’′]/g, "'").replace(/[“”″]/g, '"').toLowerCase();

const bylineText = (credits = []) => credits.map(({ name }) => name).join(", ");

/** One search row: id, title, date, byline and address. */
const indexRow = (id, { metadata }) => [id, metadata.title, metadata.date, bylineText(metadata.credits), metadata.slug];

/** The documents that hold the search rows, newest story first, each below the 1 MiB limit. */
function indexDocuments(rows) {
  const sorted = [...rows].sort((a, b) => b[2].localeCompare(a[2]) || a[0].localeCompare(b[0]));
  const parts = [];
  let bytes = INDEX_BYTES;
  for (const row of sorted.map((value) => JSON.stringify(value))) {
    bytes += Buffer.byteLength(row) + 1;
    if (bytes > INDEX_BYTES) {
      parts.push([]);
      bytes = Buffer.byteLength(row) + 1;
    }
    parts.at(-1).push(row);
  }
  return parts.map((part, number) => ({ part: number, rows: `[${part.join()}]` }));
}

let cached = null;
async function indexRows(firestore) {
  const state = (await firestore.doc(`${INDEX}/state`).get()).data();
  if (!state?.revision) return [];
  if (cached?.revision !== state.revision) {
    const found = await firestore.collection(`${INDEX}/state/parts`).where("revision", "==", state.revision).get();
    const parts = found.docs.map((doc) => doc.data()).sort((a, b) => a.part - b.part);
    // An import that finished between the two reads removed these parts.
    if (parts.length !== state.parts) throw new ArchiveError(503, "The archive is being updated. Try again.");
    const rows = parts.flatMap((part) => JSON.parse(part.rows));
    cached = { revision: state.revision, rows: rows.map((row) => ({ row, text: fold(`${row[1]} ${row[3]}`) })) };
  }
  return cached.rows;
}

/** The Post that holds this story when it replaced an NJ PBS copy of the same story. */
const replacedPost = (id, record) => {
  const postId = record.data()?.postId;
  return postId && postId !== id ? postId : null;
};

/** Every word must be in the title or the byline. Dates are inclusive calendar days. */
async function searchArchive(firestore, { query = "", from = "", to = "", page = 1 }) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const found = (await indexRows(firestore)).filter(
    ({ row, text }) => (!from || row[2] >= from) && (!to || row[2] <= to) && words.every((word) => text.includes(word)),
  );
  const shown = found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(({ row }) => row);
  const read = (collection, field) =>
    shown.length
      ? firestore.getAll(...shown.map(([id]) => firestore.doc(`${collection}/${id}`)), { fieldMask: [field] })
      : [];
  const [posts, records] = await Promise.all([read("cmsPosts", "status"), read(IMPORT_RECORDS, "postId")]);
  return {
    total: found.length,
    page,
    pageSize: PAGE_SIZE,
    stories: shown.map(([id, title, date, byline, slug], index) => ({
      id,
      title,
      date,
      byline,
      slug,
      inPosts: posts[index].exists || replacedPost(id, records[index]) !== null,
    })),
  };
}

/** The draft that staff edit: the story's fields and blocks as readers see them now. */
function draftFromArchive(id, { published }, { now, actor }) {
  return {
    ...published.metadata,
    id,
    status: "draft",
    version: 1,
    contentVersion: 1,
    previousSlugs: [],
    publishAt: now,
    createdAt: now,
    createdBy: actor,
    updatedAt: now,
    updatedBy: actor,
    // Staff choose the section, as for other imported drafts.
    unassignedDraft: true,
    blocks: published.blocks,
  };
}

/** True when an archive story other than `id` holds this slug, so a new Post must not take it. */
async function archiveHoldsSlug(tx, firestore, slug, id) {
  if (!spotlightArchiveEnabled()) return false;
  const found = await tx.get(firestore.collection(STORIES).where("slug", "==", slug).limit(2));
  return found.docs.some((doc) => doc.id !== id);
}

class ArchiveError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function slugOwner(tx, firestore, slug, id) {
  const posts = firestore.collection("cmsPosts");
  const [current, previous] = await Promise.all([
    tx.get(posts.where("slug", "==", slug).limit(2)),
    tx.get(posts.where("previousSlugs", "array-contains", slug).limit(2)),
  ]);
  return [...current.docs, ...previous.docs].find((doc) => doc.id !== id);
}

const STORY_FIELDS = ["title", "summary", "date", "credits", "categories", "tags", "blocks"];

/**
 * The save that puts an NJ Spotlight story into the NJ PBS Post of the same story. The Post keeps
 * its address and its version history. An address cannot move between two Posts, because the
 * publishing records keep it with its Post.
 */
async function planReplacement(firestore, id, postId, baseVersion, { now = new Date().toISOString() } = {}) {
  if (!STORY_ID.test(id ?? "") || typeof postId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(postId))
    throw new ArchiveError(400, "Choose an NJ Spotlight story and the Post that it replaces.");
  const [story, own, target, record] = await firestore.getAll(
    ...[`${STORIES}/${id}`, `cmsPosts/${id}`, `cmsPosts/${postId}`, `${IMPORT_RECORDS}/${id}`].map((path) =>
      firestore.doc(path),
    ),
  );
  if (![story, own].some((copy) => copy.exists)) throw new ArchiveError(404, "This story is not in the archive.");
  if (target.data()?.type !== "post" || STORY_ID.test(postId))
    throw new ArchiveError(400, "Choose the NJ PBS Post of this story.");
  if (target.data().spotlightNews) throw new ArchiveError(409, "This Post already holds an NJ Spotlight story.");
  if (target.data().version !== baseVersion) throw new ArchiveError(409, "This Post changed. Load it again.");
  if (own.data()?.publiclyVisible) throw new ArchiveError(409, "Unpublish the NJ Spotlight copy first.");
  const source = own.exists
    ? own.data()
    : { ...story.data().published.metadata, blocks: story.data().published.blocks };
  const document = {
    ...Object.fromEntries(STORY_FIELDS.map((field) => [field, source[field]])),
    excerpt: source.excerpt ?? "",
    leadMedia: source.leadMedia ?? null,
    spotlightNews: true,
    ...(source.corrections ? { corrections: source.corrections } : {}),
  };
  const { assetIds } = collectWorkingMediaUsage({ collection: "cmsPosts", documentId: postId, document });
  if (!(await addToLibrary(firestore, assetIds, now))) throw new ArchiveError(409, LIBRARY_FULL);
  return { document, record: { ...(record.data() ?? story.data()?.record), postId } };
}

/**
 * Bind one story and one Post to each other before that Post is saved. When the save then fails,
 * the pair stays bound: the same request can be sent again, and no other story can take the Post.
 */
async function claimReplacement(firestore, id, record) {
  const records = firestore.collection(IMPORT_RECORDS);
  const ref = records.doc(id);
  await firestore.runTransaction(async (tx) => {
    const own = await tx.get(ref);
    const claims = await tx.get(records.where("postId", "==", record.postId).limit(2));
    const held = replacedPost(id, own);
    if ((held && held !== record.postId) || claims.docs.some((claim) => claim.id !== id))
      throw new ArchiveError(409, "This story or this Post already belongs to another replacement.");
    tx.set(ref, record);
  });
}

/** Copy one story into Posts. A second call returns the Post that the first one made. */
async function moveToPosts(firestore, id, user, { now = new Date().toISOString(), history, log }) {
  if (!STORY_ID.test(id ?? "")) throw new ArchiveError(400, "Choose an archive story.");
  const postRef = firestore.doc(`cmsPosts/${id}`);
  const draftOf = (story) => draftFromArchive(id, story.data(), { now, actor: user.uid });
  const usageOf = (draft) => collectWorkingMediaUsage({ collection: "cmsPosts", documentId: id, document: draft });
  // The draft below can use a file only when the library already holds it.
  const recordRef = firestore.doc(`${IMPORT_RECORDS}/${id}`);
  const [planned, existing] = await firestore.getAll(firestore.doc(`${STORIES}/${id}`), postRef);
  if (planned.exists && !existing.exists && !(await addToLibrary(firestore, usageOf(draftOf(planned)).assetIds, now)))
    throw new ArchiveError(409, LIBRARY_FULL);
  return firestore.runTransaction(async (tx) => {
    const [story, post, record] = await tx.getAll(firestore.doc(`${STORIES}/${id}`), postRef, recordRef);
    if (replacedPost(id, record)) return { id: replacedPost(id, record), created: false };
    if (post.exists) return { id, created: false };
    if (!story.exists) throw new ArchiveError(404, "This story is not in the archive.");
    const draft = draftOf(story);
    if (await slugOwner(tx, firestore, draft.slug, id))
      throw new ArchiveError(409, "Another Post uses this story's address. Change that Post's URL slug first.");
    const usage = await prepareMediaUsageWrite({
      firestore,
      transaction: tx,
      collection: "cmsPosts",
      documentId: id,
      state: "working",
      sourceVersion: 1,
      usage: usageOf(draft),
    });
    tx.create(postRef, draft);
    tx.set(usage.ref, usage.document);
    tx.set(recordRef, story.data().record);
    tx.create(firestore.collection("cmsVersionHistory").doc(), history(draft));
    tx.create(firestore.collection("admin_logs").doc(), log(draft));
    return { id, created: true };
  });
}

/**
 * What readers see of an archive story: the fields of the Post that took it over, null when staff
 * removed it, or undefined while the archive copy counts. `own` is the Post made from the story
 * and `target` the NJ PBS Post that replaces it as soon as staff publish the replacement.
 */
function takenOver(own, target) {
  if (target?.publiclyVisible && target.published.metadata.spotlightNews) return target.published.metadata;
  if (own?.firstPublishedAt) return own.publiclyVisible ? own.published.metadata : null;
  return target?.firstPublishedAt && !target.publiclyVisible ? null : undefined;
}

/** An archive copy in the form of a Post that readers can open. */
const readableCopy = (published) => ({
  status: "published",
  publiclyVisible: true,
  deleted: false,
  version: 1,
  published,
});

/**
 * The Posts at these ids, with what readers see now for each id that is an archive story: its
 * archive copy, the Post that took it over, or undefined when staff removed it.
 */
async function withArchiveStories(firestore, tx, ids, posts) {
  if (!spotlightArchiveEnabled() || !ids.some((id) => STORY_ID.test(id))) return posts;
  const all = (paths) => tx.getAll(...paths.map((path) => firestore.doc(path)));
  const records = await all(ids.map((id) => `${IMPORT_RECORDS}/${id}`));
  const targets = await all(ids.map((id, index) => `cmsPosts/${replacedPost(id, records[index]) ?? id}`));
  const copies = await readFieldsInTransaction(
    tx,
    ids.map((id) => firestore.doc(`${STORIES}/${id}`)),
    ["published.metadata", "published.sourceVersion", "published.publishedAt"],
  );
  return ids.map((id, index) => {
    if (!STORY_ID.test(id)) return posts[index];
    const target = replacedPost(id, records[index]) ? targets[index].data() : undefined;
    const metadata = takenOver(posts[index], target);
    if (metadata === undefined) return copies[index].exists ? readableCopy(copies[index].data().published) : undefined;
    return [target, posts[index]].find((post) => metadata && post?.published?.metadata === metadata);
  });
}

/** The title that readers see for each story, or null for a story that they cannot open. */
function readStoryTitles(firestore, ids) {
  return firestore.runTransaction(
    async (tx) => {
      const posts = await tx.getAll(...ids.map((id) => firestore.doc(`cmsPosts/${id}`)));
      const seen = await withArchiveStories(
        firestore,
        tx,
        ids,
        posts.map((post) => post.data()),
      );
      return Object.fromEntries(ids.map((id, index) => [id, seen[index]?.published?.metadata?.title ?? null]));
    },
    { readOnly: true },
  );
}

/**
 * The archive story at a slug as a published Post read, or null. Once staff publish the Post
 * made from a story, that Post alone decides what readers see, also after it is unpublished.
 * A story that a Post at another address replaced answers with that address.
 */
async function readArchiveStory(firestore, slug, now = new Date()) {
  const found = await firestore.collection(STORIES).where("slug", "==", slug).limit(2).get();
  if (found.size > 1) throw new Error("Two archive stories have the same address");
  if (found.empty) return null;
  const [doc] = found.docs;
  const [post, record] = await firestore.getAll(
    firestore.doc(`cmsPosts/${doc.id}`),
    firestore.doc(`${IMPORT_RECORDS}/${doc.id}`),
  );
  if (post.data()?.firstPublishedAt) return null;
  const replaced = replacedPost(doc.id, record);
  if (replaced) {
    // Until staff publish the replacement, readers still see the archive copy.
    const metadata = takenOver(undefined, (await firestore.doc(`cmsPosts/${replaced}`).get()).data());
    if (metadata === null) return null;
    if (metadata) return metadata.slug === slug ? null : { kind: "moved-story", slug: metadata.slug };
  }
  try {
    const read = await readPublishedPost({
      firestore,
      transaction: undefined,
      slug,
      now,
      documentId: doc.id,
      readMedia: (assetIds, tx) => readArchiveMedia(firestore, assetIds, tx),
      nextDocument: readableCopy(doc.data().published),
    });
    return read.kind === "published-post" ? read : null;
  } catch (error) {
    if (error.readerCode === "reader_ambiguous_route") return null;
    throw error;
  }
}

module.exports = {
  ArchiveError,
  IMPORT_RECORDS,
  INDEX,
  STORIES,
  STORY_ID,
  archiveHoldsSlug,
  bylineText,
  claimReplacement,
  draftFromArchive,
  indexDocuments,
  indexRow,
  maySearchArchive,
  moveToPosts,
  planReplacement,
  readArchiveStory,
  readStoryTitles,
  searchArchive,
  spotlightArchiveEnabled,
  takenOver,
  withArchiveStories,
};

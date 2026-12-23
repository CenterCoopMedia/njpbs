"use strict";

// Story lists (#351): a named, ordered set of Posts that every live member shows.
// The working copy is private. Only `published` reaches the public Post reader.

const { FieldPath } = require("firebase-admin/firestore");
const logger = require("firebase-functions/logger");
const { cmsOnRequest } = require("./lib/cms-edge");
const { db } = require("./lib/firebase");
const { requirePrincipal } = require("./lib/auth");
const { can, canEditContent, hasCapability } = require("./lib/rbac");
const { validateBoundedJsonRequest } = require("./lib/http-json");
const { authorizeContentRead, contentResource, mayReachContentRead } = require("./lib/content-authorization");
const { adminLogEntry, versionHistoryEntry, AUDIT_COLLECTIONS } = require("./lib/audit");
const { bumpPublicContextRevision } = require("./lib/public-context-revision");
const { publiclyVisible } = require("./lib/public-video-references");
const { parsePublishInstant } = require("./lib/publish-instant");
const { resolveDisplayDate } = require("./lib/editorial-dates");
const { STORY_LISTS_COLLECTION, STORY_LIST_MAX, storyListError, publishedStoryList } = require("./lib/story-list");

const MAX_LISTS = 500;
const MUTATION_ACTIONS = Object.freeze(["save", "publish", "unpublish", "remove"]);
const FIELDS = Object.freeze({
  list: ["action"],
  get: ["action", "id"],
  story: ["action", "postId"],
  save: ["action", "id", "baseVersion", "name", "postIds"],
  publish: ["action", "id", "baseVersion", "name", "postIds"],
  unpublish: ["action", "id", "baseVersion"],
  remove: ["action", "id", "baseVersion"],
});
const LIST_ID = /^[a-z0-9-]{16,64}$/;
const POST_ID = /^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/;
const STORY_FIELDS = [
  "type",
  "title",
  "status",
  "deleted",
  "publiclyVisible",
  "section",
  "createdBy",
  "unassignedDraft",
  "published.sourceVersion",
  "published.publishedAt",
  "published.metadata",
];

class StoryListError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function parseRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(FIELDS, body.action))
    throw new StoryListError(400, "Choose a story list action.");
  if (Object.keys(body).some((key) => !FIELDS[body.action].includes(key)))
    throw new StoryListError(400, "Unknown story list field.");
  if (body.action === "list") return body;
  if (body.action === "story") {
    if (typeof body.postId !== "string" || !POST_ID.test(body.postId))
      throw new StoryListError(400, "Choose a valid story.");
    return body;
  }
  if (typeof body.id !== "string" || !LIST_ID.test(body.id)) throw new StoryListError(400, "Choose a valid list.");
  if (body.action === "get") return body;
  if (!Number.isSafeInteger(body.baseVersion) || body.baseVersion < 0)
    throw new StoryListError(400, "Reload the list before you change it.");
  if (!["save", "publish"].includes(body.action)) return body;
  const name = typeof body.name === "string" ? body.name.trim() : body.name;
  const problem = storyListError({ name, postIds: body.postIds });
  if (problem) throw new StoryListError(400, problem);
  if (body.action === "publish" && body.postIds.length < 2)
    throw new StoryListError(400, "Add at least two stories before you publish the list.");
  return { ...body, name };
}

const sameContent = (left, right) =>
  Boolean(left && right) &&
  left.name === right.name &&
  left.postIds.length === right.postIds.length &&
  left.postIds.every((id, index) => id === right.postIds[index]);

function summary(id, stored) {
  const published = publishedStoryList(stored);
  return {
    id,
    name: stored.name,
    postIds: stored.postIds,
    version: stored.version,
    published: published !== null,
    unpublishedChanges: published !== null && !sameContent(stored, published),
  };
}

const postResource = (id, stored) => contentResource({ collection: "cmsPosts", documentId: id, stored });

function storyTitle(stored) {
  const title = stored?.published?.metadata?.title ?? stored?.title;
  return typeof title === "string" && title.trim() ? title.trim() : "Untitled story";
}

/** What Boardwalk shows for one member. A story that this person cannot open keeps its private title private. */
function storyRow(principal, id, stored, now) {
  if (!stored || stored.deleted || stored.type !== "post")
    return { id, title: "Story no longer available", state: "gone" };
  const publishedAt = parsePublishInstant(stored.published?.publishedAt);
  const live = Boolean(stored.published) && publiclyVisible(stored) && publishedAt !== null && publishedAt <= now;
  if (live) {
    const date = resolveDisplayDate(stored.published.metadata);
    return { id, title: storyTitle(stored), state: "live", ...(date ? { date } : {}) };
  }
  const readable = authorizeContentRead(principal, { exists: true, resource: postResource(id, stored) }).allowed;
  const title = typeof stored.title === "string" && stored.title.trim() ? stored.title.trim() : "Untitled story";
  return { id, title: readable ? title : "Story you cannot open", state: "not_live" };
}

async function readPosts(firestore, transaction, ids) {
  if (!ids.length) return new Map();
  const rows = await transaction.getAll(...ids.map((id) => firestore.doc(`cmsPosts/${id}`)), {
    fieldMask: STORY_FIELDS,
  });
  return new Map(rows.map((row) => [row.id, row.data()]));
}

async function detail(firestore, transaction, principal, id, stored, posts) {
  const known = posts ?? (await readPosts(firestore, transaction, stored.postIds));
  const now = Date.now();
  return {
    list: summary(id, stored),
    stories: stored.postIds.map((postId) => storyRow(principal, postId, known.get(postId), now)),
  };
}

/** Every story whose page can change needs the right for it, so one desk cannot change another desk's pages. */
function assertMayChange(principal, action, ids, posts) {
  const capability = action === "save" ? "content.edit.any" : "content.publish";
  if (!hasCapability(principal, capability))
    throw new StoryListError(
      403,
      action === "save"
        ? "You do not have permission to change story lists."
        : "You do not have permission to publish story lists.",
    );
  for (const id of ids) {
    const stored = posts.get(id);
    // A story that no longer exists has no page to protect. It must not stop a repair.
    if (!stored) continue;
    const resource = postResource(id, stored);
    if (!canEditContent(principal, resource) || !can(principal, capability, resource))
      throw new StoryListError(403, "This list has a story from an area that you cannot change.");
  }
}

/** A Post belongs to one list, so a reader never meets two lists on one page. */
async function assertOneListPerStory(firestore, transaction, id, postIds, posts) {
  if (!postIds.length) return;
  const lists = firestore.collection(STORY_LISTS_COLLECTION);
  const found = await Promise.all(
    ["postIds", "published.postIds"].map((field) => transaction.get(lists.where(field, "array-contains-any", postIds))),
  );
  for (const row of found.flatMap((result) => result.docs)) {
    if (row.id === id) continue;
    const other = row.data();
    const postId = postIds.find((value) => other.postIds.includes(value));
    if (postId)
      throw new StoryListError(
        409,
        `“${storyTitle(posts.get(postId))}” is already in the list “${other.name}”. A story can be in one list.`,
        "story_in_other_list",
      );
    const publishedId = postIds.find((value) => other.published.postIds.includes(value));
    throw new StoryListError(
      409,
      `Readers still see “${storyTitle(posts.get(publishedId))}” in the list “${other.published.name}”. Publish that list first.`,
      "story_in_other_list",
    );
  }
}

function nextList({ action, baseVersion }, before, content, uid) {
  if (action === "remove") return null;
  const version = baseVersion + 1;
  const at = new Date().toISOString();
  const { name, postIds } = content;
  const published =
    action === "publish"
      ? { name, postIds, sourceVersion: version, publishedAt: at }
      : action === "save"
        ? before?.published
        : undefined;
  return {
    name,
    postIds,
    version,
    createdBy: before?.createdBy ?? uid,
    createdAt: before?.createdAt ?? at,
    updatedBy: uid,
    updatedAt: at,
    ...(published ? { published } : {}),
  };
}

function recordChange(firestore, transaction, user, { action, id }, before, after) {
  const actorUid = user.uid;
  const actorEmail = user.email ?? null;
  transaction.create(
    firestore.collection(AUDIT_COLLECTIONS.versionHistory).doc(),
    versionHistoryEntry({
      collection: STORY_LISTS_COLLECTION,
      documentId: id,
      action,
      before,
      after,
      actorUid,
      actorEmail,
    }),
  );
  const receipt = (value) => value && { name: value.name, version: value.version, stories: value.postIds.length };
  transaction.create(
    firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
    adminLogEntry({
      actorUid,
      actorEmail,
      action: `story_list_${action}`,
      target: `${STORY_LISTS_COLLECTION}/${id}`,
      before: receipt(before),
      after: receipt(after),
    }),
  );
}

async function mutate(firestore, user, request) {
  const { action, id, baseVersion } = request;
  const ref = firestore.collection(STORY_LISTS_COLLECTION).doc(id);
  return firestore.runTransaction(async (transaction) => {
    const before = (await transaction.get(ref)).data();
    const writes = action === "save" || action === "publish";
    const content = writes ? { name: request.name, postIds: request.postIds } : before;
    const affected = [
      ...new Set([...(content?.postIds ?? []), ...(before?.postIds ?? []), ...(before?.published?.postIds ?? [])]),
    ];
    const posts = await readPosts(firestore, transaction, affected);
    // Removing a list that readers never saw changes no page, so it needs only the edit right.
    const right = action === "remove" && !before?.published ? "save" : action;
    assertMayChange(user.principal, right, affected, posts);
    if (action === "remove" && !before) return { removed: true, changed: false };
    if (!before && !writes) throw new StoryListError(404, "This list no longer exists.");
    const published = publishedStoryList(before);
    const settled =
      before &&
      (writes
        ? sameContent(before, content) && (action === "save" || sameContent(published, content))
        : action === "unpublish" && !before.published);
    // A repeated request whose first answer was lost finds its own result.
    if (settled)
      return { ...(await detail(firestore, transaction, user.principal, id, before, posts)), changed: false };
    if ((before?.version ?? 0) !== baseVersion)
      throw new StoryListError(
        409,
        before
          ? "Someone else changed this list. Reload it before you change it."
          : "This list was deleted. Your changes were not saved.",
        "story_list_conflict",
      );
    if (writes) {
      const known = new Set([...(before?.postIds ?? []), ...(before?.published?.postIds ?? [])]);
      const missing = request.postIds.find((postId) => {
        const post = posts.get(postId);
        return !known.has(postId) && (!post || post.deleted || post.type !== "post");
      });
      if (missing) throw new StoryListError(409, "A story you added is no longer available. Remove it and try again.");
      await assertOneListPerStory(firestore, transaction, id, request.postIds, posts);
    }
    const after = nextList(request, before, content, user.uid);
    const publicChange = action === "publish" || (action !== "save" && Boolean(before.published));
    if (after) transaction.set(ref, after);
    else transaction.delete(ref);
    if (publicChange) bumpPublicContextRevision(transaction, firestore);
    recordChange(firestore, transaction, user, request, before ?? null, after);
    if (!after) return { removed: true, changed: true };
    return { ...(await detail(firestore, transaction, user.principal, id, after, posts)), changed: true };
  });
}

/** The list that holds a story, for the story editor. The public copy counts too, because readers see it. */
async function listForStory(firestore, transaction, postId) {
  const lists = firestore.collection(STORY_LISTS_COLLECTION);
  for (const field of ["postIds", "published.postIds"]) {
    const rows = await transaction.get(
      lists.where(field, "array-contains", postId).orderBy(FieldPath.documentId()).limit(1),
    );
    if (!rows.empty) return summary(rows.docs[0].id, rows.docs[0].data());
  }
  return null;
}

function createCmsStoryListsHandler({ firestore = db, requirePrincipalFn = requirePrincipal, log = logger } = {}) {
  return async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      const user = await requirePrincipalFn(req, { includeAccountStatus: true });
      validateBoundedJsonRequest(req, 32 * 1024);
      const request = parseRequest(req.body);
      if (!mayReachContentRead(user.principal))
        throw new StoryListError(403, "You do not have permission to use story lists.");
      res.set("Cache-Control", "private, no-store");
      if (request.action === "list") {
        const rows = await firestore.collection(STORY_LISTS_COLLECTION).limit(MAX_LISTS).get();
        const lists = rows.docs.map((row) => summary(row.id, row.data()));
        lists.sort((a, b) => a.name.localeCompare(b.name, "en-US"));
        return res.status(200).json({ success: true, lists });
      }
      if (request.action === "story" || request.action === "get") {
        const result = await firestore.runTransaction(
          async (transaction) => {
            if (request.action === "story") return { list: await listForStory(firestore, transaction, request.postId) };
            const stored = (await transaction.get(firestore.doc(`${STORY_LISTS_COLLECTION}/${request.id}`))).data();
            if (!stored) throw new StoryListError(404, "This list no longer exists.");
            return detail(firestore, transaction, user.principal, request.id, stored);
          },
          { readOnly: true },
        );
        return res.status(200).json({ success: true, ...result });
      }
      return res.status(200).json({ success: true, ...(await mutate(firestore, user, request)) });
    } catch (error) {
      const status = error.status || (error.code === "failed-precondition" ? 503 : 500);
      if (status >= 500) log.error("cmsStoryLists failed", error);
      return res.status(status).json({
        error: status >= 500 ? "Story lists are not available now. Try again." : error.message,
        ...(error instanceof StoryListError && error.code ? { code: error.code } : {}),
      });
    }
  };
}

module.exports = {
  MUTATION_ACTIONS,
  STORY_LIST_MAX,
  createCmsStoryListsHandler,
  cmsStoryLists: cmsOnRequest({ cors: true }, createCmsStoryListsHandler()),
};

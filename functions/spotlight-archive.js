"use strict";

// cmsSpotlightArchive: staff search the NJ Spotlight archive and copy a story into Posts to
// edit it. Outside development it answers that the archive is off (#1395).

const logger = require("firebase-functions/logger");
const { adminLogEntry, versionHistoryEntry } = require("./lib/audit");
const { requirePrincipal } = require("./lib/auth");
const { cmsOnRequest } = require("./lib/cms-edge");
const { isCalendarDay } = require("./lib/editorial-dates");
const { db } = require("./lib/firebase");
const { can } = require("./lib/rbac");
const { RELATED_POSTS_MAX } = require("./lib/related-posts");
const {
  ArchiveError,
  STORY_ID,
  claimReplacement,
  maySearchArchive,
  moveToPosts,
  planReplacement,
  readStoryTitles,
  searchArchive,
  spotlightArchiveEnabled,
} = require("./lib/spotlight-archive");

function searchRequest({ query = "", from = "", to = "", page = 1 }) {
  if (
    typeof query !== "string" ||
    query.length > 200 ||
    ![from, to].every((day) => day === "" || isCalendarDay(day)) ||
    !Number.isSafeInteger(page) ||
    page < 1
  )
    throw new ArchiveError(400, "Check the search words and dates.");
  return { query, from, to, page };
}

/** The titles for the related stories of one Post. */
async function storyTitles(firestore, { ids }) {
  if (!Array.isArray(ids) || !ids.length || ids.length > RELATED_POSTS_MAX || !ids.every((id) => STORY_ID.test(id)))
    throw new ArchiveError(400, "Choose the archive stories.");
  return { titles: await readStoryTitles(firestore, ids) };
}

/** Save the NJ Spotlight copy into the NJ PBS Post as an ordinary draft. Staff then publish that Post. */
async function replacePost(firestore, req, save) {
  const { id, post, baseVersion } = req.body;
  if (!Number.isSafeInteger(baseVersion)) throw new ArchiveError(400, "Send the version of the Post to replace.");
  const { document, record } = await planReplacement(firestore, id, post, baseVersion);
  await claimReplacement(firestore, id, record);
  const reply = { code: 200 };
  const res = {
    set: () => res,
    status: (code) => Object.assign(reply, { code }) && res,
    json: (value) => Object.assign(reply, { value }) && res,
  };
  const body = { collection: "cmsPosts", id: post, baseVersion, document };
  await save(Object.create(req, { body: { value: body } }), res);
  if (reply.code !== 200) throw new ArchiveError(reply.code, reply.value.error);
  return { id: post, version: reply.value.document.version };
}

function createSpotlightArchiveHandler(deps = {}) {
  const { firestore = db, requirePrincipalFn = requirePrincipal, enabled = spotlightArchiveEnabled } = deps;
  const save = (...args) => require("./save").createCmsSaveHandler({ firestore, requirePrincipalFn })(...args);
  return async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      const user = await requirePrincipalFn(req);
      if (!enabled()) throw new ArchiveError(503, "The NJ Spotlight archive is not available here.");
      const body = req.body ?? {};
      if (!["search", "titles", "edit", "replace"].includes(body.action))
        throw new ArchiveError(400, "Choose search, titles, edit or replace.");
      const editing = ["edit", "replace"].includes(body.action);
      // The new draft has no section, so an editor of one section could not open it.
      const allowed = editing ? can(user.principal, "content.edit.any") : maySearchArchive(user.principal);
      if (!allowed) throw new ArchiveError(403, "You do not have permission to do this in the archive.");
      if (body.action === "titles") return res.status(200).json(await storyTitles(firestore, body));
      if (!editing) return res.status(200).json(await searchArchive(firestore, searchRequest(body)));
      if (body.action === "replace") return res.status(200).json(await replacePost(firestore, req, save));
      const entry = () => ({ actorUid: user.uid, actorEmail: user.email ?? null, source: "spotlight-archive" });
      return res.status(200).json(
        await moveToPosts(firestore, body.id, user, {
          history: (draft) =>
            versionHistoryEntry({
              ...entry(),
              collection: "cmsPosts",
              documentId: draft.id,
              action: "create",
              after: draft,
            }),
          log: (draft) =>
            adminLogEntry({
              ...entry(),
              action: "cms.save",
              target: `cmsPosts/${draft.id}`,
              after: { status: "draft", blockCount: draft.blocks.length, created: true },
            }),
        }),
      );
    } catch (error) {
      const status = error instanceof ArchiveError ? error.status : (error.status ?? 500);
      if (status >= 500) logger.error("Spotlight archive request failed", { message: error.message });
      return res
        .status(status)
        .json({ error: status === 500 ? "The archive did not answer. Try again." : error.message });
    }
  };
}

module.exports = {
  cmsSpotlightArchive: cmsOnRequest({ cors: true, memory: "512MiB" }, createSpotlightArchiveHandler()),
  createSpotlightArchiveHandler,
};

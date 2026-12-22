"use strict";

// cmsSpotlightArchive: staff search the NJ Spotlight archive and copy a story into Posts to
// edit it. Outside development it answers that the archive is off (#1395).

const logger = require("firebase-functions/logger");
const { adminLogEntry, versionHistoryEntry } = require("./lib/audit");
const { requirePrincipal } = require("./lib/auth");
const { cmsOnRequest } = require("./lib/cms-edge");
const { isCalendarDay } = require("./lib/editorial-dates");
const { db } = require("./lib/firebase");
const { can, hasCapability } = require("./lib/rbac");
const { ArchiveError, moveToPosts, searchArchive, spotlightArchiveEnabled } = require("./lib/spotlight-archive");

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

function createSpotlightArchiveHandler(deps = {}) {
  const { firestore = db, requirePrincipalFn = requirePrincipal, enabled = spotlightArchiveEnabled } = deps;
  return async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      const user = await requirePrincipalFn(req);
      if (!enabled()) throw new ArchiveError(503, "The NJ Spotlight archive is not available here.");
      const body = req.body ?? {};
      const editing = body.action === "edit";
      if (!editing && body.action !== "search") throw new ArchiveError(400, "Choose search or edit.");
      // The new draft has no section, so an editor of one section could not open it.
      const allowed = editing
        ? can(user.principal, "content.edit.any")
        : hasCapability(user.principal, "content.view") || hasCapability(user.principal, "content.create");
      if (!allowed) throw new ArchiveError(403, "You do not have permission to do this in the archive.");
      if (!editing) return res.status(200).json(await searchArchive(firestore, searchRequest(body)));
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

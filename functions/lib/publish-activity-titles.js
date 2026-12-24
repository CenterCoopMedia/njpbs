"use strict";

// The titles and names that Publish activity shows (#1731). A queue row holds only the address of the
// record it published and the account that asked, and the rules refuse every browser read of cmsPosts and cmsPages. So the page sends the
// addresses and accounts of the rows it shows, and one request answers for all of them.
//
// Each record passes the normal content read decision. A record the person may not read is left out
// of the answer, as if nobody had asked, so the page can say only its kind.

const { authorizeContentRead, contentResource } = require("./content-authorization");
const { staffNames } = require("./source-media-uploader");
const { requesterName } = require("./video-processing-status");

// 100 recent rows, 100 failed ones, 100 active ones and the recovery reads, each with a few records.
const MAX_TITLE_TARGETS = 500;
const ACCOUNT = /^[A-Za-z0-9_-]{1,128}$/;
const TARGET = /^(cmsPosts|cmsPages)\/([A-Za-z0-9_-]{1,200})$/;
// Fields for the title and the read decision only. No body, no private working field.
const TITLE_FIELDS = Object.freeze([
  "type",
  "title",
  "name",
  "deleted",
  "status",
  "createdBy",
  "section",
  "unassignedDraft",
  // Part of the rule for an unassigned draft.
  "published.sourceVersion",
]);

function boundedList(value, pattern) {
  if (!Array.isArray(value) || value.length > MAX_TITLE_TARGETS) return null;
  const entries = [...new Set(value)];
  return entries.every((entry) => typeof entry === "string" && pattern.test(entry)) ? entries : null;
}

const parseTitleTargets = (value) => boundedList(value, TARGET);
const parseAccounts = (value) => boundedList(value ?? [], ACCOUNT);

/** The names that staff have in Boardwalk. An account without one is left out, and its address stays. */
async function readPublishActivityPeople(firestore, accounts) {
  const names = await staffNames(firestore, accounts);
  return accounts.flatMap((id) => {
    const name = requesterName(names.get(id));
    return name ? [{ id, name }] : [];
  });
}

async function readPublishActivityTitles({ firestore, principal, targets, hidden }) {
  const wanted = targets.filter((target) => target !== hidden);
  if (wanted.length === 0) return [];
  const snapshots = await firestore.getAll(...wanted.map((target) => firestore.doc(target)), {
    fieldMask: [...TITLE_FIELDS],
  });
  return snapshots.flatMap((snapshot, index) => {
    const target = wanted[index];
    const [, collection, documentId] = TARGET.exec(target);
    const stored = snapshot.exists ? snapshot.data() : undefined;
    const decision = authorizeContentRead(principal, {
      exists: snapshot.exists,
      resource: contentResource({ collection, documentId, stored }),
    });
    if (!decision.allowed) return [];
    const kind = collection === "cmsPages" ? "page" : typeof stored?.type === "string" ? stored.type : null;
    if (!snapshot.exists || stored.deleted === true) return [{ target, kind, deleted: true }];
    const title = [stored.title, stored.name].find((text) => typeof text === "string" && text.trim());
    return [{ target, kind, title: title ? title.trim() : null }];
  });
}

module.exports = {
  MAX_TITLE_TARGETS,
  parseAccounts,
  parseTitleTargets,
  readPublishActivityPeople,
  readPublishActivityTitles,
};

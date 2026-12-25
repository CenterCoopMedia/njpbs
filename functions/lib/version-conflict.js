"use strict";
const { AUDIT_COLLECTIONS } = require("./audit");
const { requesterName } = require("./video-processing-status");

const CHANGE_KINDS = { create: "saved", update: "saved", restore: "restored", publish: "published" };

/** The name that staff have in Boardwalk, or the address of the history row when there is none. */
async function staffName(firestore, { userId, userEmail }) {
  const address = typeof userEmail === "string" ? userEmail : null;
  if (typeof userId !== "string" || !userId || userId.includes("/")) return address;
  const profile = await firestore
    .collection("users")
    .doc(userId)
    .get()
    .catch(() => null);
  return requesterName(profile?.data()?.displayName) ?? address;
}

/**
 * Who made the saved version that refused this request, and how, for the message that staff see.
 * It is extra information, so a failed read gives null and never hides the conflict itself.
 */
async function currentVersionChange({ firestore, collection, id, version, log }) {
  if (!Number.isSafeInteger(version)) return null;
  try {
    const rows = await firestore
      .collection(AUDIT_COLLECTIONS.versionHistory)
      .where("collection", "==", collection)
      .where("documentId", "==", id)
      .where("after.version", "==", version)
      .limit(1)
      // A history row holds two whole documents. This reads none of their content.
      .select("action", "userId", "userEmail", "sourceRevisionId", "sourceContentVersion")
      .get();
    const row = rows.docs[0]?.data();
    if (!row) return null;
    // An archived record that comes back is also a "restore", without a source revision.
    const kind = row.action === "restore" && !row.sourceRevisionId ? "changed" : CHANGE_KINDS[row.action];
    return {
      kind: kind ?? "changed",
      by: await staffName(firestore, row),
      // The editor compares this with its own user: it can be the same person in another tab.
      ...(typeof row.userId === "string" ? { byId: row.userId } : {}),
      ...(kind === "restored" && Number.isSafeInteger(row.sourceContentVersion)
        ? { restoredVersion: row.sourceContentVersion }
        : {}),
    };
  } catch (error) {
    log.warn("The change behind a version conflict could not be read", { collection, documentId: id, error });
    return null;
  }
}

/** The fields that a refused save or restore adds to its 409 answer. */
async function versionConflictDetails(options) {
  const currentChange = await currentVersionChange(options);
  return { versionConflict: true, ...(currentChange ? { currentChange } : {}) };
}

module.exports = { versionConflictDetails };

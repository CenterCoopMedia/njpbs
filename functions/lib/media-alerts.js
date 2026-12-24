"use strict";

// Alerts about media comments, shared collections and a video's new file or viewing copy. A change writes one alert for each person it
// concerns, in the same transaction as the change. The person reads their own list and clears it, and
// a cleared alert is deleted. An alert keeps IDs only: names, text and access are read when it is shown.

const { createHash } = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const { canUseCollections } = require("./media-access");
const { canonicalMediaAssetRef, storedMediaAssetRef } = require("./media-asset-ref");
const { mediaItemFacts, resolveMediaAssets } = require("./media-asset-resolver");
const { collectionPermission, storedCollection } = require("./media-collections");
const { mediaAlertPath } = require("./media-alert-link");
const { mediaComments, storedMediaComment, timestampIso } = require("./media-feedback");
const { principalFromStoredUserDoc } = require("./principal");
const { emailsKind, namedStaffAccounts } = require("./staff-email-choice");
const { requesterName } = require("./video-processing-status");

const MEDIA_ALERTS_COLLECTION = "mediaAlerts";
const ALERTS_SUBCOLLECTION = "alerts";
const ALERT_SCHEMA_VERSION = 1;
const COMMENT_ALERT_KINDS = ["assignment", "mention", "reply", "resolved", "reopened"];
const COLLECTION_SHARED = "collection_shared";
const VIDEO_VERSION = "video_version";
const ALERT_PAGE_SIZE = 50;

function mediaAlerts(firestore, uid) {
  return firestore.collection(MEDIA_ALERTS_COLLECTION).doc(uid).collection(ALERTS_SUBCOLLECTION);
}

/**
 * Who a comment change concerns, as account ID to alert kind. A person gets one alert for one change,
 * and never one for their own change. `thread` holds the author, the assignee and everyone who replied.
 */
function commentAlertRecipients({ action, actorUid, mentions = [], assigneeUid = null, thread = [] }) {
  const recipients = new Map();
  const add = (uids, kind) => {
    for (const uid of uids) if (uid && uid !== actorUid && !recipients.has(uid)) recipients.set(uid, kind);
  };
  // A mention names the person, so it comes before the reply that carries it.
  add(mentions, "mention");
  if (action === "create") add(thread, "reply");
  if (action === "assign") add([assigneeUid], "assignment");
  if (action === "resolve") add(thread, "resolved");
  if (action === "reopen") add(thread, "reopened");
  return recipients;
}

/**
 * `eventId` names the change. The same change writes the same document, so it alerts a person once.
 * @param {any} event
 */
function writeAlert({ firestore, transaction, eventId, actorUid, timestamp }, uid, kind, fields) {
  transaction.set(mediaAlerts(firestore, uid).doc(eventId), {
    schemaVersion: ALERT_SCHEMA_VERSION,
    kind,
    ...fields,
    actorUid,
    createdAt: timestamp,
  });
}

function writeCommentAlerts({ recipients, target, commentId, ...event }) {
  for (const [uid, kind] of recipients) {
    writeAlert(event, uid, kind, { ref: target.ref, canonicalRef: target.canonicalRef, commentId });
  }
}

/** Tells `uid` that `actorUid` gave them access to a private collection. Call it only for a new grant. */
function writeCollectionSharedAlert({ uid, actorUid, collectionId, ...event }) {
  if (uid !== actorUid) writeAlert({ ...event, actorUid }, uid, COLLECTION_SHARED, { collectionId });
}

/**
 * One request has one alert, however often its work runs again. A colleague can choose the new file, and
 * the person who asked for it still gets the alert.
 */
function videoVersionAlert({ assetId, record }) {
  const ref = { backend: "s3", sourceId: record.sourceId, id: assetId };
  const canonicalRef = canonicalMediaAssetRef(ref);
  const eventId = createHash("sha256").update(`${canonicalRef}:${record.sessionId}`, "utf8").digest("hex");
  return { ref, canonicalRef, eventId, uid: record.requesterUid ?? record.actor.uid };
}

/**
 * Tells the person who asked that the video's new file or viewing copy waits for their choice, is in use, or
 * failed. `record` is their request, before this change.
 */
function writeVideoVersionAlert({ firestore, transaction, assetId, record, outcome, errorCode = null }) {
  const { ref, canonicalRef, eventId, uid } = videoVersionAlert({ assetId, record });
  const event = {
    firestore,
    transaction,
    eventId,
    actorUid: record.actor.uid,
    timestamp: FieldValue.serverTimestamp(),
  };
  writeAlert(event, uid, VIDEO_VERSION, {
    ref,
    canonicalRef,
    outcome,
    scope: record.scope ?? "file",
    restores: Boolean(record.rollbackPreviousId),
    errorCode,
  });
}

/** Removes the alert of a new file that staff discarded. */
function deleteVideoVersionAlert({ firestore, transaction, assetId, record }) {
  const { eventId, uid } = videoVersionAlert({ assetId, record });
  transaction.delete(mediaAlerts(firestore, uid).doc(eventId));
}

/** What a stored alert says beside its kind, or null when it does not have the fields of that kind. */
function storedAlertFields(value) {
  if (value?.kind === COLLECTION_SHARED)
    return typeof value.collectionId === "string" ? { collectionId: value.collectionId } : null;
  const ref = storedMediaAssetRef(value);
  if (!ref) return null;
  if (value.kind === VIDEO_VERSION) {
    const { outcome, scope, restores, errorCode } = value;
    const valid = ["review", "in_use", "failed"].includes(outcome) && ["file", "viewing_copy"].includes(scope);
    return valid ? { ref, outcome, scope, restores: restores === true, errorCode: errorCode ?? null } : null;
  }
  return COMMENT_ALERT_KINDS.includes(value.kind) && typeof value.commentId === "string"
    ? { ref, commentId: value.commentId }
    : null;
}

function storedAlert(id, value) {
  const fields = storedAlertFields(value);
  if (
    value?.schemaVersion !== ALERT_SCHEMA_VERSION ||
    !fields ||
    typeof value.actorUid !== "string" ||
    !timestampIso(value.createdAt)
  ) {
    throw new Error(`Stored media alert ${id} is invalid`);
  }
  return {
    id,
    kind: value.kind,
    ...fields,
    actorUid: value.actorUid,
    createdAt: value.createdAt,
  };
}

function openCollection(actor, snapshot) {
  const collection = snapshot.exists ? storedCollection(snapshot.data()) : null;
  // An archived collection still opens for its members, so its alert stays.
  const open = collection && canUseCollections(actor.principal) && collectionPermission(actor.uid, collection);
  return open ? { itemName: collection.name } : null;
}

/** Adds what each alert is about, or null for an alert whose target the person can no longer open. */
async function openAlerts({ firestore, actor, alerts, registryFn, authorizeFn }) {
  if (alerts.length === 0) return [];
  const refs = [...new Map(alerts.flatMap(({ ref }) => (ref ? [[canonicalMediaAssetRef(ref), ref]] : []))).values()];
  // A video alert is about the item itself, so it has no comment or collection to read.
  const targetRefs = alerts.flatMap(({ ref, commentId, collectionId }) =>
    collectionId
      ? [firestore.collection("mediaCollections").doc(collectionId)]
      : commentId
        ? [mediaComments(firestore, ref).doc(commentId)]
        : [],
  );
  const [resolved, read] = await Promise.all([
    refs.length ? resolveMediaAssets({ firestore, actor, refs, registryFn, authorizeFn }) : [],
    targetRefs.length ? firestore.getAll(...targetRefs) : [],
  ]);
  const targets = new Map(read.map((snapshot) => [snapshot.ref.path, snapshot]));
  const items = new Map(
    resolved.flatMap((item) => (item.available ? [[canonicalMediaAssetRef(item.ref), item.summary]] : [])),
  );
  return alerts.map((alert) => {
    if (!alert.ref) {
      const collection = openCollection(actor, targets.get(`mediaCollections/${alert.collectionId}`));
      return collection && { ...alert, ...collection };
    }
    const item = items.get(canonicalMediaAssetRef(alert.ref));
    if (!item) return null;
    const facts = { ...alert, ...mediaItemFacts(alert.ref, item) };
    if (alert.kind === VIDEO_VERSION) return facts;
    const comment = targets.get(mediaComments(firestore, alert.ref).doc(alert.commentId).path);
    return comment.exists
      ? { ...facts, text: storedMediaComment(alert.commentId, alert.ref, comment.data()).text }
      : null;
  });
}

/**
 * The reader's own alerts, newest first. `more` says that older alerts were not read. An alert the
 * reader can no longer open is deleted here, so it never stands between them and an older one.
 */
async function readMediaAlerts({ firestore, actor, registryFn, authorizeFn, staffNamesFn, personFn }) {
  const query = mediaAlerts(firestore, actor.uid).orderBy("createdAt", "desc");
  let open = [];
  let more = true;
  while (more && open.length === 0) {
    const snapshot = await query.limit(ALERT_PAGE_SIZE + 1).get();
    const documents = snapshot.docs.slice(0, ALERT_PAGE_SIZE);
    more = snapshot.docs.length > ALERT_PAGE_SIZE;
    const alerts = documents.map((document) => storedAlert(document.id, document.data()));
    const found = await openAlerts({ firestore, actor, alerts, registryFn, authorizeFn });
    open = found.filter(Boolean);
    if (open.length < alerts.length) {
      const batch = firestore.batch();
      documents.forEach((document, index) => {
        if (!found[index]) batch.delete(document.ref);
      });
      await batch.commit();
    }
  }
  const names = await staffNamesFn(
    firestore,
    open.map(({ actorUid }) => actorUid),
  );
  return {
    alerts: open.map(({ actorUid, createdAt, ...alert }) => ({
      ...alert,
      by: personFn(names, actorUid),
      createdAt: timestampIso(createdAt),
    })),
    more,
  };
}

async function clearMediaAlerts({ firestore, actor, alertIds }) {
  const batch = firestore.batch();
  for (const id of alertIds) batch.delete(mediaAlerts(firestore, actor.uid).doc(id));
  await batch.commit();
}

/** Email about media alerts is off until the person turns it on in account settings. */
function wantsAlertEmail(uid, userDoc, kind) {
  if (!userDoc || userDoc.active === false) return false;
  // The new choice replaces the switch for the accounts that have it (#2107).
  if (namedStaffAccounts().has(uid)) return emailsKind(userDoc, kind);
  return userDoc.preferences?.mediaAlerts?.email === true;
}

/**
 * Whether a comment stopped waiting for the person after this alert: its thread was resolved, or the
 * assignment went to somebody else. A mention in a thread that was resolved before still waits.
 */
async function alertIsOver(firestore, uid, { kind, ref, commentId, createdAt }) {
  if (kind !== "assignment" && kind !== "mention") return false;
  const comments = mediaComments(firestore, ref);
  const comment = (await comments.doc(commentId).get()).data();
  // Only the first comment of a thread holds its state.
  const thread = comment?.parentId ? (await comments.doc(comment.parentId).get()).data() : comment;
  if (kind === "assignment" && thread?.assigneeUid !== uid) return true;
  return (timestampIso(thread?.resolvedAt) ?? "") > timestampIso(createdAt);
}

/**
 * What an alert email may say now, or null when it must not be sent: the person turned email off,
 * cleared the alert, or can no longer open its target. Each delivery attempt asks again. Email that
 * waited (`held`) also leaves out what was solved in the meantime.
 */
async function readAlertForEmail({ firestore, uid, alertId, registryFn, authorizeFn, held = false }) {
  const [user, stored] = await firestore.getAll(
    firestore.collection("users").doc(uid),
    mediaAlerts(firestore, uid).doc(alertId),
  );
  const profile = user.data();
  if (!stored.exists || !wantsAlertEmail(uid, profile, stored.get("kind"))) return null;
  // Staff sign in with a verified address, so a colleague's audio access follows their level.
  const actor = {
    uid,
    principal: await principalFromStoredUserDoc(firestore, uid, profile),
    approvedActive: true,
    emailVerified: true,
  };
  const alerts = [storedAlert(alertId, stored.data())];
  const [alert] = await openAlerts({ firestore, actor, alerts, registryFn, authorizeFn });
  if (!alert || (held && (await alertIsOver(firestore, uid, alert)))) return null;
  const colleague = (await firestore.collection("users").doc(alert.actorUid).get()).data();
  return {
    kind: alert.kind,
    byName: requesterName(colleague?.displayName) ?? "A colleague",
    itemName: alert.itemName,
    path: mediaAlertPath(alert),
  };
}

async function saveAlertEmailChoice({ firestore, actor, email }) {
  await firestore.collection("users").doc(actor.uid).update({ "preferences.mediaAlerts.email": email });
}

module.exports = {
  ALERTS_SUBCOLLECTION,
  MEDIA_ALERTS_COLLECTION,
  VIDEO_VERSION,
  clearMediaAlerts,
  commentAlertRecipients,
  deleteVideoVersionAlert,
  mediaAlerts,
  readAlertForEmail,
  readMediaAlerts,
  saveAlertEmailChoice,
  wantsAlertEmail,
  writeCollectionSharedAlert,
  writeCommentAlerts,
  writeVideoVersionAlert,
};

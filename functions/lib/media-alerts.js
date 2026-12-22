"use strict";

// Alerts about media comments and shared collections. A change writes one alert for each person it
// concerns, in the same transaction as the change. The person reads their own list and clears it, and
// a cleared alert is deleted. An alert keeps IDs only: names, text and access are read when it is shown.

const { canUseCollections } = require("./media-access");
const { canonicalMediaAssetRef, storedMediaAssetRef } = require("./media-asset-ref");
const { resolveMediaAssets } = require("./media-asset-resolver");
const { collectionPermission, storedCollection } = require("./media-collections");
const { mediaAlertPath } = require("./media-alert-link");
const { mediaComments, storedMediaComment, timestampIso } = require("./media-feedback");
const { principalFromStoredUserDoc } = require("./principal");
const { requesterName } = require("./video-processing-status");

const MEDIA_ALERTS_COLLECTION = "mediaAlerts";
const ALERTS_SUBCOLLECTION = "alerts";
const ALERT_SCHEMA_VERSION = 1;
const COMMENT_ALERT_KINDS = ["assignment", "mention", "reply", "resolved", "reopened"];
const COLLECTION_SHARED = "collection_shared";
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

function storedAlert(id, value) {
  const shared = value?.kind === COLLECTION_SHARED;
  const ref = shared ? null : storedMediaAssetRef(value);
  if (
    value?.schemaVersion !== ALERT_SCHEMA_VERSION ||
    (shared
      ? typeof value.collectionId !== "string"
      : !COMMENT_ALERT_KINDS.includes(value.kind) || !ref || typeof value.commentId !== "string") ||
    typeof value.actorUid !== "string" ||
    !timestampIso(value.createdAt)
  ) {
    throw new Error(`Stored media alert ${id} is invalid`);
  }
  return {
    id,
    kind: value.kind,
    ...(shared ? { collectionId: value.collectionId } : { ref, commentId: value.commentId }),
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
  const [resolved, targets] = await Promise.all([
    refs.length ? resolveMediaAssets({ firestore, actor, refs, registryFn, authorizeFn }) : [],
    firestore.getAll(
      ...alerts.map(({ ref, commentId, collectionId }) =>
        ref ? mediaComments(firestore, ref).doc(commentId) : firestore.collection("mediaCollections").doc(collectionId),
      ),
    ),
  ]);
  const items = new Map(
    resolved.flatMap((item) => (item.available ? [[canonicalMediaAssetRef(item.ref), item.summary]] : [])),
  );
  return alerts.map((alert, index) => {
    if (!alert.ref) {
      const collection = openCollection(actor, targets[index]);
      return collection && { ...alert, ...collection };
    }
    const item = items.get(canonicalMediaAssetRef(alert.ref));
    if (!item || !targets[index].exists) return null;
    return {
      ...alert,
      itemName: item.name,
      itemKind: alert.ref.backend === "s3" ? "video" : item.kind,
      text: storedMediaComment(alert.commentId, alert.ref, targets[index].data()).text,
    };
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
function wantsAlertEmail(userDoc) {
  return Boolean(userDoc) && userDoc.active !== false && userDoc.preferences?.mediaAlerts?.email === true;
}

/**
 * What an alert email may say now, or null when it must not be sent: the person turned email off,
 * cleared the alert, or can no longer open its target. Each delivery attempt asks again.
 */
async function readAlertForEmail({ firestore, uid, alertId, registryFn, authorizeFn }) {
  const [user, stored] = await firestore.getAll(
    firestore.collection("users").doc(uid),
    mediaAlerts(firestore, uid).doc(alertId),
  );
  const profile = user.data();
  if (!stored.exists || !wantsAlertEmail(profile)) return null;
  // Staff sign in with a verified address, so a colleague's audio access follows their level.
  const actor = {
    uid,
    principal: await principalFromStoredUserDoc(firestore, uid, profile),
    approvedActive: true,
    emailVerified: true,
  };
  const alerts = [storedAlert(alertId, stored.data())];
  const [alert] = await openAlerts({ firestore, actor, alerts, registryFn, authorizeFn });
  if (!alert) return null;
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
  clearMediaAlerts,
  commentAlertRecipients,
  mediaAlerts,
  readAlertForEmail,
  readMediaAlerts,
  saveAlertEmailChoice,
  wantsAlertEmail,
  writeCollectionSharedAlert,
  writeCommentAlerts,
};

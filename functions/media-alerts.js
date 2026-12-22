"use strict";

// Sends email for a new media alert to a person who turned that on. The alert already exists when
// this runs, so a mail failure never affects the change or the list in the admin. The staff mail
// outbox owns retries, and its document ID stops a repeated event from sending a second message.

const logger = require("firebase-functions/logger");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { db } = require("./lib/firebase");
const {
  ALERTS_SUBCOLLECTION,
  MEDIA_ALERTS_COLLECTION,
  mediaAlerts,
  openAlerts,
  storedAlert,
  wantsAlertEmail,
} = require("./lib/media-alerts");
const { mediaAlertPath } = require("./lib/media-alert-link");
const { authorizeMediaSource } = require("./lib/media-sources");
const { principalFromStoredUserDoc } = require("./lib/principal");
const { requesterName } = require("./lib/video-processing-status");
const {
  MEDIA_ALERT_EVENT,
  STAFF_EMAIL_API_TOKEN,
  deliverStaffAccessEmail,
  queueStaffAccessEmail,
} = require("./staff-access-email");

const ALREADY_EXISTS = 6;

async function emailMediaAlert({ uid, alertId }, deps = {}) {
  const firestore = deps.firestore ?? db;
  const now = deps.now ?? (() => new Date());
  const [user, stored] = await firestore.getAll(
    firestore.collection("users").doc(uid),
    mediaAlerts(firestore, uid).doc(alertId),
  );
  const profile = user.data();
  // The person may have read and cleared the alert already.
  if (!stored.exists || !wantsAlertEmail(profile) || !profile.email) return { state: "not_wanted" };
  // Staff sign in with a verified address, so a colleague's audio access follows their level.
  const actor = {
    uid,
    principal: await principalFromStoredUserDoc(firestore, uid, profile),
    approvedActive: true,
    emailVerified: true,
  };
  const [alert] = await openAlerts({
    firestore,
    actor,
    alerts: [storedAlert(alertId, stored.data())],
    registryFn: deps.registryFn ?? (() => require("./source-media").runtimeRegistry()),
    authorizeFn: deps.authorizeFn ?? authorizeMediaSource,
  });
  if (!alert) return { state: "not_available" };
  const colleague = (await firestore.collection("users").doc(alert.actorUid).get()).data();
  const id = `${uid}--${alertId}--${MEDIA_ALERT_EVENT}`;
  try {
    await firestore.runTransaction(async (transaction) =>
      queueStaffAccessEmail(
        transaction,
        firestore,
        {
          uid,
          deliveryId: alertId,
          eventType: MEDIA_ALERT_EVENT,
          to: profile.email,
          displayName: profile.displayName,
          mediaAlert: {
            kind: alert.kind,
            byName: requesterName(colleague?.displayName) ?? "A colleague",
            itemName: alert.itemName,
            path: mediaAlertPath(alert),
          },
        },
        now(),
        { createOnly: true },
      ),
    );
  } catch (error) {
    if (error?.code !== ALREADY_EXISTS) throw error;
  }
  return deliverStaffAccessEmail(id, { ...deps, firestore, now });
}

const onMediaAlertCreated = onDocumentCreated(
  {
    document: `${MEDIA_ALERTS_COLLECTION}/{uid}/${ALERTS_SUBCOLLECTION}/{alertId}`,
    secrets: [STAFF_EMAIL_API_TOKEN],
    timeoutSeconds: 30,
    memory: "256MiB",
    // A failure before the outbox row exists has no other recovery. A repeated event sends nothing twice.
    retry: true,
  },
  async (event) => {
    if (process.env.FUNCTIONS_EMULATOR === "true") {
      logger.info("Media alert event skipped in the emulator");
      return;
    }
    const { state } = await emailMediaAlert(event.params);
    if (["failed", "unknown"].includes(state)) logger.warn("Media alert email was not delivered", { state });
    else logger.info("Media alert event processed", { state });
  },
);

module.exports = { emailMediaAlert, onMediaAlertCreated };

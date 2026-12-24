"use strict";

// Sends email for a new media alert to a person who turned that on. The alert already exists when
// this runs, so a mail failure never affects the change or the list in the admin. The staff mail
// outbox owns retries, and its document ID stops a repeated event from sending a second message.

const logger = require("firebase-functions/logger");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { db } = require("./lib/firebase");
const { ALERTS_SUBCOLLECTION, MEDIA_ALERTS_COLLECTION, VIDEO_VERSION, wantsAlertEmail } = require("./lib/media-alerts");
const { namedStaffAccounts } = require("./lib/staff-email-choice");
const {
  MEDIA_ALERT_EVENT,
  STAFF_EMAIL_API_TOKEN,
  deliverStaffAccessEmail,
  queueStaffAccessEmail,
} = require("./staff-access-email");
const { holdAlertNotice } = require("./staff-notices");

const ALREADY_EXISTS = 6;

async function emailMediaAlert({ uid, alertId, kind }, deps = {}) {
  // Email is for what a colleague did. The end of a person's own video work shows on Home only.
  if (kind === VIDEO_VERSION) return { state: "not_wanted" };
  const firestore = deps.firestore ?? db;
  const now = deps.now ?? (() => new Date());
  const profile = (await firestore.collection("users").doc(uid).get()).data();
  if (!wantsAlertEmail(uid, profile, kind) || !profile.email) return { state: "not_wanted" };
  // These accounts get one email for all their news, and none at night.
  if (namedStaffAccounts().has(uid)) return holdAlertNotice({ firestore, uid, alertId, now: now() });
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
    const { state } = await emailMediaAlert({ ...event.params, kind: event.data?.get("kind") });
    if (["failed", "unknown"].includes(state)) logger.warn("Media alert email was not delivered", { state });
    else logger.info("Media alert event processed", { state });
  },
);

module.exports = { emailMediaAlert, onMediaAlertCreated };

"use strict";

// Keeps a new media alert for the next staff email (staff-notices.js), when the person wants email about
// it. The alert already exists when this runs, so a failure never affects the change or the list in the
// admin.

const logger = require("firebase-functions/logger");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { readAutomationAccount } = require("./lib/automation-accounts");
const { db } = require("./lib/firebase");
const { ALERTS_SUBCOLLECTION, MEDIA_ALERTS_COLLECTION, VIDEO_VERSION, wantsAlertEmail } = require("./lib/media-alerts");
const { holdAlertNotice } = require("./staff-notices");

async function emailMediaAlert({ uid, alertId, kind }, deps = {}) {
  // Email is for what a colleague did. The end of a person's own video work shows on Home only.
  if (kind === VIDEO_VERSION) return { state: "not_wanted" };
  const firestore = deps.firestore ?? db;
  const profile = (await firestore.collection("users").doc(uid).get()).data();
  if (!wantsAlertEmail(profile, kind) || !profile.email) return { state: "not_wanted" };
  if (await readAutomationAccount(firestore, uid)) return { state: "not_wanted" };
  return holdAlertNotice({ firestore, uid, alertId, now: deps.now?.() ?? new Date() });
}

const onMediaAlertCreated = onDocumentCreated(
  {
    document: `${MEDIA_ALERTS_COLLECTION}/{uid}/${ALERTS_SUBCOLLECTION}/{alertId}`,
    timeoutSeconds: 30,
    memory: "256MiB",
    // A failure before the notice is kept has no other recovery. A repeated event keeps one notice.
    retry: true,
  },
  async (event) => {
    if (process.env.FUNCTIONS_EMULATOR === "true") {
      logger.info("Media alert event skipped in the emulator");
      return;
    }
    const { state } = await emailMediaAlert({ ...event.params, kind: event.data?.get("kind") });
    logger.info("Media alert event processed", { state });
  },
);

module.exports = { emailMediaAlert, onMediaAlertCreated };

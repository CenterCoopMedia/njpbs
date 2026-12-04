"use strict";
const { operatorRefusal } = require("./operator-refusal");
class LegacyPublicQueueAdmissionError extends Error {
  constructor() {
    super("This publication needs the retained release workflow. Reload before retrying.");
    this.name = "LegacyPublicQueueAdmissionError";
    this.code = "public_release_legacy_queue_unavailable";
    this.status = 409;
    operatorRefusal(this);
    this.scheduleDeferred = true;
  }
}
/** New legacy queue work cannot enter a schema-two root. */
async function assertLegacyPublicQueueAdmissionInTransaction({ firestore, transaction }) {
  const root = await transaction.get(firestore.doc("system/publicDeployment"));
  if (root.data()?.schemaVersion === 2) throw new LegacyPublicQueueAdmissionError();
}
module.exports = { LegacyPublicQueueAdmissionError, assertLegacyPublicQueueAdmissionInTransaction };

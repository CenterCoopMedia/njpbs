"use strict";

// Publish activity sorts by triggeredAt, and Firestore leaves a record without the sort field out of the list. So
// every update that a staff member starts stores the person and the date. A retry or an automatic resume continues
// that update on a new queue record, which keeps both. Automatic site updates have no person and stay out (#2263).

const { FieldValue } = require("firebase-admin/firestore");

const startedActivity = (actor) => ({
  triggeredBy: actor.uid,
  triggeredByEmail: actor.email ?? null,
  triggeredAt: FieldValue.serverTimestamp(),
});

const continuedActivity = (queue) =>
  queue.triggeredBy
    ? {
        triggeredBy: queue.triggeredBy,
        triggeredByEmail: queue.triggeredByEmail ?? null,
        triggeredAt: queue.triggeredAt ?? queue.createdAt,
      }
    : {};

module.exports = { startedActivity, continuedActivity };

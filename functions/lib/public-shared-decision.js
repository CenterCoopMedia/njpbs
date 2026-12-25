"use strict";

// The finished replies that many readers need and that cost many reads to build: the story list and
// Home. One record for each holds the reply and the identity of everything it was built from, so one
// instance builds it after a content change and every other instance takes it with one read. The
// caller reads the control documents first (public-decision-cache.js). A record with another
// identity, a missing record and an unreadable record all mean the same: build the reply.

const COLLECTION = "system/publicDeployment/sharedDecisions";
// Firestore refuses a document of 1 MiB. A larger reply stays in the memory of its instance.
const MAX_GZIP_BYTES = 900 * 1024;
const NAMES = Object.freeze({ "/_publication.json": "posts", "/": "home", "/_home-sources.json": "home-sources" });

const sharedDecisionName = (path) => (Object.hasOwn(NAMES, path) ? NAMES[path] : null);

/** The reply format belongs to the deployed code, which can change without a new renderer. */
const identityOf = (requestKey, validatorKey) =>
  JSON.stringify([1, process.env.K_REVISION ?? "", requestKey, validatorKey]);

async function readSharedDecision({ firestore, name, requestKey, validatorKey, now, log }) {
  try {
    const stored = (await firestore.doc(`${COLLECTION}/${name}`).get()).data();
    if (stored?.identity !== identityOf(requestKey, validatorKey) || !Buffer.isBuffer(stored.gzip)) return null;
    if (stored.endsAt !== null && !(stored.endsAt > now)) return null;
    return { gzip: stored.gzip, endsAt: stored.endsAt, hasReuse: stored.hasReuse === true };
  } catch (error) {
    log.warn?.("shared public decision unavailable", { name, step: "read", code: error?.code ?? null });
    return null;
  }
}

async function writeSharedDecision({ firestore, name, requestKey, validatorKey, gzip, endsAt, hasReuse, log }) {
  const fits = gzip.length <= MAX_GZIP_BYTES;
  // One line for each build, so the log shows how often a content change costs a build.
  log.info?.("shared public decision built", { name, bytes: gzip.length, stored: fits });
  if (!fits) return;
  try {
    const identity = identityOf(requestKey, validatorKey);
    await firestore.doc(`${COLLECTION}/${name}`).set({ identity, gzip, endsAt, hasReuse });
  } catch (error) {
    log.warn?.("shared public decision unavailable", { name, step: "write", code: error?.code ?? null });
  }
}

module.exports = { sharedDecisionName, readSharedDecision, writeSharedDecision, MAX_GZIP_BYTES };

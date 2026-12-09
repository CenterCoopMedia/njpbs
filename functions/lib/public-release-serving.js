"use strict";

const { parseStoredPublicReleaseSelector } = require("./public-release-pair");
const { publicationTarget, assertPublicationDatabase } = require("./publication-target");

function assertServingDatabase(firestore, environment) {
  const target = publicationTarget(environment);
  const emulator =
    /^demo-[a-z0-9-]+$/.test(firestore.projectId ?? "") &&
    /^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "");
  if (!emulator) assertPublicationDatabase(firestore, target);
}

/** Exactly one strongly consistent document read. Never owner/catalog enumeration. */
async function readPublicReleaseSelector({ firestore, environment, now = Date.now }) {
  assertServingDatabase(firestore, environment);
  const readStartedAt = now();
  const selector = parseStoredPublicReleaseSelector((await firestore.doc("system/publicDeployment").get()).data());
  return { environment, selector, readStartedAt };
}

module.exports = { readPublicReleaseSelector };

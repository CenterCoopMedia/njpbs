"use strict";

const { isPublicDeploymentIdentifier } = require("./public-deployment-pointer");
const { PublicReleaseProtocolError, publicReleaseDigest } = require("./public-release-pair");
const { publicationTarget, assertPublicationDatabase } = require("./publication-target");

const PAIRS = "system/publicReleasePairs";
function assertPrivatePairResources(pair) {
  if (
    pair.publisher.application !== `njpbs-pair-publisher-${pair.publicWorker.incarnation}` ||
    pair.publicWorker.service !== `njpbs-pair-slot-${pair.publicWorker.incarnation}`
  )
    throw new PublicReleaseProtocolError();
  const targets = [publicationTarget("production"), publicationTarget("development")];
  const liveWorkers = new Set(targets.flatMap((target) => [target.workerName, target.publisherWorker]));
  if (
    liveWorkers.has(pair.publisher.application) ||
    liveWorkers.has(pair.publicWorker.service) ||
    targets.some((target) => pair.publisher.journalNamespace === target.serializerId)
  )
    throw new PublicReleaseProtocolError();
}
function publicReleasePairKey(pairId) {
  if (!isPublicDeploymentIdentifier(pairId)) throw new PublicReleaseProtocolError();
  return publicReleaseDigest({ kind: "pair-document", schemaVersion: 2, pairId });
}
function publicReleasePairPath(pairId) {
  return `${PAIRS}/entries/${publicReleasePairKey(pairId)}`;
}
function assertPublicReleasePairDatabase(firestore, pair) {
  assertPrivatePairResources(pair);
  const emulator =
    /^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "") &&
    /^demo-[a-z0-9-]+$/.test(firestore.projectId);
  if (!emulator) assertPublicationDatabase(firestore, publicationTarget(pair.environment));
}

module.exports = { publicReleasePairPath, assertPublicReleasePairDatabase, assertPrivatePairResources };

"use strict";

const p = require("./public-release-pair");
function refuse() { throw new p.PublicReleaseProtocolError(); }

/** Schema one keeps its existing queue allocation; a schema-two root is refused. */
async function preparePairPublicationRequestInTransaction({ firestore, transaction, endpoint, actorUid, collection }) {
  if (!["save", "transition"].includes(endpoint) || !actorUid || !["cmsPages", "cmsPosts"].includes(collection)) refuse();
  const root = (await transaction.get(firestore.doc("system/publicDeployment"))).data();
  if (root?.schemaVersion === 2) refuse();
  return null;
}

async function readPendingPairWithdrawalInTransaction() { refuse(); }
module.exports = { preparePairPublicationRequestInTransaction, readPendingPairWithdrawalInTransaction };

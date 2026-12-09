"use strict";

const { addressedPublishChanges } = require("./publish-build-state");
const FROZEN_TYPES = new Set(["program", "event", "sponsor", "newsletter"]);
const KIND_LABELS = { program: "Program", event: "Event", sponsor: "Sponsor", newsletter: "Newsletter" };
const RETIRED = "since the full-site build was retired on October 13, 2026";

// Routed families stay frozen until their owner is ready. Card-only kinds use
// approval context publication instead of this detail/schedule path.
function frozenKindMessage(type) {
  const label = KIND_LABELS[type];
  if (type === "sponsor" || type === "newsletter") {
    return `Use Approve to publish this ${label} card. It has no detail page and cannot be scheduled.`;
  }
  return `${label} records cannot publish or unpublish ${RETIRED}. Live ${type} pages stay as they are. Ask an administrator.`;
}

async function recordPublicationReady({ firestore, transaction, documentId, document, withdrawal }) {
  const { recordFamily, readRecordPublicationPrerequisites } = require("./no-build-record-publication");
  const family = recordFamily(document);
  if (!family || !documentId) return false;
  const { readNoBuildFamilyAdmission, selectsNoBuildRecord } = require("./no-build-family-admission");
  const config = await readNoBuildFamilyAdmission({ firestore, transaction });
  const { state } = await require("./no-build-record-ownership").readNoBuildRecordOwner({
    firestore,
    transaction,
    documentId,
  });
  if (withdrawal && state) return true;
  if (!state && !selectsNoBuildRecord(config, family, documentId)) return false;
  await readRecordPublicationPrerequisites({ firestore, transaction, family });
  return true;
}
async function readFrozenLibraryPublicationMessage({
  firestore,
  transaction,
  collection,
  documentId,
  document,
  withdrawal = false,
}) {
  if (collection !== "cmsPosts" || !FROZEN_TYPES.has(document?.type)) return null;
  if (await recordPublicationReady({ firestore, transaction, documentId, document, withdrawal })) return null;
  return frozenKindMessage(document.type);
}

async function assertRequestedLibraryPublicationAvailable({ firestore, transaction, changes }) {
  const selected = addressedPublishChanges(changes).filter(
    (change) => change.collection === "cmsPosts" && change.operation !== "withdraw",
  );
  if (!selected.length) return;
  const rows = await transaction.getAll(...selected.map((change) => firestore.doc(`cmsPosts/${change.id}`)));
  const frozen = rows.filter((row) => FROZEN_TYPES.has(row.data()?.type));
  if (!frozen.length) return;
  throw Object.assign(new Error(frozenKindMessage(frozen[0].data().type)), {
    status: 409,
    code: "library_publication_unavailable",
  });
}

module.exports = { readFrozenLibraryPublicationMessage, assertRequestedLibraryPublicationAvailable };

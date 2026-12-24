"use strict";

const { can, canEditContent } = require("./rbac");
const {
  authorizeContentRead,
  contentResource,
  contentResourceSection,
  isUnassignedPostDraft,
} = require("./content-authorization");
const { CONTENT_DOCUMENT_CONTRACTS } = require("./content-document-contract");
const { isSectionId } = require("./content-sections");
const { readTemplateDraft } = require("./post-templates");
const { isSpanishEdition } = require("./spanish-edition");
const { resolveStoryCredits } = require("./story-credits");
const { FORBIDDEN_MESSAGE, SaveRejection } = require("./save-rejection");

// Keep the tombstone response aligned with cmsGetContent. A deleted record is
// neither a blank create base nor an editable stored record, so the editor must
// not hydrate, clone, or save it back into existence.
const DELETED_MESSAGE = "This record is no longer available.";

// A duplicate starts from the exact saved Post the server read, never from the
// mutable browser form. Copy only editor-owned Post fields, then clear every
// publication and story-date decision that must belong to the new record.
function duplicatedPostDocument(source) {
  const copied = {};
  for (const field of Object.keys(CONTENT_DOCUMENT_CONTRACTS.post.fields)) {
    if (Object.prototype.hasOwnProperty.call(source, field)) copied[field] = source[field];
  }
  delete copied.publishAt;
  delete copied.scheduledPublicationTransport;
  // A correction tells readers about an error in the source story.
  delete copied.corrections;
  if (copied.liveBlog)
    copied.liveBlog = {
      ...copied.liveBlog,
      updates: copied.liveBlog.updates
        .filter((entry) => entry.withdrawal === undefined)
        .map((entry, index) => {
          const copy = { ...entry, id: `tmp-copy-${index}` };
          delete copy.correction;
          if (copy.followUps !== undefined)
            copy.followUps = copy.followUps
              .filter((item) => item.withdrawal === undefined)
              .map((item, followIndex) => {
                const followUp = { ...item, id: `tmp-copy-${index}-${followIndex}` };
                delete followUp.correction;
                delete followUp.withdrawal;
                return followUp;
              });
          return copy;
        }),
    };
  return {
    ...copied,
    type: "post",
    status: "draft",
    title: `Copy of ${typeof source.title === "string" && source.title.trim() ? source.title : "Untitled Post"}`,
    date: "",
    recordMeaningfulUpdate: false,
    showUpdatedDate: false,
    credits: resolveStoryCredits(source),
  };
}

async function readPostSaveSource({
  tx,
  firestore,
  collection,
  docId,
  stored,
  creating,
  currentPrincipal,
  user,
  log,
  automationAccount,
  requestedDocument,
  postSource,
  postTemplate,
  spanishEditionRequest,
}) {
  let duplicateSource = null;
  if ((creating || spanishEditionRequest) && postSource !== undefined) {
    const sourceRef = firestore.collection("cmsPosts").doc(postSource.id);
    const sourceSnap = await tx.get(sourceRef);
    duplicateSource = sourceSnap.exists ? sourceSnap.data() : null;
    const sourceSection = contentResourceSection({
      collection: "cmsPosts",
      documentId: postSource.id,
      stored: duplicateSource,
    });
    const sourceDecision = authorizeContentRead(currentPrincipal, {
      exists: true,
      resource: {
        ownerId: duplicateSource?.createdBy,
        section: sourceSection,
        ...(isUnassignedPostDraft(duplicateSource) ? { unassignedDraft: true } : {}),
      },
    });
    if (!sourceDecision.allowed) {
      log.warn("cmsSaveContent denied", {
        uid: user.uid,
        collection,
        documentId: docId,
        sourceDocumentId: postSource.id,
        reason: `duplicate source: ${sourceDecision.reason}`,
      });
      throw new SaveRejection(403, FORBIDDEN_MESSAGE);
    }
    if (!sourceSnap.exists || duplicateSource?.deleted === true) {
      throw new SaveRejection(404, "The Post to duplicate is no longer available.");
    }
    if (duplicateSource.type !== "post") {
      throw new SaveRejection(
        400,
        spanishEditionRequest
          ? "Only a saved Post can have a Spanish edition."
          : "Only a saved Post can be duplicated.",
      );
    }
    if (isSpanishEdition(duplicateSource)) {
      throw new SaveRejection(409, "A Spanish edition cannot be used to create another Post.");
    }
    if (spanishEditionRequest) {
      if (
        automationAccount ||
        !can(currentPrincipal, "content.create", { ownerId: user.uid, section: sourceSection })
      ) {
        throw new SaveRejection(403, FORBIDDEN_MESSAGE);
      }
      if (
        duplicateSource.status === "archived" ||
        !isSectionId(sourceSection) ||
        (duplicateSource.locale !== undefined && duplicateSource.locale !== "en")
      ) {
        throw new SaveRejection(409, "Choose an active English Post with an editorial area.");
      }
      if (stored) {
        const editionResource = contentResource({ collection, documentId: docId, stored });
        if (!canEditContent(currentPrincipal, editionResource)) {
          throw new SaveRejection(403, FORBIDDEN_MESSAGE);
        }
        if (stored.editionOf !== postSource.id || stored.locale !== "es" || stored.deleted === true) {
          throw new SaveRejection(409, "The Spanish edition is unavailable.");
        }
        return { persisted: stored, isCreate: false, mintedIds: {}, replayed: true };
      }
    }
    if (duplicateSource.version !== postSource.version) {
      throw new SaveRejection(
        409,
        spanishEditionRequest
          ? "The original Post changed. Reload it before creating the Spanish edition."
          : "This Post changed since you opened it. Reload before duplicating it.",
      );
    }
    if (duplicateSource.section !== undefined && !isSectionId(duplicateSource.section)) {
      throw new SaveRejection(409, "This Post's editing group is no longer available. Reload before duplicating it.");
    }
  }
  // Read the versioned snapshot in this same transaction. A lost-response
  // retry returns its existing draft even if the template was later retired.
  const document = spanishEditionRequest
    ? { type: "post", title: "", blocks: [], tags: [] }
    : creating && postTemplate !== undefined
      ? {
          ...(await readTemplateDraft({
            firestore,
            transaction: tx,
            principal: currentPrincipal,
            selection: postTemplate,
          })),
          ...requestedDocument,
        }
      : duplicateSource === null
        ? requestedDocument
        : duplicatedPostDocument(duplicateSource);
  return { document, duplicateSource };
}

// Read the target and its source under the same transaction and fresh principal.
async function readSaveSource({
  tx,
  firestore,
  ref,
  collection,
  docId,
  currentPrincipal,
  user,
  log,
  automationAccount,
  requestedDocument,
  requestedSection,
  recordIdWasProvided,
  seedFromLegacyPage,
  postSource,
  postTemplate,
  templateCreateRef,
  spanishEditionRequest,
}) {
  // The read: create-vs-update, the version-history "before" snapshot, status
  // preservation, the base-version check, and canonical block-id ownership all
  // depend on it. cmsPosts with a minted id is always a create.
  const snap = await tx.get(ref);
  const stored = snap.exists ? snap.data() : null;
  const creating = stored === null;
  const spanishEdition = spanishEditionRequest || isSpanishEdition(stored);
  const templateCreateReceipt = templateCreateRef === null ? null : (await tx.get(templateCreateRef)).data();
  const postSaveSource = await readPostSaveSource({
    tx,
    firestore,
    collection,
    docId,
    stored,
    creating,
    currentPrincipal,
    user,
    log,
    automationAccount,
    requestedDocument,
    postSource,
    postTemplate,
    spanishEditionRequest,
  });
  if (postSaveSource.replayed) return postSaveSource;
  const { document, duplicateSource } = postSaveSource;
  const effectiveRequestedSection = duplicateSource?.section ?? requestedSection;

  // The desk every authorization decision below is made against (#845), resolved
  // once so the tombstone read, the legacy-seed read and the write decision cannot
  // disagree about which section this document sits in. A page takes its
  // server-owned area; an existing record its stored desk; a record create the desk
  // it asks to be created into, which the registry check further down still has to
  // accept before the document commits.
  const resourceSection = contentResourceSection({
    collection,
    documentId: docId,
    stored,
    requestedSection: effectiveRequestedSection,
  });

  // A tombstone is not a composition base. First apply the same read
  // decision as cmsGetContent so this check does not reveal deleted state
  // to somebody who could not read the record; an authorized editor gets
  // the same unavailable answer as the read boundary. This must precede
  // createOnly, version, status, and write authorization so no save can
  // mutate or return the deleted document.
  if (stored?.deleted === true) {
    const deletedDecision = authorizeContentRead(currentPrincipal, {
      exists: true,
      resource: { ownerId: stored.createdBy, section: resourceSection },
    });
    if (!deletedDecision.allowed) {
      log.warn("cmsSaveContent denied", {
        uid: user.uid,
        collection,
        documentId: docId,
        reason: `deleted target: ${deletedDecision.reason}`,
      });
      throw new SaveRejection(403, FORBIDDEN_MESSAGE);
    }
    log.warn("cmsSaveContent refused a save of a deleted record", {
      uid: user.uid,
      collection,
      documentId: docId,
    });
    throw new SaveRejection(404, DELETED_MESSAGE);
  }

  // A supplied cmsPosts id is update-only. Treat an absent id like an
  // existing record with unknown ownership before returning the more useful
  // bad-request answer: only a principal who could read every record may
  // learn that this one is absent. Contributors and scoped editors get the
  // same refusal they would get for a stored record they do not own.
  if (recordIdWasProvided && creating) {
    const absentRecordDecision = authorizeContentRead(currentPrincipal, {
      exists: true,
      resource: {},
    });
    if (!absentRecordDecision.allowed) {
      log.warn("cmsSaveContent denied", {
        uid: user.uid,
        collection,
        documentId: docId,
        reason: `absent update target: ${absentRecordDecision.reason}`,
      });
      throw new SaveRejection(403, FORBIDDEN_MESSAGE);
    }
    throw new SaveRejection(400, "Unknown record id (omit id to create a record; the server mints it)");
  }

  // When the client opened blocks from a legacy template singleton, clone that source as
  // the base for this new page-id document. This second read stays in the same transaction
  // as the create-only check and write, so the page cannot appear between the checks. A
  // versioned source must still be the exact source the editor saw; otherwise its blocks
  // and the metadata cloned here would describe different revisions. An existing target
  // never reaches the seed: it is authorized and rejected by createOnly below.
  let legacySeed = null;
  if (creating && seedFromLegacyPage !== undefined) {
    const legacyRef = firestore.collection("cmsPages").doc(seedFromLegacyPage.id);
    const legacySnap = await tx.get(legacyRef);

    // Authorize the seed before reporting absence, version, or deletion.
    // For an absent source, simulate an existing record with unknown
    // ownership: a site-wide edit-any principal may receive the useful
    // conflict, while a caller who could be denied a stored source gets the
    // same 403 either way.
    legacySeed = legacySnap.exists ? legacySnap.data() : null;
    // Authorized against the SOURCE document's desk, not the target page's
    // (#845). Reading the legacy singleton is a read of that document, and a
    // template-keyed singleton belongs to no public area, so it carries no desk
    // and a scoped grant is refused: cloning a shared legacy template into a new
    // canonical page is site-wide work. Borrowing the target's desk here would
    // hand a scoped editor a read of a document their grant does not cover.
    const seedDecision = authorizeContentRead(currentPrincipal, {
      exists: true,
      resource: {
        ownerId: legacySeed?.createdBy,
        section: contentResourceSection({
          collection: "cmsPages",
          documentId: seedFromLegacyPage.id,
          stored: legacySeed,
        }),
      },
    });
    if (!seedDecision.allowed) {
      log.warn("cmsSaveContent denied", {
        uid: user.uid,
        collection,
        documentId: docId,
        seedDocumentId: seedFromLegacyPage.id,
        reason: `legacy seed: ${seedDecision.reason}`,
      });
      throw new SaveRejection(403, FORBIDDEN_MESSAGE);
    }
    if (!legacySnap.exists) {
      throw new SaveRejection(409, "The legacy page changed since you opened it. Reload before saving this page.");
    }
    // A soft-deleted legacy singleton is unavailable through the read
    // boundary and must be unavailable as a hidden composition source too.
    // Run this only after source authorization so the answer does not tell
    // an unauthorized caller that the seed exists or is deleted.
    if (legacySeed.deleted === true) {
      log.warn("cmsSaveContent refused a deleted legacy seed", {
        uid: user.uid,
        collection,
        documentId: docId,
        seedDocumentId: seedFromLegacyPage.id,
      });
      throw new SaveRejection(404, DELETED_MESSAGE);
    }
    if (
      seedFromLegacyPage.version === 0
        ? legacySeed.version !== undefined
        : seedFromLegacyPage.version !== legacySeed.version
    ) {
      throw new SaveRejection(409, "The legacy page changed since you opened it. Reload before saving this page.");
    }
  }
  const compositionBase = stored ?? legacySeed;
  return {
    compositionBase,
    creating,
    document,
    duplicateSource,
    effectiveRequestedSection,
    legacySeed,
    spanishEdition,
    stored,
    templateCreateReceipt,
  };
}

module.exports = { readSaveSource };

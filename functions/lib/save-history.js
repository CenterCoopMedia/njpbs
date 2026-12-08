"use strict";

const { isDeepStrictEqual } = require("node:util");
const { AUDIT_COLLECTIONS } = require("./audit");
const { firestoreDocumentBytes, MAX_DOCUMENT_BYTES } = require("./document-size");

// A legacy document already above the new safety budget must still be able to
// cross a protective lifecycle boundary. Compare the complete before and after
// content while ignoring only the fields this transaction necessarily changes
// for that status transition. A changed title, block, metadata field, routing
// field, snapshot, or assignment therefore cannot ride the exception.
const LIFECYCLE_COMPARISON_IGNORED_FIELDS = new Set([
  "status",
  "createdAt",
  "updatedAt",
  "updatedBy",
  "version",
]);

function lifecycleContent(document, { ignorePublishAt = false } = {}) {
  return Object.fromEntries(
    Object.entries(document ?? {}).filter(
      ([key]) =>
        !LIFECYCLE_COMPARISON_IGNORED_FIELDS.has(key) &&
        !(ignorePublishAt && key === "publishAt"),
    ),
  );
}

function isProtectiveLifecycleOnlyTransition(
  stored,
  composed,
  { collection, expectedPageTemplate } = {},
) {
  if (!stored || !composed || stored.status === composed.status) return false;
  // Entering a public state is never a size-relief operation. The exception is
  // only for cancelling a scheduled publish, unpublishing, entering archived,
  // or restoring archived to a non-public workflow state.
  if (composed.status === "published" || composed.status === "scheduled") {
    return false;
  }
  const crossesProtectiveBoundary =
    stored.status === "published" ||
    stored.status === "scheduled" ||
    stored.status === "archived" ||
    composed.status === "archived";

  // Leaving scheduled state also cancels the pending instant. The editor sends
  // a cleared date as an empty string, which normalization replaces with the
  // current timestamp before this comparison. Ignore that scheduling metadata
  // only on the way out of scheduled; entering either public state was refused
  // above, so a content edit cannot use this exception to change a live date.
  const ignorePublishAt = stored.status === "scheduled";
  let storedContent = lifecycleContent(stored, { ignorePublishAt });
  const composedContent = lifecycleContent(composed, { ignorePublishAt });
  // The page-id contract deterministically backfills the canonical editor
  // template on every save. Treat that one server-owned legacy migration as
  // content-preserving, but only when the stored page lacked a template and the
  // composed value is the template derived and validated for this page id.
  if (
    collection === "cmsPages" &&
    storedContent.template === undefined &&
    typeof expectedPageTemplate === "string" &&
    composedContent.template === expectedPageTemplate
  ) {
    storedContent = { ...storedContent, template: expectedPageTemplate };
  }
  return (
    crossesProtectiveBoundary &&
    isDeepStrictEqual(storedContent, composedContent)
  );
}

function prepareSaveHistory({
  firestore, collection, docId, stored, composed,
  creating, liveBlogUpdate, publishesSnapshot, schedulesPublication,
  expectedPageTemplate, conversionFingerprint,
  user, source, versionHistoryEntryFn, documentSizeErrorFn,
}) {
  // Size is checked here, on the fully composed document, because that is the
  // only point where it is known: the publish branch above folds a snapshot of
  // the page into the same document, so a save that fits and a publish that
  // does not are the same request until this line (#531). Firestore would
  // otherwise refuse the commit with an opaque INVALID_ARGUMENT naming no
  // field, at the moment the editor is trying to go live.
  // Both documents this write stores, not only the visible one. The
  // version-history row carries the full before AND after, so it runs to
  // roughly their sum and is what actually hits the ceiling first when a
  // large page is re-published. Checking only `composed` would let that
  // through to the failure this guard exists to replace.
  let historyEntry = versionHistoryEntryFn({
    collection,
    documentId: docId,
    action: liveBlogUpdate === true
      ? "live-blog-update"
      : publishesSnapshot
      ? "publish"
      : schedulesPublication
        ? "schedule"
        : creating
          ? "create"
          : "update",
    before: stored,
    after: composed,
    actorUid: user.uid,
    actorEmail: user.email ?? null,
    source,
  });
  const documentPath = `${collection}/${docId}`;
  const historyRef = firestore
    .collection(AUDIT_COLLECTIONS.versionHistory)
    .doc();
  const historyPath = historyRef.path;
  let boundedLegacyBefore = null;
  const contentSizeError = documentSizeErrorFn(composed, documentPath, {
    publishing: publishesSnapshot,
  });
  let historySizeError = documentSizeErrorFn(historyEntry, historyPath, {
    publishing: publishesSnapshot,
    label: "the version-history row for this save",
  });

  const storedBytes = stored
    ? firestoreDocumentBytes(stored, documentPath)
    : null;
  const composedBytes = firestoreDocumentBytes(composed, documentPath);
  const legacyLifecycleOnly = Boolean(
    historySizeError &&
    !publishesSnapshot &&
    storedBytes !== null &&
    storedBytes <= MAX_DOCUMENT_BYTES &&
    composedBytes <= MAX_DOCUMENT_BYTES &&
    isProtectiveLifecycleOnlyTransition(stored, composed, {
      collection,
      expectedPageTemplate,
    }),
  );
  const effectiveContentSizeError = legacyLifecycleOnly
    ? null
    : contentSizeError;

  // Requiring a document's full before-state beside its repaired after-state
  // can make shortening it impossible even when both content documents fit:
  // the history row stores their sum. Only when the saved document fits and
  // is strictly smaller do we replace that before-state with a bounded
  // receipt in both history and the compliance log. The repaired after-state
  // remains complete.
  // A content-preserving lifecycle transition receives the same bounded
  // before receipt even though its after-state remains above the safety
  // budget. That lets an authorized operator unpublish or archive it
  // without weakening the guard for any content edit.
  if (!effectiveContentSizeError && historySizeError && stored && conversionFingerprint === null &&
      !(collection === "cmsPages" && docId === "home" && stored.homeCompositionVersion === 2)) {
    if (
      composedBytes < storedBytes ||
      legacyLifecycleOnly
    ) {
      boundedLegacyBefore = {
        ...(stored.id === undefined ? {} : { id: stored.id }),
        ...(stored.status === undefined ? {} : { status: stored.status }),
        ...(stored.version === undefined ? {} : { version: stored.version }),
        beforeTruncated: true,
        beforeEstimatedBytes: storedBytes,
      };
      historyEntry = {
        ...versionHistoryEntryFn({
          collection,
          documentId: docId,
          action: liveBlogUpdate === true ? "live-blog-update" : publishesSnapshot ? "publish" : "update",
          before: boundedLegacyBefore,
          after: composed,
          actorUid: user.uid,
          actorEmail: user.email ?? null,
          source,
        }),
        beforeTruncated: true,
        beforeEstimatedBytes: storedBytes,
      };
      historySizeError = documentSizeErrorFn(historyEntry, historyPath, {
        publishing: publishesSnapshot,
        label: "the bounded version-history row for this repair",
      });

      // The ordinary reserve keeps new content comfortably below the hard
      // limit. A legacy lifecycle-only row may consist almost entirely of
      // the already-stored after-state, so accept it only when the measured
      // complete row still fits Firestore's actual limit.
      if (
        legacyLifecycleOnly &&
        historySizeError &&
        firestoreDocumentBytes(historyEntry, historyPath) <=
          MAX_DOCUMENT_BYTES
      ) {
        historySizeError = null;
      }
    }
  }
  return {
    boundedLegacyBefore, documentPath, effectiveContentSizeError, historyEntry,
    historyPath, historyRef, historySizeError,
  };
}

module.exports = { isProtectiveLifecycleOnlyTransition, prepareSaveHistory };

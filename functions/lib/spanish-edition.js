"use strict";

const { createHash } = require("node:crypto");
const { contentVersion } = require("./content-version");
const { isPostRouteSlug, isServerMintableSlugShape, isSpanishPostSlug, postPathFor } = require("./post-slug-contract");
const { parsePublishInstant } = require("./publish-instant");
const { publiclyVisible } = require("./public-video-references");
const { contentLink } = require("./content-link");

const SPANISH_EDITION_REVIEW_REQUIRED = "Approve the translation of this saved Spanish edition before publishing.";

function isSpanishEdition(document) {
  return document != null && Object.hasOwn(document, "editionOf");
}

// One Spanish edition per original. The address stays stable through edits
// to either record and lets concurrent creates converge in one transaction.
function spanishPostEditionId(originalId) {
  const digest = createHash("sha256").update(originalId).digest("hex").slice(0, 32);
  return `edition-es-${digest}`;
}

// The approval belongs to the content that the reviewer read. The save version also goes up when the edition
// is scheduled or assigned to a colleague, so only the content version decides. Leaving the approved state
// removes the approval (lifecycle-transition.js).
function hasSpanishTranslationApproval(document, id, status = "approved") {
  const approval = document?.translationApproval;
  return (
    document?.type === "post" &&
    document.locale === "es" &&
    document.status === status &&
    require("../get-content").isBoundedDocumentId(document.editionOf) &&
    id === spanishPostEditionId(document.editionOf) &&
    Number.isSafeInteger(approval?.reviewedVersion) &&
    approval.reviewedVersion > 0 &&
    typeof approval.approvedBy === "string" &&
    approval.approvedBy.length > 0 &&
    parsePublishInstant(approval.approvedAt) !== null &&
    document.version > approval.reviewedVersion &&
    approval.contentVersion === contentVersion(document)
  );
}

function isLinkedSpanishPost(id, metadata) {
  return (
    metadata?.type === "post" &&
    metadata.locale === "es" &&
    isSpanishPostSlug(metadata.slug) &&
    require("../get-content").isBoundedDocumentId(metadata.editionOf) &&
    id === spanishPostEditionId(metadata.editionOf)
  );
}

function alternatePostId(id, metadata) {
  return isLinkedSpanishPost(id, metadata) ? metadata.editionOf : spanishPostEditionId(id);
}

function visibleEditionPath(document, id, now, contract) {
  if (!document?.published || !publiclyVisible(document)) return undefined;
  const { sourceVersion, publishedAt, metadata } = document.published;
  const instant = parsePublishInstant(publishedAt);
  if (
    metadata?.type !== "post" ||
    !Number.isSafeInteger(sourceVersion) ||
    sourceVersion < 1 ||
    instant === null ||
    instant > now.getTime()
  )
    return undefined;
  if (!isPostRouteSlug(metadata.slug) || (isSpanishPostSlug(metadata.slug) && !isLinkedSpanishPost(id, metadata)))
    return undefined;
  const path = postPathFor(metadata, contract);
  return contentLink(metadata, path).external ? undefined : path;
}

// contract: the active renderer's Post capability (no-build-post-ownership.js).
function visibleAlternatePath(postId, metadata, alternateId, alternate, now, contract) {
  const alternateMetadata = alternate?.published?.metadata;
  const linked = isLinkedSpanishPost(postId, metadata)
    ? metadata.editionOf === alternateId && isServerMintableSlugShape(alternateMetadata?.slug)
    : isLinkedSpanishPost(alternateId, alternateMetadata) && alternateMetadata.editionOf === postId;
  return linked ? visibleEditionPath(alternate, alternateId, now, contract) : undefined;
}

module.exports = {
  SPANISH_EDITION_REVIEW_REQUIRED,
  isSpanishEdition,
  spanishPostEditionId,
  hasSpanishTranslationApproval,
  isLinkedSpanishPost,
  alternatePostId,
  visibleAlternatePath,
  visibleEditionPath,
};

"use strict";

/** The admin address an alert opens. admin/tests/media-alerts.test.tsx compares it with the admin's own link. */
function mediaAlertPath({ kind, collectionId, ref, itemKind, commentId }) {
  if (kind === "collection_shared") return `/media/collections/${encodeURIComponent(collectionId)}`;
  const library =
    ref.backend === "s3"
      ? `/media/videos/${encodeURIComponent(ref.sourceId)}`
      : itemKind === "audio"
        ? "/media/voiceovers"
        : "/media/images";
  return `${library}?asset=${encodeURIComponent(ref.id)}&comment=${commentId}`;
}

module.exports = { mediaAlertPath };

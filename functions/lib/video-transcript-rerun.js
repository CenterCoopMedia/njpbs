"use strict";

// A new run of an automatic draft that nobody touched, after the free worker got better.
//
// - scripts/queue-transcript-drafts.mjs --again-before puts the draft in DRAFT_QUEUE with `replaces`, the ID of the old
//   draft. It goes behind each video that has no draft yet.
// - The new run is a new job, so staff see the old draft until the new one is ready. One transaction then shows the new
//   draft and ends the old one as "stale", which no list shows. A run that hears no speech replaces the old text too.
// - A draft that a person touches keeps its place: the start and the end of the run both ask `readReplaceable`. A run
//   that fails changes nothing.

const { mediaComments } = require("./media-feedback");

const JOBS = "mediaSourceTranscriptJobs";

/** Whether this is a finished automatic draft that nobody edited, reviewed, approved, aligned or saves now. */
const isUntouched = (job, now) =>
  job?.automatic === true &&
  job.phase === "ready" &&
  !job.editRevision &&
  job.reviewedRevision == null &&
  !job.captionApproval &&
  !job.alignmentRequestId &&
  !Object.values(job.exportWriteLeases ?? {}).some((until) => until > now);

/** The old draft, when a new run can take its place. A comment names a passage of the old text, so it keeps the draft. */
async function readReplaceable(get, { firestore, id, asset, now }) {
  const job = (await get(firestore.collection(JOBS).doc(id))).data();
  if (
    !isUntouched(job, now) ||
    job.sourceObjectKey !== asset.objectKey ||
    job.sourceObjectVersionId !== asset.objectVersionId
  )
    return null;
  const comments = mediaComments(firestore, { backend: "s3", sourceId: job.sourceId, id: job.assetId });
  return (await get(comments.where("passage.transcriptId", "==", id).limit(1))).empty ? job : null;
}

module.exports = { isUntouched, readReplaceable };

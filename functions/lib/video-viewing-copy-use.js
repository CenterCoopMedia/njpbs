"use strict";

/**
 * True while a transcript, word alignment or clip still reads the current viewing copy.
 * A new viewing copy waits for that work, because each job stops when its input changes.
 * New work reads the asset in its admission transaction, so a promotion that reads this
 * in its own transaction cannot miss a job admitted at the same moment.
 */
async function viewingCopyInUse(firestore, assetId, tx = null) {
  const active = (collection) => {
    const query = firestore.collection(collection).where("assetId", "==", assetId).where("active", "==", true);
    return tx ? tx.get(query) : query.get();
  };
  const [transcripts, alignments, clips] = await Promise.all([
    active("mediaSourceTranscriptJobs"),
    active("mediaSourceTranscriptAlignmentJobs"),
    active("mediaSourceClipJobs"),
  ]);
  // An export of the whole original has no viewing-copy input.
  return !transcripts.empty || !alignments.empty || clips.docs.some((row) => Boolean(row.data().inputObjectKey));
}

module.exports = { viewingCopyInUse };

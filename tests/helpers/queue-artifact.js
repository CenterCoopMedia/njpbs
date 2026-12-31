import coordinator from "../../functions/lib/public-deployment-coordinator.js";

/** Reserves a build batch and writes it on a publish queue record, as records from the retired serializer have it. */
export async function bindQueueArtifact({ firestore, queueId, buildBatchId = queueId, commitSha }) {
  const { batch } = await coordinator.reservePublicBuildBatch({
    firestore,
    buildBatchId,
    commitSha,
    staticPostQueueId: queueId,
  });
  const artifactBuild = {
    buildBatchId: batch.buildBatchId,
    generation: batch.generation,
    commitSha: batch.commitSha,
    cutoffAt: batch.cutoffAt,
  };
  await firestore.doc(`cmsPublishQueue/${queueId}`).update({ artifactBuild });
  return artifactBuild;
}

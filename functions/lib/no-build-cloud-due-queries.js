"use strict";

const { OWNER_COLLECTION } = require("./no-build-post-ownership");
const { aggregateOutputQueuePath } = require("./aggregate-output-due");

/** Admin SDK forms of the minute due-work queries (#1140). Each returns due
 * work only, so its reads do not grow with the number of publication owners. */
function cloudDueQueries(firestore) {
  return {
    listDueAggregateOutputs: async (operationId, now) =>
      (
        await firestore
          .doc(aggregateOutputQueuePath(operationId))
          .collection("backgroundOutputs")
          .where("aggregateDueAt", "<=", now)
          .select("revision")
          .get()
      ).docs.map((row) => ({ path: row.ref.path, revision: row.data().revision })),
    listReservedHomeBuilds: async () =>
      (
        await firestore.collection("cmsPublishQueue").where("homeFullBuild.status", "==", "reserved").select().get()
      ).docs.map((row) => row.id),
    /** The Post operations that still name a full Home build. No new operation reserves one. */
    listHomeBuilds: async () =>
      (
        await firestore.collection("cmsPublishQueue").where("homeFullBuild.status", "in", ["reserved", "queued"]).get()
      ).docs.flatMap((row) => {
        const { noBuildPost, homeFullBuild, homeAffected, backgroundRuntime } = row.data();
        return noBuildPost
          ? [
              {
                queueId: row.id,
                postId: noBuildPost.postId,
                status: homeFullBuild.status,
                homeAffected: homeAffected === true,
                visible: noBuildPost.visible !== false,
                backgroundRuntime,
              },
            ]
          : [];
      }),
    listDuePreparations: async (contextDigest) =>
      (
        await firestore
          .collectionGroup("backgroundPreparation")
          .where("contextDigest", "==", contextDigest)
          .where("status", "in", ["pending", "building", "failed"])
          .get()
      ).docs
        .filter((row) => row.id === contextDigest && row.ref.parent.parent?.parent.id === "cmsPublishQueue")
        .map((row) => ({ queueId: row.ref.parent.parent.id, preparation: row.data() })),
    listOwnersForOperations: async (operationIds) => {
      const owners = [];
      for (let offset = 0; offset < operationIds.length; offset += 30) {
        const rows = await firestore
          .collection(OWNER_COLLECTION)
          .where("operationId", "in", operationIds.slice(offset, offset + 30))
          .get();
        owners.push(...rows.docs.map((row) => row.data()));
      }
      return owners;
    },
  };
}

module.exports = { cloudDueQueries };

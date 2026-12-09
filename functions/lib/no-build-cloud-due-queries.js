"use strict";

const { OWNER_COLLECTION } = require("./no-build-post-ownership");

/** Admin SDK forms of the minute due-work queries (#1140). Each returns due
 * work only, so its reads do not grow with the number of publication owners. */
function cloudDueQueries(firestore) {
  return {
    listReservedHomeBuilds: async () =>
      (
        await firestore.collection("cmsPublishQueue").where("homeFullBuild.status", "==", "reserved").select().get()
      ).docs.map((row) => row.id),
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

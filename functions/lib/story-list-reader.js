"use strict";

// The published story list of one Post, resolved against the Posts that are live now (#351).
// The list is an extra on the page: a list with unusable data gives no list, never an error.

const { FieldPath } = require("firebase-admin/firestore");
const { STORY_LISTS_COLLECTION, publishedStoryList, isStoryListItems } = require("./story-list");
const { visibleEditionPath } = require("./spanish-edition");
const { resolveDisplayDate } = require("./editorial-dates");
const { leadMediaAssetIds, readPostLeadMedia } = require("./post-lead-media");
const { pairedAssetPaths } = require("./joined-records");
const { assertPublishedAssetProjection } = require("./published-media-safety");
const { assertPublishedMediaReadiness } = require("./public-deployment");

const MEMBER_FIELDS = [
  "status",
  "deleted",
  "publiclyVisible",
  "published.sourceVersion",
  "published.publishedAt",
  "published.metadata",
];

/** The published list that holds a Post. Publication keeps a Post in one list; the first id wins otherwise. */
async function publishedListFor(firestore, transaction, postId) {
  const rows = await transaction.get(
    firestore
      .collection(STORY_LISTS_COLLECTION)
      .where("published.postIds", "array-contains", postId)
      .orderBy(FieldPath.documentId())
      .limit(1),
  );
  return rows.empty ? null : publishedStoryList(rows.docs[0].data());
}

/** Lead pictures that may be shown now. A picture that may not be shown is left out. */
async function memberImages(firestore, transaction, assetIds, deployment) {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return [];
  const media = await transaction.getAll(...pairedAssetPaths(ids).map((path) => firestore.doc(path)));
  let uploadedMediaReady = false;
  if (media.some((row, index) => index % 2 === 0 && row.data()?.source === "upload")) {
    const pointer = deployment ?? (await transaction.get(firestore.doc("system/publicDeployment"))).data();
    try {
      assertPublishedMediaReadiness(pointer);
      uploadedMediaReady = true;
    } catch {
      uploadedMediaReady = false;
    }
  }
  return ids.flatMap((id, index) => {
    try {
      const image = assertPublishedAssetProjection({
        assetId: id,
        owner: "story list",
        privateSnapshot: media[index * 2],
        publicSnapshot: media[index * 2 + 1],
        uploadedMediaReady,
      });
      const { url, mimeType, width, height, thumbnails } = image;
      return [{ id, url, mimeType, width, height, ...(thumbnails ? { thumbnails } : {}) }];
    } catch {
      return [];
    }
  });
}

async function readStoryList({ firestore, transaction, postId, document, now, contractFor, deployment }) {
  const list = await publishedListFor(firestore, transaction, postId);
  if (!list || !list.postIds.includes(postId)) return null;
  const others = list.postIds.filter((id) => id !== postId);
  if (!others.length) return null;
  const rows = await transaction.getAll(...others.map((id) => firestore.doc(`cmsPosts/${id}`)), {
    fieldMask: MEMBER_FIELDS,
  });
  // The page's own record can be a prospective one, so the caller supplies it.
  const members = new Map([[postId, document], ...rows.map((row) => [row.id, row.data()])]);
  const contract = await contractFor([...members.values()].map((member) => member?.published?.metadata));
  const assetIds = [];
  const items = list.postIds.flatMap((id) => {
    const member = members.get(id);
    const metadata = member?.published?.metadata;
    const path = visibleEditionPath(member, id, now, contract);
    if (!path || typeof metadata.title !== "string" || !metadata.title.trim()) return [];
    const date = resolveDisplayDate(metadata);
    const [assetId] = leadMediaAssetIds(readPostLeadMedia(metadata));
    if (assetId) assetIds.push(assetId);
    return [
      {
        title: metadata.title.trim(),
        path,
        ...(date ? { date } : {}),
        ...(assetId ? { assetId } : {}),
        ...(id === postId ? { current: true } : {}),
      },
    ];
  });
  if (!isStoryListItems(items)) return null;
  return { name: list.name, items, assets: await memberImages(firestore, transaction, assetIds, deployment) };
}

/** True when a published list holds this Post, so its page needs the reader above. */
async function hasPublishedStoryList(firestore, transaction, postId) {
  return (await publishedListFor(firestore, transaction, postId)) !== null;
}

module.exports = { readStoryList, hasPublishedStoryList };

"use strict";

const { objectKeyWithinSource } = require("./media-sources");
const { parseSourceMediaAsset, sourceMediaFileVersion } = require("./source-media-contract");

const MAX_LISTED_CLIPS = 50;

function videoInSource(source, snapshot) {
  const asset = snapshot.exists ? parseSourceMediaAsset(snapshot.id, snapshot.data()) : null;
  return asset && asset.sourceId === source.id && objectKeyWithinSource(source, asset.objectKey) ? asset : null;
}

// A clip saved from an earlier file of its original may show different pictures than the same range
// does now. A video linked to its original without a file version has nothing to compare.
function savedFromEarlierFile(clip, original) {
  const { fileVersion } = clip.parentSource;
  return Boolean(fileVersion) && fileVersion !== sourceMediaFileVersion(original.objectVersionId);
}

function clipLink(video, clip, original) {
  const { inMs, outMs } = clip.parentSource;
  return {
    id: video.id,
    name: video.name,
    ...(inMs === undefined ? {} : { inMs, outMs }),
    earlierFile: savedFromEarlierFile(clip, original),
  };
}

/**
 * The video a clip was saved from, and the clips saved from a video (#396). `original` is null when
 * the video has no original, or when its original has left the library.
 * @returns the links, plus the stored records of the videos they name, for server use only.
 */
async function readVideoClipLinks(firestore, source, assetId) {
  const videos = firestore.collection("mediaSourceAssets");
  const asset = videoInSource(source, await videos.doc(assetId).get());
  if (!asset) return null;
  const parentId = asset.parentSource?.sourceId === source.id ? asset.parentSource.assetId : null;
  const [parentSnapshot, saved] = await Promise.all([
    parentId ? videos.doc(parentId).get() : null,
    videos
      .where("parentSource.assetId", "==", asset.id)
      .where("lifecycle", "==", "active")
      .limit(MAX_LISTED_CLIPS + 1)
      .get(),
  ]);
  const original = parentSnapshot ? videoInSource(source, parentSnapshot) : null;
  const clips = saved.docs
    .slice(0, MAX_LISTED_CLIPS)
    .map((snapshot) => videoInSource(source, snapshot))
    .filter((clip) => clip?.parentSource?.assetId === asset.id)
    .sort((a, b) => (a.parentSource.inMs ?? 0) - (b.parentSource.inMs ?? 0) || a.name.localeCompare(b.name, "en-US"));
  return {
    original: original ? clipLink(original, asset, original) : null,
    clips: clips.map((clip) => clipLink(clip, clip, asset)),
    more: saved.docs.length > MAX_LISTED_CLIPS,
    assets: [...(original ? [original] : []), ...clips],
  };
}

module.exports = { MAX_LISTED_CLIPS, readVideoClipLinks };

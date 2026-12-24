"use strict";

// The words of all videos in one compact private file, so one search is one request.
//
// The shard worker keeps the file. A finished shard carries `wordsPending` until its words are in the file, and one
// run takes all of them (at most 100 at a time), so a large import does not write the file once for each video.
// The state document names the exact object version. A writer replaces it only when nobody else did, or starts again.
// A missing or unreadable file is built again from the shards, by the worker or by the first search.
//
// The file only says where to look. It can be behind for a moment, so a search checks each video that it found against
// its current shard and its current record before it answers. Old words can miss, they are never shown.
const { FieldValue } = require("firebase-admin/firestore");
const logger = require("firebase-functions/logger");
const { SEARCH_SHARDS, SEARCH_STATE } = require("./video-search-outbox");
const { sourceIdentity, stampCurrent } = require("./video-search-shards");
const { parseSourceMediaAsset, sourceMediaAssetSummary } = require("./source-media-contract");
const { objectKeyWithinSource } = require("./media-sources");

const WORDS_STATE = "video-library-words";
const MAX_VIDEOS = 5000;
const MERGE_VIDEOS = 100;
// A transaction writes at most 500 documents. Rows over this keep their mark for the next run.
const MAX_CLEARED = 400;
const READS_AT_ONCE = 8;
const WRITE_ATTEMPTS = 5;
const RESULT_VIDEOS = 100;
// The page shows 12 videos with 12 passages. The others are there for its filters and need one passage.
const FULL_VIDEOS = 12;
const VIDEO_PASSAGES = 12;
const CONTEXT_CHARACTERS = 90;
const MIN_QUERY = 2;
const MAX_QUERY = 200;
const fold = (text) => text.toLocaleLowerCase("en-US");
const passageId = (assetId, transcriptId, editRevision, segmentIndex, partIndex) =>
  `${assetId}/${transcriptId}/${editRevision}/${segmentIndex}${partIndex ? `/${partIndex}` : ""}`;
const fail = (status, message) => Object.assign(new Error(message), { status });
const unreadable = (error) =>
  ["NoSuchKey", "NoSuchVersion"].includes(error.name) || /^search_(shard|words)_/.test(error.message);

function wordsOf(digest, { asset, chunks, revision }) {
  return {
    digest,
    about: [asset.name, asset.description, ...asset.tags].filter(Boolean).join(" "),
    ...(revision
      ? {
          transcriptId: revision.transcriptId,
          editRevision: revision.editRevision,
          languageCode: revision.languageCode,
          reviewed: revision.reviewed,
        }
      : {}),
    passages: chunks.map((chunk) => [
      chunk.segmentIndex,
      chunk.partIndex,
      chunk.startSeconds,
      chunk.endSeconds,
      chunk.text,
    ]),
  };
}

async function readWords(storage, state, identity) {
  if (state?.identity !== identity) return null;
  try {
    return await storage.readWords(state);
  } catch (error) {
    if (!unreadable(error)) throw error;
    logger.warn("Video search words are unreadable and will be built again", { reason: error.message });
    return null;
  }
}

/** Put all finished shards into the file, and take `removed` videos out of it. */
async function updateVideoSearchWords({ firestore, source, config, storage, removed = [] }) {
  const identity = sourceIdentity(source, config);
  const stateRef = firestore.collection(SEARCH_STATE).doc(WORDS_STATE);
  const shards = firestore.collection(SEARCH_SHARDS);
  for (let conflicts = 0; conflicts < WRITE_ATTEMPTS;) {
    const state = (await stateRef.get()).data();
    // Without a file there is nothing to take out. A build that runs now reads the shards again before it saves.
    if (!state && removed.length) return null;
    const saved = await readWords(storage, state, identity);
    const { docs } = await (
      saved ? shards.where("wordsPending", "==", true).limit(MERGE_VIDEOS) : shards.limit(MAX_VIDEOS)
    ).get();
    // A removal event can come late, after the video was restored. Only a video without a shard now is gone.
    const goneRefs = saved ? removed.filter((id) => Object.hasOwn(saved.videos, id)).map((id) => shards.doc(id)) : [];
    const gone = goneRefs.length
      ? (await firestore.getAll(...goneRefs)).filter((row) => !row.exists).map((row) => row.id)
      : [];
    if (saved && !docs.length && !gone.length) return state;
    const videos = { ...saved?.videos };
    for (const id of gone) delete videos[id];
    for (let index = 0; index < docs.length; index += READS_AT_ONCE) {
      await Promise.all(
        docs.slice(index, index + READS_AT_ONCE).map(async (row) => {
          const shard = row.data();
          delete videos[row.id];
          if (shard.pending || shard.tombstone || shard.identity !== identity) return;
          try {
            videos[row.id] = wordsOf(shard.digest, await storage.read(shard));
          } catch (error) {
            if (!unreadable(error)) throw error;
            logger.warn("A video is left out of the search words", { assetId: row.id, reason: error.message });
          }
        }),
      );
    }
    const file = await storage.putWords({ schema: 1, videos });
    const next = {
      identity,
      ...file,
      videos: Object.keys(videos).length,
      transcripts: Object.values(videos).filter((video) => video.transcriptId).length,
    };
    const written = await firestore.runTransaction(async (tx) => {
      const current = (await tx.get(stateRef)).data();
      const rows = docs.length ? await tx.getAll(...docs.map((row) => row.ref)) : [];
      const goneRows = gone.length ? await tx.getAll(...gone.map((id) => shards.doc(id))) : [];
      // A video that went away meanwhile must not come back with this file, and one that came back must not go away.
      if (
        current?.objectVersion !== state?.objectVersion ||
        rows.some((row) => !row.exists) ||
        goneRows.some((row) => row.exists)
      )
        return false;
      tx.set(stateRef, next);
      rows
        // A shard that was written since it was read here, for example one that just finished, keeps its mark.
        .filter((row, index) => row.data().wordsPending && row.updateTime.isEqual(docs[index].updateTime))
        .slice(0, MAX_CLEARED)
        .forEach((row) => tx.update(row.ref, { wordsPending: FieldValue.delete() }));
      return true;
    });
    if (!written) conflicts++;
    else if (!saved || docs.length < MERGE_VIDEOS) return next;
  }
  throw fail(409, "Video search words changed");
}

const foldedWords = new WeakMap();
function folded(content) {
  let videos = foldedWords.get(content);
  if (!videos) {
    videos = Object.entries(content.videos)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, video]) => ({
        id,
        video,
        about: fold(video.about),
        passages: video.passages.map((row) => fold(row[4])),
      }));
    foldedWords.set(content, videos);
  }
  return videos;
}

/** The passages to send: the matches, and the text beside each one that the page shows with it. */
function passagesOf(id, video, matches) {
  const kept = new Set(matches);
  for (const match of matches) {
    for (const step of [-1, 1]) {
      let characters = 0;
      for (let at = match + step; characters < CONTEXT_CHARACTERS && video.passages[at]; at += step) {
        kept.add(at);
        characters += video.passages[at][4].length + 1;
      }
    }
  }
  return [...kept]
    .sort((a, b) => a - b)
    .map((at) => {
      const [segmentIndex, partIndex, startSeconds, endSeconds, text] = video.passages[at];
      return {
        id: passageId(id, video.transcriptId, video.editRevision, segmentIndex, partIndex),
        assetId: id,
        transcriptId: video.transcriptId,
        editRevision: video.editRevision,
        segmentIndex,
        partIndex,
        startSeconds,
        endSeconds,
        text,
      };
    });
}

/** Find the exact words of `query`. The caller checks access again after this and names the uploaders. */
async function searchVideoWords({ firestore, source, config, storage, query }) {
  const identity = sourceIdentity(source, config);
  const stateRef = firestore.collection(SEARCH_STATE).doc(WORDS_STATE);
  let state = (await stateRef.get()).data();
  let content = await readWords(storage, state, identity);
  if (!content) {
    state = await updateVideoSearchWords({ firestore, source, config, storage });
    content = await storage.readWords(state);
  }
  const needle = fold(query);
  const found = [];
  for (const { id, video, about, passages } of folded(content)) {
    const matches = passages.flatMap((text, at) => (text.includes(needle) ? [at] : []));
    if (matches.length || about.includes(needle)) found.push({ id, video, matches });
  }
  const first = found.slice(0, RESULT_VIDEOS);
  // Read after all storage work, so text that changed or lost its video is not released.
  const current = first.length
    ? await firestore.getAll(
        ...first.map(({ id }) => firestore.collection(SEARCH_SHARDS).doc(id)),
        ...first.map(({ id }) => firestore.collection("mediaSourceAssets").doc(id)),
      )
    : [];
  const items = [];
  first.forEach(({ id, video, matches }, index) => {
    const shard = current[index].data();
    const snapshot = current[index + first.length];
    const asset = parseSourceMediaAsset(snapshot.id, snapshot.data());
    if (
      !shard ||
      shard.pending ||
      shard.tombstone ||
      shard.identity !== identity ||
      shard.digest !== video.digest ||
      !asset ||
      asset.sourceId !== source.id ||
      !objectKeyWithinSource(source, asset.objectKey) ||
      !stampCurrent(shard.assetStamp, snapshot)
    )
      return;
    const shown = matches.slice(0, items.length < FULL_VIDEOS ? VIDEO_PASSAGES : 1);
    items.push({
      asset: sourceMediaAssetSummary(asset),
      matches: matches.length,
      languageCode: video.languageCode ?? null,
      reviewed: video.reviewed ?? false,
      passages: passagesOf(id, video, shown),
    });
  });
  return { items, more: found.length > first.length, videos: state.videos, transcripts: state.transcripts };
}

module.exports = { WORDS_STATE, MIN_QUERY, MAX_QUERY, passageId, updateVideoSearchWords, searchVideoWords };

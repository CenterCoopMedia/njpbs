"use strict";

const { runReadOnlyTransaction } = require("./read-only-transaction");
const { readPendingRecordFamilyInTransaction } = require("./no-build-record-source");

const PROGRAM_KEY_ART_PATH = "/programs/_key-art.json";

/** The accepted Program for the Worker's record renderer, for use while the prepared `programs` output is older.
 * Null keeps the wait for the full build: another family, a release in progress, or a last verified output with no
 * key-art file. The Worker compares the art fields, and the caller rechecks the record identity. */
async function readLiveProgram({ firestore, owner, record, rendererSha, log }) {
  if (record.family !== "programs") return null;
  try {
    // The Worker waits 3 seconds in all for this decision.
    const [{ read, sources }, response] = await Promise.all([
      runReadOnlyTransaction(firestore, (transaction) =>
        readPendingRecordFamilyInTransaction({
          firestore,
          transaction,
          family: "programs",
          rendererSha,
        }),
      ),
      owner.serve(new Request(`https://njpbs.org${PROGRAM_KEY_ART_PATH}`)),
    ]);
    const source = sources.find((value) => value.documentId === record.documentId);
    const document = read.documents.find((value) => value.id === record.documentId);
    if (!document || source?.sourceVersion !== record.sourceVersion || source.snapshotDigest !== record.snapshotDigest)
      return null;
    const assetId = document.published.metadata.keyArtAssetId;
    const asset = read.assets.find((value) => value.id === assetId);
    let programKeyArt;
    if (asset) {
      if (response?.status !== 200) return null;
      const file = await response.json();
      if (file?.schemaVersion !== 1 || !Array.isArray(file.programs)) return null;
      // The build lists no entry for suppressed artwork. The Worker applies the same rule and refuses other missing art.
      programKeyArt = file.programs.find((value) => value?.programId === record.documentId);
    }
    return {
      ...read,
      kind: "published-program",
      documents: [document],
      assets: asset ? [asset] : [],
      ...(programKeyArt ? { programKeyArt } : {}),
    };
  } catch (error) {
    log?.warn?.("live Program read unavailable", {
      recordId: record.documentId,
      reason: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return null;
  }
}

module.exports = { PROGRAM_KEY_ART_PATH, readLiveProgram };

"use strict";

const { runReadOnlyTransaction } = require("./read-only-transaction");
const { readPendingRecordFamilyInTransaction } = require("./no-build-record-source");

const PROGRAM_KEY_ART_PATH = "/programs/_key-art.json";

/** The accepted Programs, and the image descriptions that the last verified output holds for `role`. The description
 * file has the same withdrawal fence as the image files that it names, so a page never names an image that cannot be
 * read. The Worker shows the original image of a Program without a description. */
async function readPrograms({ firestore, owner, rendererSha, role }) {
  // The Worker waits 3 seconds in all for this decision.
  const [family, response] = await Promise.all([
    runReadOnlyTransaction(firestore, (transaction) =>
      readPendingRecordFamilyInTransaction({ firestore, transaction, family: "programs", rendererSha }),
    ),
    owner.serve(new Request(`https://njpbs.org${PROGRAM_KEY_ART_PATH}`), {
      withdrawnAddresses: true,
      withdrawalReader: { recordReaderSha: rendererSha, removesLinks: true },
    }),
  ]);
  const file = response?.status === 200 ? await response.json() : null;
  return {
    ...family,
    art: file?.schemaVersion === 1 && Array.isArray(file[role]) ? file[role] : [],
    expiresAt: response?.headers.get("x-njpbs-background-expires-at") ?? null,
  };
}

/** One accepted Program for the Worker's record renderer, for use while the prepared `programs` output is older or
 * has no page for a new Program. Null keeps the wait for the full build: another family or a release in progress.
 * The caller rechecks the record identity. */
async function readLiveProgram({ firestore, owner, record, rendererSha, log }) {
  if (record.family !== "programs") return null;
  try {
    const { read, sources, art, expiresAt } = await readPrograms({ firestore, owner, rendererSha, role: "programs" });
    const source = sources.find((value) => value.documentId === record.documentId);
    const document = read.documents.find((value) => value.id === record.documentId);
    if (!document || source?.sourceVersion !== record.sourceVersion || source.snapshotDigest !== record.snapshotDigest)
      return null;
    const assetId = document.published.metadata.keyArtAssetId;
    const programKeyArt = art.find((value) => value?.programId === record.documentId);
    return {
      published: {
        ...read,
        kind: "published-program",
        documents: [document],
        assets: read.assets.filter((value) => value.id === assetId),
        ...(programKeyArt ? { programKeyArt } : {}),
      },
      expiresAt: programKeyArt ? expiresAt : null,
    };
  } catch (error) {
    log?.warn?.("live Program read unavailable", {
      recordId: record.documentId,
      reason: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return null;
  }
}

/** Every accepted Program for the Worker's list renderer, for use while the prepared list is older than the newest
 * change of a Program. A withdrawn Program is absent. Null keeps the prepared reply. */
async function readLiveProgramIndex({ firestore, owner, rendererSha, log }) {
  try {
    const { read, art, expiresAt } = await readPrograms({ firestore, owner, rendererSha, role: "grid" });
    const ids = new Set(read.documents.map((document) => document.id));
    return {
      published: {
        ...read,
        kind: "published-program-index",
        programGridArt: art.filter((value) => ids.has(value?.programId)),
      },
      expiresAt: art.length ? expiresAt : null,
    };
  } catch (error) {
    log?.warn?.("live Program list read unavailable", {
      reason: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return null;
  }
}

module.exports = { PROGRAM_KEY_ART_PATH, readLiveProgram, readLiveProgramIndex };

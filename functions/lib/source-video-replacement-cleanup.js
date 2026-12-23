"use strict";

/**
 * Ends the 14 days of a replaced public copy.
 *
 * This hands the exact addresses to the public-copy withdrawal owner and deletes nothing itself.
 * In the transaction that claims the addresses, that owner proves that no published or scheduled
 * content and no shared setting has them. It then deletes them from the public store and proves
 * with a public read that they are gone. When an address is still in use, the owner gives the copy
 * another day, and this hands it over again. Private files are never part of it.
 */
const { FieldPath } = require("firebase-admin/firestore");
const { REQUEST_COLLECTION, withdrawalRequest } = require("./public-video-withdrawal");
const { RETIRED_COPIES } = require("./retired-video-copies");

const BATCH = 10;

async function releaseRetiredCopy({ firestore, ref, now }) {
  await firestore.runTransaction(async (tx) => {
    const row = (await tx.get(ref)).data();
    if (!row || row.expiresAt === null || row.expiresAt > now) return;
    const requestRef = firestore.collection(REQUEST_COLLECTION).doc(row.assetId);
    const request = (await tx.get(requestRef)).data();
    tx.set(requestRef, withdrawalRequest(request, row.urls, now));
    tx.update(ref, { expiresAt: null });
  });
}

/**
 * A dry run changes no row, so `cursor` keeps the last row that it reported and each row is
 * reported once. Returns the new cursor, or null when there was nothing to report.
 */
async function releaseRetiredCopies({ firestore, now, dryRun, cursor = null, log }) {
  const due = firestore
    .collection(RETIRED_COPIES)
    .where("expiresAt", "<=", now)
    .orderBy("expiresAt")
    .orderBy(FieldPath.documentId());
  const rows = await (dryRun && cursor ? due.startAfter(cursor.expiresAt, cursor.id) : due).limit(BATCH).get();
  for (const row of rows.docs) {
    if (dryRun) {
      log.info("Replaced public video copy is due for deletion", { assetId: row.data().assetId, queueId: row.id });
      continue;
    }
    try {
      await releaseRetiredCopy({ firestore, ref: row.ref, now });
    } catch {
      log.warn("Replaced public video copy will be released later", { queueId: row.id });
    }
  }
  const last = rows.docs.at(-1);
  return dryRun && last ? { expiresAt: last.data().expiresAt, id: last.id } : null;
}

module.exports = { releaseRetiredCopies };

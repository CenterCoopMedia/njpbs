"use strict";

/**
 * Ends the 14 days of a replaced public copy.
 *
 * This hands the exact addresses to the public-copy withdrawal owner and deletes nothing
 * itself. That owner reads the players of every page and Post in the transaction that claims
 * the addresses, keeps any address still in use, deletes the rest from the public store and
 * proves with a public read that they are gone. Private files are never part of it.
 *
 * An address can also be pasted as a plain link, which the owner does not read. So this first
 * looks for the exact address in everything that is published or scheduled, and waits another
 * day when it finds one.
 */
const { FieldPath } = require("firebase-admin/firestore");
const { AUDIT_COLLECTIONS, adminLogEntry } = require("./audit");
const { REQUEST_COLLECTION, withdrawalRequest } = require("./public-video-withdrawal");
const { publiclyVisible } = require("./public-video-references");
const { RETIRED_COPIES } = require("./retired-video-copies");

const BATCH = 10;
const SCAN_PAGE = 200;
const RECHECK_MS = 24 * 60 * 60 * 1000;
// Posts, Programs, Events, sponsors and newsletters share cmsPosts. The homepage is in cmsPages.
const CONTENT = ["cmsPosts", "cmsPages"];
const SHARED_SETTINGS = "cmsSettings";

/** The parts of a record that readers see now, or will see when its schedule runs. */
function readerContent({ published, ...working }) {
  if (working.deleted) return [];
  const live = published && { ...published };
  // The addresses that an earlier publication of this record used.
  if (live) delete live.previousVideoCopies;
  return [...(live && publiclyVisible(working) ? [live] : []), ...(working.status === "scheduled" ? [working] : [])];
}

async function writtenAddresses(firestore, urls) {
  const found = new Set();
  for (const collection of [...CONTENT, SHARED_SETTINGS]) {
    const ordered = firestore.collection(collection).orderBy(FieldPath.documentId()).limit(SCAN_PAGE);
    let page = await ordered.get();
    while (!page.empty) {
      for (const row of page.docs) {
        const text = JSON.stringify(collection === SHARED_SETTINGS ? row.data() : readerContent(row.data()));
        for (const url of urls) if (text.includes(url)) found.add(url);
      }
      page = await ordered.startAfter(page.docs.at(-1).id).get();
    }
  }
  return found;
}

async function releaseRetiredCopy({ firestore, ref, now, written }) {
  await firestore.runTransaction(async (tx) => {
    const row = (await tx.get(ref)).data();
    if (!row || row.expiresAt > now) return;
    if (row.urls.some((url) => written.has(url))) {
      tx.update(ref, { expiresAt: now + RECHECK_MS });
      return;
    }
    const requestRef = firestore.collection(REQUEST_COLLECTION).doc(row.assetId);
    const request = (await tx.get(requestRef)).data();
    tx.set(requestRef, withdrawalRequest(request, row.urls, now));
    tx.delete(ref);
    tx.create(
      firestore.collection(AUDIT_COLLECTIONS.adminLogs).doc(),
      adminLogEntry({
        actorUid: "system:video-replacement-cleanup",
        action: "media.video.public_copy.expire",
        target: `mediaSourceAssets/${row.assetId}`,
        after: { urls: row.urls },
      }),
    );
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
  const urls = dryRun ? [] : rows.docs.flatMap((row) => row.data().urls);
  const written = urls.length ? await writtenAddresses(firestore, urls) : new Set();
  for (const row of rows.docs) {
    if (dryRun) {
      log.info("Replaced public video copy is due for deletion", { assetId: row.data().assetId, queueId: row.id });
      continue;
    }
    try {
      await releaseRetiredCopy({ firestore, ref: row.ref, now, written });
      if (row.data().urls.some((url) => written.has(url)))
        log.warn("Replaced public video copy is still linked", { queueId: row.id });
    } catch {
      log.warn("Replaced public video copy will be released later", { queueId: row.id });
    }
  }
  const last = rows.docs.at(-1);
  return dryRun && last ? { expiresAt: last.data().expiresAt, id: last.id } : null;
}

module.exports = { releaseRetiredCopies };

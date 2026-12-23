"use strict";

/**
 * Proves that no published or scheduled content, and no shared setting, has a public video address.
 *
 * An address can be pasted as a plain link, so this reads the full text. That is too much for one
 * transaction. `scanAddresses` reads it page by page before the transaction and keeps the version of
 * each record. `addressesInUse` then runs in the transaction that claims the deletion: it reads all
 * versions again and the full text of each record that is new or changed since the scan.
 */
const { FieldPath } = require("firebase-admin/firestore");
const { publiclyVisible } = require("./public-video-references");

const SCAN_PAGE = 200;
const SHARED_SETTINGS = "cmsSettings";
// Posts, Programs, Events, sponsors and newsletters share cmsPosts. The homepage is in cmsPages.
const COLLECTIONS = ["cmsPosts", "cmsPages", SHARED_SETTINGS];

/** The parts of a record that readers see now, or will see when its schedule runs. */
function readerContent({ published, ...working }) {
  if (working.deleted) return [];
  const live = published && { ...published };
  // The addresses that an earlier publication of this record used.
  if (live) delete live.previousVideoCopies;
  return [...(live && publiclyVisible(working) ? [live] : []), ...(working.status === "scheduled" ? [working] : [])];
}

/** Keeps the addresses that the record has now under its path, so an alert can name the record. */
function collectAddresses(row, urls, places) {
  const record = row.data();
  const text = JSON.stringify(row.ref.parent.id === SHARED_SETTINGS ? record : readerContent(record));
  const used = [...urls].filter((url) => text.includes(url));
  places.delete(row.ref.path);
  if (!used.length) return;
  const title = record.title ?? record.published?.metadata?.title ?? null;
  places.set(row.ref.path, { path: row.ref.path, title, urls: used });
}

async function scanAddresses(firestore, urls) {
  const places = new Map();
  const versions = new Map();
  for (const collection of COLLECTIONS) {
    const ordered = firestore.collection(collection).orderBy(FieldPath.documentId()).limit(SCAN_PAGE);
    let page = await ordered.get();
    while (!page.empty) {
      for (const row of page.docs) {
        collectAddresses(row, urls, places);
        versions.set(row.ref.path, row.updateTime);
      }
      page = await ordered.startAfter(page.docs.at(-1).id).get();
    }
  }
  return { urls: new Set(urls), places, versions };
}

/** The records that have one of the addresses, each with the addresses that it has. */
async function addressesInUse({ firestore, transaction, scan }) {
  const places = new Map(scan.places);
  const removed = new Set(places.keys());
  const changed = [];
  for (const collection of COLLECTIONS) {
    // An empty field list returns the version of each record without its content.
    const rows = await transaction.get(firestore.collection(collection).select());
    for (const row of rows.docs) {
      removed.delete(row.ref.path);
      if (!scan.versions.get(row.ref.path)?.isEqual(row.updateTime)) changed.push(row.ref);
    }
  }
  for (const path of removed) places.delete(path);
  for (let offset = 0; offset < changed.length; offset += SCAN_PAGE) {
    for (const row of await transaction.getAll(...changed.slice(offset, offset + SCAN_PAGE))) {
      if (row.exists) collectAddresses(row, scan.urls, places);
    }
  }
  return [...places.values()];
}

module.exports = { scanAddresses, addressesInUse };

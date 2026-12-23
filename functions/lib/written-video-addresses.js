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

function collectAddresses(row, urls, found) {
  const text = JSON.stringify(row.ref.parent.id === SHARED_SETTINGS ? row.data() : readerContent(row.data()));
  for (const url of urls) if (text.includes(url)) found.add(url);
}

async function scanAddresses(firestore, urls) {
  const found = new Set();
  const versions = new Map();
  for (const collection of COLLECTIONS) {
    const ordered = firestore.collection(collection).orderBy(FieldPath.documentId()).limit(SCAN_PAGE);
    let page = await ordered.get();
    while (!page.empty) {
      for (const row of page.docs) {
        collectAddresses(row, urls, found);
        versions.set(row.ref.path, row.updateTime);
      }
      page = await ordered.startAfter(page.docs.at(-1).id).get();
    }
  }
  return { urls: new Set(urls), found, versions };
}

async function addressesInUse({ firestore, transaction, scan }) {
  const found = new Set(scan.found);
  const changed = [];
  for (const collection of COLLECTIONS) {
    // An empty field list returns the version of each record without its content.
    const rows = await transaction.get(firestore.collection(collection).select());
    for (const row of rows.docs) {
      if (!scan.versions.get(row.ref.path)?.isEqual(row.updateTime)) changed.push(row.ref);
    }
  }
  for (let offset = 0; offset < changed.length; offset += SCAN_PAGE) {
    for (const row of await transaction.getAll(...changed.slice(offset, offset + SCAN_PAGE))) {
      if (row.exists) collectAddresses(row, scan.urls, found);
    }
  }
  return found;
}

module.exports = { scanAddresses, addressesInUse };

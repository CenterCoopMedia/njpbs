"use strict";

const { FieldPath } = require("firebase-admin/firestore");

const PAGE_ROWS = 100;

/**
 * Gives each record of a query and holds one page of them, so the memory does not grow with the
 * number of records (#2068). In a transaction, all pages are one consistent read, and a record that
 * another request changes or adds before the commit starts the transaction again.
 */
async function* rowsByPage(query, transaction = null) {
  const ordered = query.orderBy(FieldPath.documentId()).limit(PAGE_ROWS);
  let next = ordered;
  while (next) {
    const { docs } = await (transaction ? transaction.get(next) : next.get());
    yield* docs;
    next = docs.length < PAGE_ROWS ? null : ordered.startAfter(docs.at(-1).id);
  }
}

module.exports = { PAGE_ROWS, rowsByPage };

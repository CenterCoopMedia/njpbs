"use strict";

const { DocumentReference, Transaction } = require("firebase-admin/firestore");

const readers = new WeakSet();

/**
 * A read-only transaction reads one snapshot of the database, so a second read of a document in
 * it always gives the same answer. This view asks for each document once. Queries, field masks
 * and test transactions go to the transaction unchanged. Never use it for a transaction that writes.
 * @param {any} transaction
 * @returns {any}
 */
function oncePerDocument(transaction) {
  if (!(transaction instanceof Transaction)) return transaction;
  const documents = new Map();
  const getAll = async (...refs) => {
    if (!refs.every((ref) => ref instanceof DocumentReference)) return transaction.getAll(...refs);
    const missing = [...new Map(refs.map((ref) => [ref.path, ref])).values()].filter((ref) => !documents.has(ref.path));
    if (missing.length) {
      const batch = transaction.getAll(...missing);
      missing.forEach((ref, index) => {
        const document = batch.then((rows) => rows[index]);
        // The caller sees the failure through its own await below.
        document.catch(() => {});
        documents.set(ref.path, document);
      });
    }
    return Promise.all(refs.map((ref) => documents.get(ref.path)));
  };
  const get = async (target) =>
    target instanceof DocumentReference ? (await getAll(target))[0] : transaction.get(target);
  const reader = new Proxy(transaction, {
    get(target, key) {
      if (key === "get") return get;
      if (key === "getAll") return getAll;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  readers.add(reader);
  return reader;
}

/** Fetches documents that the next steps read one by one. Each step still reads and checks its own. */
async function readTogether(transaction, refs) {
  if (readers.has(transaction)) await transaction.getAll(...refs);
}

module.exports = { oncePerDocument, readTogether };

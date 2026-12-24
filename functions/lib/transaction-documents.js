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

/** Waits for reads that run at the same time. A failure is the one that the same reads give one after another,
 * and no read is still open when the transaction ends.
 * @param {readonly unknown[]} reads
 * @returns {Promise<any[]>}
 */
async function allInOrder(reads) {
  const results = await Promise.allSettled(reads);
  for (const result of results) if (result.status === "rejected") throw result.reason;
  return results.map((result) => /** @type {PromiseFulfilledResult<unknown>} */ (result).value);
}

module.exports = { oncePerDocument, readTogether, allInOrder };

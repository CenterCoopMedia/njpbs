"use strict";

// Every read-only Firestore transaction goes through this helper (#289). The
// only exceptions pass a readTime that always exists (a reservation cutoff or a
// snapshot readTime); the SDK starts no lazy transaction for those.
//
// Without a readTime, Firestore starts a read-only transaction lazily inside its
// first read and keeps a derived transaction-ID promise on the Transaction. If
// that read rejects, rollback() returns early because there is no write batch,
// so nothing observes the derived promise. Node then reports an unhandled
// rejection, which ends a CLI or Cloud Run process with the raw SDK error before
// its cleanup and bounded refusal run. The caller still receives the read
// failure through the awaited read and runTransaction.
//
// The SDK sets the promise synchronously inside get() and getAll(), so the
// wrapper marks it observed as soon as each read call returns. The field is SDK
// internal; tests/scripts/read-only-transaction.test.js runs the installed SDK
// Transaction and fails if it changes.

const READS = new Set(["get", "getAll"]);
const READ_ONLY = Symbol("read-only transaction");

const isReadOnlyTransaction = (transaction) => transaction[READ_ONLY] === true;

function observeLazyStart(transaction) {
  const pending = transaction._transactionIdPromise;
  if (pending && typeof pending.catch === "function") pending.catch(() => {});
}

function observedTransaction(transaction) {
  if (!transaction || typeof transaction !== "object") return transaction;
  return new Proxy(transaction, {
    get(target, key) {
      if (key === READ_ONLY) return true;
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (typeof key !== "string" || !READS.has(key)) return value.bind(target);
      return (...args) => {
        try {
          return value.apply(target, args);
        } finally {
          observeLazyStart(target);
        }
      };
    },
  });
}

/**
 * Run `read` in a read-only Firestore transaction. The result is typed as
 * Firestore's untyped runTransaction result, as at the callers before #289.
 * @param {{ runTransaction: Function }} firestore
 * @param {(transaction: any) => any} read
 * @param {{ readTime?: unknown, maxAttempts?: number }} [options]
 * @returns {Promise<any>}
 */
function runReadOnlyTransaction(firestore, read, options = {}) {
  return firestore.runTransaction((transaction) => read(observedTransaction(transaction)), {
    ...options,
    readOnly: true,
  });
}

module.exports = { runReadOnlyTransaction, isReadOnlyTransaction };

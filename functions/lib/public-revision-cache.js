"use strict";

// Reads that public Page and Post requests repeat across different paths, such as the chrome
// settings and content links or the Home Post candidates. One instance keeps each read for the
// current public context revision, so a request for another page reuses it. Every admitted edit
// advances that revision (public-context-revision.js), so the next request after an edit reads
// fresh documents. Callers keep clock-dependent checks outside the cached read and apply them
// with each request's time. The lifetime matches the decision cache (public-decision-cache.js)
// for any change outside the revision. The key is the context document version the transaction
// already read; a transaction that read none reads directly.

const { contextVersionReadInTransaction } = require("./public-context-revision");

const LIFETIME_MS = 60_000;
const MAX_ENTRIES = 8;
const entries = new Map();

/** The result of `read()`, reused within one public context revision on this instance. */
async function readForPublicRevision(transaction, name, read) {
  const version = contextVersionReadInTransaction(transaction);
  if (version === undefined) return read();
  const key = `${name}:${version}`;
  const cached = entries.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const value = await read();
  entries.delete(key);
  entries.set(key, { value, expires: Date.now() + LIFETIME_MS });
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
  return value;
}

module.exports = { readForPublicRevision };

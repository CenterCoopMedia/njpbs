// The Firestore emulator runs any query without an index. This setup makes
// every Admin SDK query in a test fail the way production does when
// firestore.indexes.json does not serve it. Delete with
// tests/helpers/firestore-index-coverage.mjs when the emulator enforces
// indexes (firebase-tools #2027).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, expect } from "vitest";
import { missingIndexes, ORIGINAL_TO_PROTO as ORIGINAL } from "../helpers/firestore-index-coverage.mjs";

const config = JSON.parse(readFileSync(new URL("../../firestore.indexes.json", import.meta.url), "utf8"));
// The SDK copy the Functions code loads.
const { Query } = createRequire(new URL("../../functions/package.json", import.meta.url))("@google-cloud/firestore");
// Setup files run once per test file against one shared require cache.
Query.prototype[ORIGINAL] ??= Query.prototype.toProto;

const missing = [];
Query.prototype.toProto = function toProto(...args) {
  const request = this[ORIGINAL](...args);
  const needed = missingIndexes(request.structuredQuery, config);
  if (!needed.length) return request;
  missing.push(...needed);
  const error = new Error(
    `9 FAILED_PRECONDITION: The query requires an index. Add it to firestore.indexes.json: ${JSON.stringify(needed)}`,
  );
  error.code = 9;
  throw error;
};

// Code that catches the query error still fails the file.
afterAll(() => {
  expect(missing, "queries that firestore.indexes.json does not serve").toEqual([]);
});

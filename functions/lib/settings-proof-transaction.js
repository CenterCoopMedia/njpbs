"use strict";
const { parsePublishInstant } = require("./publish-instant");

// A proof runs several queries per Post that no other Post repeats. Keeping all
// of their replies held 26 MiB for 126 Posts on Dec. 3, 2026 (#1096). Only the
// latest ones stay; a query read again later costs one more read of the same snapshot.
const RETAINED_QUERIES = 16;

/** Reuse reads only within one transaction callback. A Firestore retry gets a
 * fresh cache, and the final receipt transaction never reuses the IO snapshot. */
function settingsProofTransaction(transaction) {
  const documents = new Map();
  const queries = [];
  function get(reference) {
    if (typeof reference.path === "string") {
      if (!documents.has(reference.path)) documents.set(reference.path, transaction.get(reference));
      return documents.get(reference.path);
    }
    const index = queries.findIndex((entry) => entry.reference.isEqual(reference));
    const entry = index < 0 ? { reference, read: transaction.get(reference) } : queries.splice(index, 1)[0];
    queries.push(entry);
    if (queries.length > RETAINED_QUERIES) queries.shift();
    return entry.read;
  }
  function getAll(...references) {
    // Preserve SDK options such as a field mask if a future caller adds one.
    if (!references.length || references.some((reference) => typeof reference?.path !== "string"))
      return transaction.getAll(...references);
    const missing = [
      ...new Map(
        references
          .filter((reference) => !documents.has(reference.path))
          .map((reference) => [reference.path, reference]),
      ).values(),
    ];
    if (missing.length) {
      const read = transaction.getAll(...missing);
      missing.forEach((reference, index) =>
        documents.set(
          reference.path,
          read.then((rows) => rows[index]),
        ),
      );
    }
    return Promise.all(references.map((reference) => documents.get(reference.path)));
  }
  return replaceReads(transaction, { get, getAll });
}

function replaceReads(transaction, reads) {
  return new Proxy(transaction, {
    get(object, name) {
      if (Object.hasOwn(reads, name)) return reads[name];
      const value = Reflect.get(object, name, object);
      return typeof value === "function" ? value.bind(object) : value;
    },
  });
}

const versionOf = (row) => (row.exists ? `${row.updateTime.seconds}.${row.updateTime.nanoseconds}` : "absent");
const versionsOf = (rows) => rows.docs.map((row) => `${row.ref.path} ${versionOf(row)}`).join();

/** Record the name and version of everything that one proof reads, also when the shared snapshot already holds it.
 * A record with a publish time in the future changes the proof at that time without a new version. */
function recordedReads(transaction) {
  const reads = { documents: new Map(), queries: [], opensAt: Infinity, complete: true };
  // The proof takes its own clock after this, so no publish time can pass unseen between the two.
  const startedAt = Date.now();
  function recordOpening(row) {
    for (const field of ["publishAt", "published.publishedAt"]) {
      const instant = parsePublishInstant(row.get(field));
      if (instant > startedAt) reads.opensAt = Math.min(reads.opensAt, instant);
    }
  }
  function recordDocument(row) {
    reads.documents.set(row.ref.path, { reference: row.ref, version: versionOf(row) });
    recordOpening(row);
  }
  async function get(reference) {
    const result = await transaction.get(reference);
    if (typeof reference.path === "string" && result.ref) recordDocument(result);
    else if (result.docs) {
      reads.queries.push({ reference, versions: versionsOf(result) });
      result.docs.forEach(recordOpening);
    } else reads.complete = false;
    return result;
  }
  async function getAll(...references) {
    const rows = await transaction.getAll(...references);
    rows.forEach(recordDocument);
    return rows;
  }
  return { reads, transaction: replaceReads(transaction, { get, getAll }) };
}

/** Find the earlier proofs whose records and queries all have the same versions in this transaction. It reads names and
 * versions without content, so a proof that nothing changed does not have to run again (#2220). */
async function currentProofs(transaction, proofs) {
  const documents = new Map();
  for (const { reads } of proofs)
    for (const [path, { reference }] of reads.documents) if (!documents.has(path)) documents.set(path, reference);
  const rows = documents.size ? await transaction.getAll(...documents.values(), { fieldMask: [] }) : [];
  const versions = new Map(rows.map((row) => [row.ref.path, versionOf(row)]));
  const current = await readSettingsInputs(proofs, async ({ reads }) => {
    if (!reads.complete || reads.opensAt <= Date.now()) return false;
    if ([...reads.documents].some(([path, { version }]) => versions.get(path) !== version)) return false;
    const queries = await Promise.all(reads.queries.map(({ reference }) => transaction.get(reference.select())));
    return queries.every((result, index) => versionsOf(result) === reads.queries[index].versions);
  });
  return proofs.filter((_, index) => current[index]);
}

/** Wait for a complete bounded batch before returning or failing. The caller
 * still validates every source and writes only the complete family receipt. */
async function readSettingsInputs(values, read) {
  const results = [];
  for (let offset = 0; offset < values.length; offset += 8) {
    const batch = await Promise.allSettled(values.slice(offset, offset + 8).map(read));
    const failed = batch.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    results.push(...batch.map((result) => result.value));
  }
  return results;
}

module.exports = { settingsProofTransaction, recordedReads, currentProofs, readSettingsInputs };

"use strict";

const { bumpPublicContextRevision } = require("./public-context-revision");
const { FieldValue } = require("firebase-admin/firestore");
const { isDeepStrictEqual } = require("node:util");
const { mediaAssetSummary, mediaIndexText } = require("./media-library");

const MEDIA_DISCOVERY_SCHEMA = 1;
const MEDIA_DISCOVERY_STATE = "system/mediaDiscovery";
const MAX_DISCOVERY_TERMS = 512;
// Every term writes one entry in each composite index that contains mediaDiscovery.terms
// (firestore.indexes.json; a test keeps this count in step). Firestore rejects a write whose
// composite entries are too large: by this estimate a 3.69 MB upload failed in production
// while a 2.97 MB one succeeded. Terms past the budget fall back to the overflow term, which
// every search reads and filters on the full text. The budget sits just under the largest
// proven write: a record within it derives exactly the earlier 512-term list, so a reader
// from before this budget only meets a shortened list on a record near the failure limit.
// Search stays in these indexes rather than an external service, which would hold a second
// copy of private metadata outside the Firestore authorization path.
const DISCOVERY_TERM_INDEXES = 32;
const DISCOVERY_INDEX_BYTE_BUDGET = 2_900_000;
const OVERFLOW_TERM = "overflow";
const BROWSE_TERM = "browse";
const LEGACY_ACTIVE_MEDIA_ADMISSION_LIMIT = 500;
const INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT = 5_000;

// Encode code units, rather than storing partial surrogate pairs in Firestore strings.
// This keeps the existing JavaScript substring contract, including unusual Unicode input.
function discoveryTerm(text) {
  return Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, "0")).join("");
}

function discoveryTerms(text, limit = MAX_DISCOVERY_TERMS) {
  const terms = new Set();
  for (let i = 0; i <= text.length - 3; i++) {
    terms.add(discoveryTerm(text.slice(i, i + 3)));
    if (terms.size > limit) {
      return [...terms].slice(0, limit).concat(OVERFLOW_TERM);
    }
  }
  return [...terms];
}

// Firestore storage sizes: a string is its UTF-8 bytes plus one, a number eight bytes,
// a document name its path strings plus 16, and each index entry carries 32 more. This
// takes the widest term index shape for every index.
function indexStringBytes(value) {
  return Buffer.byteLength(value, "utf8") + 1;
}

function discoveryTermLimit(id, summary, nameKey) {
  const documentName = indexStringBytes("media_assets") + indexStringBytes(id) + 16;
  const entry =
    documentName * 2 +
    32 +
    8 +
    1 +
    8 +
    indexStringBytes(discoveryTerm("abc")) +
    indexStringBytes(nameKey) +
    indexStringBytes(summary.kind) +
    indexStringBytes(summary.category);
  const terms = Math.floor(DISCOVERY_INDEX_BYTE_BUDGET / (entry * DISCOVERY_TERM_INDEXES));
  // Leave room for the browse and overflow terms.
  return Math.max(1, Math.min(MAX_DISCOVERY_TERMS, terms - 2));
}

function dateKey(value) {
  // Missing dates sort last ascending and first descending, as in the earlier list.
  return value === null ? Number.MAX_SAFE_INTEGER : Date.parse(value);
}

function deriveMediaDiscovery(id, record, { legacyTermLimit = false } = {}) {
  if (record.lifecycle !== "active") {
    return { schema: MEDIA_DISCOVERY_SCHEMA, eligible: false, terms: [] };
  }
  const summary = mediaAssetSummary(id, record);
  if (!summary) throw new Error("Active media cannot be indexed: Invalid summary");
  const nameKey = summary.name.toWellFormed().normalize("NFC").toLocaleLowerCase("en-US");
  // Bound every array index entry, including legacy records outside current input bounds.
  if (Buffer.byteLength(nameKey, "utf8") > 540) {
    throw new Error("Active media cannot be indexed: Name is too long");
  }
  return {
    schema: MEDIA_DISCOVERY_SCHEMA,
    eligible: true,
    nameKey,
    createdAtKey: dateKey(summary.createdAt),
    updatedAtKey: dateKey(summary.updatedAt),
    sizeBytesKey: summary.sizeBytes,
    terms: [
      BROWSE_TERM,
      ...discoveryTerms(
        mediaIndexText(summary).toWellFormed(),
        legacyTermLimit ? MAX_DISCOVERY_TERMS : discoveryTermLimit(id, summary, nameKey),
      ),
    ],
  };
}

// Records written before the byte budget keep their 512-term entries until their next
// write, so readers accept either derivation. Both share the same leading terms.
function isCurrentMediaDiscovery(id, record) {
  const stored = record.mediaDiscovery;
  return (
    isDeepStrictEqual(stored, deriveMediaDiscovery(id, record)) ||
    isDeepStrictEqual(stored, deriveMediaDiscovery(id, record, { legacyTermLimit: true }))
  );
}

function withMediaDiscovery(id, record) {
  return { ...record, mediaDiscovery: deriveMediaDiscovery(id, record) };
}

function bumpMediaDiscoveryRevision(
  transaction,
  firestore,
  { withdrawal = false, admissionCount = null, admissionRevision = null, preserveAdmission = false } = {},
) {
  bumpPublicContextRevision(transaction, firestore, { withdrawal });
  transaction.set(
    firestore.doc(MEDIA_DISCOVERY_STATE),
    {
      revision: admissionCount !== null ? admissionRevision : FieldValue.increment(1),
      // Bulk writers invalidate the ledger unless they account for the lifecycle change.
      ...(admissionCount !== null
        ? { admission: { schema: 1, activeCount: admissionCount, revision: admissionRevision } }
        : preserveAdmission
          ? { admission: { revision: FieldValue.increment(1) } }
          : { admission: FieldValue.delete() }),
    },
    { merge: true },
  );
}

function mediaRevision(state) {
  const revision = state?.revision ?? 0;
  // Leave room for the next mutation as well as repairing malformed values.
  return Number.isSafeInteger(revision) && revision >= 0 && revision < Number.MAX_SAFE_INTEGER ? revision : 0;
}

function validAdmission(state) {
  const cached = state?.admission;
  const revision = state?.revision ?? 0;
  return (
    Number.isSafeInteger(revision) &&
    revision >= 0 &&
    revision < Number.MAX_SAFE_INTEGER &&
    cached?.schema === 1 &&
    cached.revision === revision &&
    Number.isSafeInteger(cached.activeCount) &&
    cached.activeCount >= 0 &&
    cached.activeCount <= INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT
  );
}

async function prepareMediaAdmissionRelease(transaction, firestore) {
  const state = (await transaction.get(firestore.doc(MEDIA_DISCOVERY_STATE))).data();
  // Deletion is how an over-capacity library recovers. Missing, stale, zero or
  // corrupt counts invalidate the ledger without preventing the deletion.
  return validAdmission(state) && state.admission.activeCount > 0
    ? {
        admissionCount: state.admission.activeCount - 1,
        admissionRevision: mediaRevision(state) + 1,
      }
    : {};
}

/** Active files of every kind, from a state document already read, or null when it needs reconciliation. */
function storedActiveMediaCount(state) {
  return validAdmission(state) ? state.admission.activeCount : null;
}

// Canonical lifecycle checks and this shared document serialize admission with
// upload, deletion, restore and reconciliation. Call before any writes.
async function readMediaAdmission(transaction, firestore, { reconcile = false } = {}) {
  const snapshot = await transaction.get(firestore.doc(MEDIA_DISCOVERY_STATE));
  const state = snapshot.exists ? snapshot.data() : null;
  const limit =
    state?.schema === MEDIA_DISCOVERY_SCHEMA && state.state === "ready"
      ? INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT
      : LEGACY_ACTIVE_MEDIA_ADMISSION_LIMIT;
  const cached = state?.admission;
  const revision = mediaRevision(state);
  if (!reconcile && validAdmission(state)) {
    return { activeCount: cached.activeCount, limit, revision };
  }
  const active = await transaction.get(
    firestore
      .collection("media_assets")
      .where("lifecycle", "==", "active")
      .select()
      .limit(INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT + 1),
  );
  if (active.size > INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT) {
    throw Object.assign(new Error("Media admission reconciliation exceeds 5,000 active records"), {
      status: 503,
      code: "media-admission-overflow",
    });
  }
  return { activeCount: active.size, limit, revision };
}

function writeMediaAdmission(transaction, firestore, activeCount, revision) {
  if (
    !Number.isSafeInteger(activeCount) ||
    activeCount < 0 ||
    activeCount > INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    revision >= Number.MAX_SAFE_INTEGER
  ) {
    throw Object.assign(new Error("Media admission count needs reconciliation"), { status: 503 });
  }
  transaction.set(
    firestore.doc(MEDIA_DISCOVERY_STATE),
    {
      revision,
      admission: { schema: 1, activeCount, revision },
    },
    { merge: true },
  );
}

async function reconcileMediaAdmission(firestore, { apply = false } = {}) {
  return firestore.runTransaction(async (transaction) => {
    const result = await readMediaAdmission(transaction, firestore, { reconcile: true });
    if (apply) writeMediaAdmission(transaction, firestore, result.activeCount, result.revision);
    return { ...result, applied: apply };
  });
}

module.exports = {
  MEDIA_DISCOVERY_SCHEMA,
  MEDIA_DISCOVERY_STATE,
  MAX_DISCOVERY_TERMS,
  DISCOVERY_TERM_INDEXES,
  OVERFLOW_TERM,
  BROWSE_TERM,
  LEGACY_ACTIVE_MEDIA_ADMISSION_LIMIT,
  INDEXED_ACTIVE_MEDIA_ADMISSION_LIMIT,
  discoveryTerm,
  discoveryTerms,
  deriveMediaDiscovery,
  isCurrentMediaDiscovery,
  withMediaDiscovery,
  bumpMediaDiscoveryRevision,
  prepareMediaAdmissionRelease,
  storedActiveMediaCount,
  readMediaAdmission,
  writeMediaAdmission,
  reconcileMediaAdmission,
};

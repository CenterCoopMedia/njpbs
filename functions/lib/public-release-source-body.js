"use strict";
const { createHash } = require("node:crypto");
const protocol = require("./public-release-pair");
const BODY_COLLECTION = "system/publicReleaseChanges/bodies";
const BODY_CHUNKS = "system/publicReleaseChanges/bodyChunks";
const BODY_BYTES_LIMIT = 2_000_000;
const CHUNK_BYTES = 400_000;
const hash = (value) => createHash("sha256").update(value).digest("hex");
function refuse() {
  throw new protocol.PublicReleaseProtocolError();
}
function publicReleaseSnapshotJson(value, maxBytes = 800_000) {
  const canonical = (value) =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, canonical(value[key])]),
          )
        : value;
  const json = JSON.stringify(canonical(value));
  if (typeof json !== "string" || Buffer.byteLength(json) > maxBytes) refuse();
  return json;
}
function assertBody(value) {
  protocol.exact(value, ["schemaVersion", "kind", "id", "action", "sourceVersion", "snapshot", "documents"]);
  if (
    value.schemaVersion !== 2 ||
    !["post", "page", "record", "settings", "library", "media", "author", "provider", "schedule", "dataHub"].includes(
      value.kind,
    ) ||
    !require("./public-deployment-pointer").isPublicDeploymentIdentifier(value.id) ||
    !["publish", "withdraw", "dependency"].includes(value.action) ||
    !protocol.positive(value.sourceVersion) ||
    !Array.isArray(value.documents) ||
    value.documents.length > 100
  )
    refuse();
  const paths = new Set();
  for (const document of value.documents) {
    protocol.exact(document, ["path", "data"]);
    if (
      typeof document.path !== "string" ||
      !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.:-]+)+$/.test(document.path) ||
      document.path.split("/").some((part) => part === "." || part === "..") ||
      document.path.split("/").length % 2 !== 0 ||
      !/^(cmsPosts|cmsPages|cmsSettings|cmsAuthorProfilesPublic|media_assets|media_assets_public|cmsVersionHistory|cmsPreviewPublicContexts|system|cmsBackgroundOutputs)\//.test(
        document.path,
      ) ||
      (document.data !== null &&
        (!document.data || typeof document.data !== "object" || Array.isArray(document.data))) ||
      paths.has(document.path)
    )
      refuse();
    paths.add(document.path);
  }
}
function makePublicReleaseSourceBody(change) {
  const value = {
    schemaVersion: 2,
    kind: change.kind,
    id: change.id,
    action: change.action,
    sourceVersion: change.sourceVersion,
    snapshot: change.snapshot,
    documents: change.sourceDocuments,
  };
  assertBody(value);
  // A body also contains the reader's public document projection. Keep the
  // existing 800 KB snapshot admission bound and store larger bodies in
  // immutable chunks rather than halving that bound or exceeding Firestore.
  const json = publicReleaseSnapshotJson(value, BODY_BYTES_LIMIT);
  return { contentDigest: hash(json), json };
}
async function preparePublicReleaseSourceBodies({ firestore, transaction, values }) {
  const unique = new Map(values.map((value) => [value.contentDigest, value]));
  const writes = new Map();
  for (const value of unique.values()) {
    const bytes = Buffer.from(value.json);
    if (hash(bytes) !== value.contentDigest || bytes.length > BODY_BYTES_LIMIT) refuse();
    let stored = { schemaVersion: 2, json: value.json };
    if (bytes.length > CHUNK_BYTES) {
      const chunks = [];
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
        const part = bytes.subarray(offset, offset + CHUNK_BYTES),
          digest = hash(part);
        chunks.push(digest);
        writes.set(`${BODY_CHUNKS}/${digest}`, { schemaVersion: 2, base64: part.toString("base64") });
      }
      stored = { schemaVersion: 2, bytes: bytes.length, chunks };
    }
    writes.set(`${BODY_COLLECTION}/${value.contentDigest}`, stored);
  }
  const refs = [...writes.keys()].map((path) => firestore.doc(path));
  const existing = refs.length ? await transaction.getAll(...refs) : [];
  const records = [...writes.values()];
  existing.forEach((row, index) => {
    if (row.exists && protocol.publicReleaseDigest(row.data()) !== protocol.publicReleaseDigest(records[index]))
      refuse();
  });
  return () =>
    records.forEach((value, index) => {
      if (!existing[index].exists) transaction.create(refs[index], value);
    });
}
async function readPublicReleaseSourceBody({ firestore, transaction, contentDigest }) {
  if (!/^[a-f0-9]{64}$/.test(contentDigest ?? "")) refuse();
  const row = await transaction.get(firestore.doc(`${BODY_COLLECTION}/${contentDigest}`)),
    value = row.data();
  if (!row.exists || value?.schemaVersion !== 2) refuse();
  let json = value.json;
  if (json === undefined) {
    protocol.exact(value, ["schemaVersion", "bytes", "chunks"]);
    if (
      !Number.isSafeInteger(value.bytes) ||
      value.bytes <= CHUNK_BYTES ||
      value.bytes > BODY_BYTES_LIMIT ||
      !Array.isArray(value.chunks) ||
      value.chunks.length !== Math.ceil(value.bytes / CHUNK_BYTES) ||
      value.chunks.some((digest) => !/^[a-f0-9]{64}$/.test(digest))
    )
      refuse();
    const rows = await transaction.getAll(...value.chunks.map((digest) => firestore.doc(`${BODY_CHUNKS}/${digest}`)));
    const chunks = rows.map((row, index) => {
      const chunk = row.data();
      if (chunk?.schemaVersion !== 2 || typeof chunk.base64 !== "string" || chunk.base64.length > 533_336) refuse();
      const bytes = Buffer.from(chunk.base64, "base64");
      if (
        bytes.toString("base64") !== chunk.base64 ||
        hash(bytes) !== value.chunks[index] ||
        bytes.length !== Math.min(CHUNK_BYTES, value.bytes - index * CHUNK_BYTES)
      )
        refuse();
      return bytes;
    });
    json = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  }
  if (typeof json !== "string" || hash(json) !== contentDigest) refuse();
  const body = JSON.parse(json);
  if (publicReleaseSnapshotJson(body, BODY_BYTES_LIMIT) !== json) refuse();
  assertBody(body);
  return body;
}
module.exports = { makePublicReleaseSourceBody, preparePublicReleaseSourceBodies, readPublicReleaseSourceBody };

"use strict";

// Reads the published versions of one settings document from the history rows that every settings
// publication already writes. Staff put one of them into the form and save it as a new draft, so this
// read needs no write path of its own.

const { AUDIT_COLLECTIONS } = require("./audit");
const { validateCmsSettingsValues } = require("./cms-settings-contract");

const MAX_VERSIONS = 10;
// Draft saves write history rows too, so the read goes on until it has enough publications.
const PAGE_ROWS = 100;

async function readPublishedSettingsVersions({ firestore, collection, id, schema }) {
  const query = firestore
    .collection(AUDIT_COLLECTIONS.versionHistory)
    .where("collection", "==", collection)
    .where("documentId", "==", id)
    .orderBy("at", "desc")
    .limit(PAGE_ROWS)
    .select("action", "userEmail", "after.published", "at");
  const versions = new Map();
  let page = await query.get();
  while (addVersions(versions, page.docs, schema) < MAX_VERSIONS && page.size === PAGE_ROWS) {
    page = await query.startAfter(page.docs.at(-1)).get();
  }
  return [...versions.values()];
}

function addVersions(versions, rows, schema) {
  for (const row of rows) {
    const { action, userEmail, after } = row.data();
    const published = after?.published;
    if (action !== "publish" || !published || versions.has(published.sourceVersion)) continue;
    // A version with older fields cannot be saved again, so it is left out.
    if (published.schemaVersion !== schema.schemaVersion || validateCmsSettingsValues(schema, published.values)) {
      continue;
    }
    versions.set(published.sourceVersion, {
      version: published.sourceVersion,
      publishedAt: published.publishedAt,
      publishedBy: typeof userEmail === "string" ? userEmail : null,
      values: published.values,
    });
    if (versions.size === MAX_VERSIONS) break;
  }
  return versions.size;
}

module.exports = { MAX_VERSIONS, readPublishedSettingsVersions };

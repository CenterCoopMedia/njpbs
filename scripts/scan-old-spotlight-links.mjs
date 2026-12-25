#!/usr/bin/env node
// List the links to the old NJ Spotlight site in the content of Boardwalk, by place, with counts.
// It only reads. Run it before the old site closes (#1395).

import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { firebaseOptions } from "./stage-wordpress-archive.mjs";

const require = createRequire(import.meta.url);
const { resolveApprovedLibraryVersions } = require("../functions/lib/approved-library-records.js");

/** Where staff or an import put content that readers or staff see. The menus are in the settings. */
const COLLECTIONS = [
  "cmsPosts",
  "cmsPostTemplates",
  "cmsPages",
  "cmsSettings",
  "cmsStoryLists",
  "cmsDatasets",
  "cmsAuthorProfiles",
  "sections",
  "spotlightArchiveStories",
  "spotlightArchiveAuthors",
];
/** Each approved revision of a dataset, also the ones that a newer one replaced. */
const RELEASES = "cmsDatasets releases";
/** What readers see of a sponsor or a newsletter while staff change it: the version that was approved. */
const APPROVALS = "cmsPosts approvals";
// The record of an import keeps the old address of the story on purpose.
const RECORD_FIELDS = new Set(["record", "sourceRef", "archiveImport"]);
// An email address at the old host is not a link, and a copy in a web archive stays when the old site closes.
const OLD_LINK =
  /(?<![\w@.-])(?<!\/web\/\d+\w*\/(?:https?:\/\/)?)(?:https?:\/\/)?((?:[\w-]+\.)*njspotlight(?:news)?\.(?:org|com))(?![\w-])([/?#][^\s"'<>)\\]*)?/gi;
const EXAMPLES = 5;

const kindOf = (path) => {
  // The site before 2020 kept its files at /assets/ and numbers.
  if (/^\/(?:wp-content\/uploads|assets\/\d+)\//i.test(path)) return "file";
  // The short address of a story.
  if (/[?&;]p=\d/.test(path)) return "page";
  if (/^\/(?:[?#]|$)/.test(path) || !path.startsWith("/")) return "home";
  if (/\/feed\/?(?:[?#]|$)/i.test(path)) return "feed";
  return "page";
};

/** Each old link in a document, with the field that holds it. List positions are left out. */
export function* oldLinks(value, field = "") {
  if (typeof value === "string") {
    // A share link holds the address in an encoded form.
    const text = value.replace(/%(?:2F|3A)/gi, decodeURIComponent);
    for (const [, host, path = ""] of text.matchAll(OLD_LINK))
      yield { field, host: host.toLowerCase(), kind: kindOf(path) };
  } else if (Array.isArray(value)) {
    for (const item of value) yield* oldLinks(item, `${field}[]`);
  } else if (value && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, item] of Object.entries(value))
      if (!RECORD_FIELDS.has(key)) yield* oldLinks(item, field ? `${field}.${key}` : key);
  }
}

/** One row for each place: a field of a collection, or of one settings document. */
export async function scanOldSpotlightLinks(firestore) {
  const places = new Map();
  const library = [];
  let documents = 0;
  const count = (place, id, data) => {
    for (const { field, host, kind } of oldLinks(data)) {
      const key = [place, field, host, kind].join(" ");
      const row = places.get(key) ?? { place, field, host, kind, links: 0, documents: new Set() };
      row.links++;
      row.documents.add(id);
      places.set(key, row);
    }
  };
  const sources = [
    ...COLLECTIONS.map((name) => [name, firestore.collection(name)]),
    [RELEASES, firestore.collectionGroup("revisions")],
  ];
  for (const [collection, query] of sources)
    for await (const doc of query.stream()) {
      if (collection === RELEASES && !doc.ref.path.startsWith("cmsDatasets/")) continue;
      documents++;
      const data = doc.data();
      count(
        collection === "cmsSettings" ? `${collection}/${doc.id}` : collection,
        collection === RELEASES ? doc.ref.path : doc.id,
        data,
      );
      if (collection === "cmsPosts" && ["sponsor", "newsletter"].includes(data.type))
        library.push({ ...data, id: doc.id });
    }
  for (const { id, version, approvedLibraryVersion } of await resolveApprovedLibraryVersions(firestore, library))
    if (approvedLibraryVersion && approvedLibraryVersion.version !== version)
      count(APPROVALS, id, approvedLibraryVersion);
  const rows = [...places.values()]
    .map(({ documents: ids, ...row }) => ({ ...row, documents: ids.size, examples: [...ids].slice(0, EXAMPLES) }))
    .sort((a, b) => a.place.localeCompare(b.place) || b.links - a.links);
  return { documents, links: rows.reduce((sum, { links }) => sum + links, 0), rows };
}

async function main() {
  const { values } = parseArgs({ options: { project: { type: "string" } } });
  if (!values.project) throw new Error("Usage: scan-old-spotlight-links.mjs --project <project-id>");
  const app = initializeApp(await firebaseOptions(values.project), "old-spotlight-links");
  try {
    const { documents, links, rows } = await scanOldSpotlightLinks(getFirestore(app));
    for (const row of rows) console.log(JSON.stringify(row));
    console.log(JSON.stringify({ documents, links, places: rows.length }));
  } finally {
    await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

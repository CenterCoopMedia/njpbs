#!/usr/bin/env node
// Tell the story database where each file of the old NJ Spotlight site is now, so that old file
// addresses lead there. Preview by default; --apply writes. Run it after the files and the stories
// are loaded. A rerun replaces all rows.

import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { oldFileKeys, uploadPath } from "../packages/content-core/src/spotlight-old-files.ts";
import { loadRegisteredArchiveMedia, readArchiveRows, replacedStories } from "./import-wordpress-archive-posts.mjs";
import { firebaseOptions } from "./stage-wordpress-archive.mjs";
import { devOrigin } from "./lib/cms-target.mjs";
import { assertDevArchiveProject, storyLookup } from "./lib/wordpress-archive-posts.mjs";

const require = createRequire(import.meta.url);
const { STORIES, takenOver } = require("../functions/lib/spotlight-archive.js");
const { saveFiles } = require("../functions/lib/spotlight-stories.js");
const BATCH = 1000;

/** The files that a published story or page shows. */
async function shownFiles(firestore) {
  const [usage, replaced, released] = await Promise.all([
    firestore.collectionGroup("mediaUsage").select("state", "assetIds").get(),
    replacedStories(firestore),
    firestore
      .collection("cmsPosts")
      .where("firstPublishedAt", ">", "")
      .select("firstPublishedAt", "publiclyVisible", "published.metadata")
      .get(),
  ]);
  const posts = new Map(released.docs.map((doc) => [doc.id, doc.data()]));
  const shown = new Set();
  for (const doc of usage.docs) {
    const { state, assetIds } = doc.data();
    const owner = doc.ref.parent.parent;
    // The archive keeps its copy of a story that a Post took over, but readers no longer see that copy.
    const hidden =
      owner.parent.id === STORIES && takenOver(posts.get(owner.id), posts.get(replaced.get(owner.id))) !== undefined;
    if (state === "published" && !hidden) for (const assetId of assetIds ?? []) shown.add(assetId);
  }
  return shown;
}

export async function fillSpotlightFiles({ firestore, file, save }) {
  const { source, rows } = await readArchiveRows(file);
  const [media, shown] = await Promise.all([
    loadRegisteredArchiveMedia(firestore, source, storyLookup(rows), { archive: true }),
    shownFiles(firestore),
  ]);
  const files = new Map();
  let notShown = 0;
  for (const row of rows) {
    if (row.kind !== "attachment") continue;
    const asset = media.find(row.attachmentUrl);
    // A picture has a public address when a story or a page shows it. Documents have one for their links.
    if (!asset || (asset.kind === "image" && !shown.has(asset.assetId))) {
      notShown++;
      continue;
    }
    // An edited picture was also at the address before its edit, unless that address fits another file.
    const unedited = row.attachmentUrl.replace(/-e\d{10,13}(?=\.\w+$)/, "");
    // Before 2020 a file had an address without a file name, which WordPress kept as its guid.
    for (const key of [
      uploadPath(row.attachmentUrl),
      media.find(unedited)?.assetId === asset.assetId && uploadPath(unedited),
      row.guid.startsWith("/") && oldFileKeys(row.guid)[0],
    ])
      if (key) files.set(key, asset.publicUrl);
  }
  const list = [...files].map(([key, url]) => ({ key, url }));
  if (save) {
    const run = randomUUID();
    let total;
    for (let start = 0; start === 0 || start < list.length; start += BATCH)
      total = await save({ run, files: list.slice(start, start + BATCH), last: start + BATCH >= list.length });
    if (total !== list.length)
      throw new Error(`The database holds ${total} file addresses, and ${list.length} were sent.`);
  }
  return { addresses: list.length, notShown, applied: Boolean(save) };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { project: { type: "string" }, apply: { type: "boolean", default: false } },
  });
  if (positionals.length !== 1 || !values.project)
    throw new Error("Usage: fill-spotlight-files.mjs <archive.ndjson> --project <project-id> [--apply]");
  assertDevArchiveProject(values.project);
  let save;
  if (values.apply) {
    const target = { origin: devOrigin(process.env, "CMS_DEV_API_ORIGIN"), secret: process.env.CMS_EDGE_ORIGIN_SECRET };
    save = (changes) => saveFiles(changes, target);
  }
  const app = initializeApp(await firebaseOptions(values.project), "spotlight-files");
  try {
    console.log(await fillSpotlightFiles({ firestore: getFirestore(app), file: positionals[0], save }));
  } finally {
    await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

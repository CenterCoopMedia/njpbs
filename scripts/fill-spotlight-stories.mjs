#!/usr/bin/env node
// Fill the database of published NJ Spotlight stories from Firestore. Preview by default; --apply
// writes. Run it after each archive load. A rerun replaces every row, also after a stopped run.
// With --story, only the stories of a small load are read and written, each with its id.

import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { replacedStories } from "./import-wordpress-archive-posts.mjs";
import { firebaseOptions } from "./stage-wordpress-archive.mjs";
import { devOrigin } from "./lib/cms-target.mjs";
import { documents, replacedBy } from "./lib/spotlight-archive-reads.mjs";
import { assertDevArchiveProject } from "./lib/wordpress-archive-posts.mjs";

const require = createRequire(import.meta.url);
const { IMPORT_RECORDS, STORIES, STORY_ID } = require("../functions/lib/spotlight-archive.js");
const { saveCurrentStories, saveStories } = require("../functions/lib/spotlight-stories.js");

const BATCH = 50;

/** The ids of all stories, and the Post of each story that a Post replaces. */
async function allStories(firestore) {
  const [archived, posts, replaced] = await Promise.all([
    firestore.collection(STORIES).select().get(),
    firestore.collection("cmsPosts").where("published.metadata.spotlightNews", "==", true).select().get(),
    replacedStories(firestore),
  ]);
  // A Post that replaces a story has its row at the ID of that story. That story can be a Post
  // from before the archive, so the archive does not always hold it.
  const replacements = new Set(replaced.values());
  const own = posts.docs.map(({ id }) => id).filter((id) => !replacements.has(id));
  return { ids: [...new Set([...archived.docs.map(({ id }) => id), ...replaced.keys(), ...own])], replacements };
}

/** The same for these stories only. */
async function someStories(firestore, only) {
  const wrong = only.filter((id) => !STORY_ID.test(id));
  if (wrong.length) throw new Error(`Not the id of an archive story: ${wrong.join(", ")}`);
  const ids = [...new Set(only)];
  const records = await documents(firestore, IMPORT_RECORDS, ids, ["postId"]);
  return { ids, replacements: new Set(replacedBy(records).values()) };
}

export async function fillSpotlightStories({ firestore, save, only = null }) {
  const { ids, replacements } = await (only ? someStories(firestore, only) : allStories(firestore));
  let shown = 0;
  let saved;
  // The Post had a row of its own when staff published it before the story joined it.
  const joined = [...replacements].map((id) => ({ id, row: null }));
  for (let start = 0; save && start < joined.length; start += BATCH) await save(joined.slice(start, start + BATCH));
  for (let start = 0; start < ids.length; start += BATCH) {
    const batch = await saveCurrentStories(firestore, ids.slice(start, start + BATCH), save ?? (() => 0));
    shown += batch.shown;
    saved = batch.total;
  }
  // The database also holds the stories that this run leaves out, so only a full run can compare the numbers.
  if (save && !only && saved !== shown)
    throw new Error(`The database holds ${saved} stories, and readers see ${shown}.`);
  return { stories: shown, notShown: ids.length - shown, applied: Boolean(save) };
}

async function main() {
  const { values } = parseArgs({
    options: {
      project: { type: "string" },
      story: { type: "string", multiple: true },
      apply: { type: "boolean", default: false },
    },
  });
  if (!values.project)
    throw new Error("Usage: fill-spotlight-stories.mjs --project <project-id> [--story <id>]... [--apply]");
  assertDevArchiveProject(values.project);
  let save;
  if (values.apply) {
    const target = {
      origin: devOrigin(process.env, "CMS_DEV_API_ORIGIN"),
      secret: process.env.CMS_EDGE_ORIGIN_SECRET,
    };
    save = (changes) => saveStories(changes, target);
  }
  const app = initializeApp(await firebaseOptions(values.project), "spotlight-stories");
  try {
    console.log(await fillSpotlightStories({ firestore: getFirestore(app), save, only: values.story }));
  } finally {
    await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

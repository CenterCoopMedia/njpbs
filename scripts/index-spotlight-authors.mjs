#!/usr/bin/env node
// Write one document for each author of the NJ Spotlight archive, for the author pages.
// Preview by default; --apply writes. Run it after each archive load: a rerun replaces all
// documents. The author map is a private file with the spellings of one person and the staff
// pages that a person checked.

import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { FieldPath, getFirestore } from "firebase-admin/firestore";
import { replacedStories } from "./import-wordpress-archive-posts.mjs";
import { firebaseOptions } from "./stage-wordpress-archive.mjs";
import { assertDevArchiveProject } from "./lib/wordpress-archive-posts.mjs";

const require = createRequire(import.meta.url);
const { STORIES, takenOver } = require("../functions/lib/spotlight-archive.js");
const { AUTHORS, authorDocuments, customNames } = require("../functions/lib/spotlight-authors.js");

export async function indexSpotlightAuthors({ firestore, map, apply = false }) {
  const field = "published.metadata";
  const state = ["firstPublishedAt", "publiclyVisible"];
  const posts = firestore.collection("cmsPosts");
  const id = FieldPath.documentId();
  const [archived, moved, replaced, staff, current] = await Promise.all([
    firestore.collection(STORIES).select(field).get(),
    posts
      .where(id, ">=", "wp-")
      .where(id, "<", "wp.")
      .select(field, ...state)
      .get(),
    replacedStories(firestore),
    firestore.collection("cmsAuthorSlugs").select().get(),
    firestore.collection(AUTHORS).select("name", "slug", "staff").get(),
  ]);
  const targets = [...new Set(replaced.values())].map((postId) => posts.doc(postId));
  const replacements = targets.length ? await firestore.getAll(...targets, { fieldMask: [field, ...state] }) : [];
  const copies = new Map(archived.docs.map((doc) => [doc.id, doc.data().published.metadata]));
  const own = new Map(moved.docs.map((doc) => [doc.id, doc.data()]));
  const target = new Map(replacements.map((doc) => [doc.id, doc.data()]));
  // The archive does not hold a story that joined a Post of staff.
  const stories = [...new Set([...copies.keys(), ...own.keys(), ...replaced.keys()])].flatMap((storyId) => {
    const post = takenOver(own.get(storyId), target.get(replaced.get(storyId)));
    const metadata = post === undefined ? copies.get(storyId) : post;
    if (!metadata) return [];
    const { title, date, slug } = metadata;
    return [{ id: storyId, title, date, slug, names: customNames(metadata) }];
  });
  // Staff can say in Boardwalk that an old author is the person of a staff page.
  const confirmed = current.docs.map((doc) => doc.data()).filter((author) => author.staff);
  const staffMap = { ...map.staff, ...Object.fromEntries(confirmed.map(({ name, slug }) => [name, slug])) };
  const documents = authorDocuments(stories, { ...map, staff: staffMap }, new Set(staff.docs.map((doc) => doc.id)));
  if (apply) {
    const writer = firestore.bulkWriter();
    const writes = documents.map((author) => writer.set(firestore.doc(`${AUTHORS}/${author.slug}`), author));
    const kept = new Set(documents.map(({ slug }) => slug));
    for (const doc of current.docs) if (!kept.has(doc.id)) writes.push(writer.delete(doc.ref));
    const stored = Promise.all(writes);
    stored.catch(() => {});
    await writer.close();
    await stored;
  }
  return {
    stories: stories.length,
    authors: documents.filter((author) => author.total).length,
    staff: documents.filter((author) => author.staff && author.total).length,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      project: { type: "string" },
      "author-map": { type: "string" },
      apply: { type: "boolean", default: false },
    },
  });
  if (!values.project || !values["author-map"])
    throw new Error("Usage: index-spotlight-authors.mjs --project <project-id> --author-map <file.json> [--apply]");
  assertDevArchiveProject(values.project);
  const app = initializeApp(await firebaseOptions(values.project), "spotlight-authors");
  try {
    const map = JSON.parse(await readFile(values["author-map"], "utf8"));
    console.log(await indexSpotlightAuthors({ firestore: getFirestore(app), map, apply: values.apply }));
  } finally {
    await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

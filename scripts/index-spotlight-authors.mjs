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
const { STORIES } = require("../functions/lib/spotlight-archive.js");
const { AUTHORS, authorDocuments } = require("../functions/lib/spotlight-authors.js");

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
    firestore.collection(AUTHORS).select().get(),
  ]);
  const targets = [...new Set(replaced.values())].map((postId) => posts.doc(postId));
  const replacements = targets.length ? await firestore.getAll(...targets, { fieldMask: [field, ...state] }) : [];
  const stories = new Map();
  // A Post wins over the archive copy of the same story.
  for (const doc of [...archived.docs, ...moved.docs, ...replacements]) {
    const { published, firstPublishedAt, publiclyVisible } = doc.data() ?? {};
    if (firstPublishedAt && !publiclyVisible) stories.delete(doc.id);
    else if (published && !replaced.has(doc.id)) {
      const { title, date, slug, credits = [] } = published.metadata;
      // A registered credit has no name here: that person's staff page lists the Post already.
      stories.set(doc.id, { id: doc.id, title, date, slug, names: credits.flatMap(({ name }) => name ?? []) });
    }
  }
  const documents = authorDocuments([...stories.values()], map, new Set(staff.docs.map((doc) => doc.id)));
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
    stories: stories.size,
    authors: documents.filter((author) => author.rows).length,
    staff: documents.filter((author) => author.staff).length,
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

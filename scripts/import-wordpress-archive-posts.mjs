#!/usr/bin/env node
// Create Boardwalk draft Posts from a WordPress archive interchange file. Preview by
// default; --apply writes. A rerun skips Posts it already created.

import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { firebaseOptions, writeArchiveReportRow } from "./stage-wordpress-archive.mjs";
import { ArchiveInputError, readWordPressArchive } from "./lib/wordpress-archive-interchange.mjs";
import { mapArchiveTaxonomy, storyTermMapper } from "./lib/wordpress-archive-taxonomy.mjs";
import {
  IMPORT_ACTOR,
  archiveDraft,
  archivePostId,
  bylineNames,
  importExclusion,
  preferredSlug,
} from "./lib/wordpress-archive-posts.mjs";
import postSlugContract from "../functions/lib/post-slug-contract.js";

const RECORDS = "wordpressArchivePosts";
const { postSlugCandidate } = postSlugContract;

async function readRows(file) {
  const rows = [];
  let source;
  for await (const item of readWordPressArchive(createReadStream(file))) {
    source = item.source;
    rows.push(item.row);
  }
  return { source, rows };
}

async function slugTaken(tx, firestore, slug, id) {
  const posts = firestore.collection("cmsPosts");
  const [current, previous] = await Promise.all([
    tx.get(posts.where("slug", "==", slug).limit(2)),
    tx.get(posts.where("previousSlugs", "array-contains", slug).limit(2)),
  ]);
  return [...current.docs, ...previous.docs].some((doc) => doc.id !== id);
}

// One transaction per Post: the Post, its first history row, an audit row and the import
// record commit together, so an interrupted run leaves whole Posts only.
function existing(story, post, record) {
  if (record.exists) {
    return record.data().sourceRevision?.sha256 === story.revision.sha256
      ? { action: "skip", reason: "already-imported" }
      : { action: "review", reason: "source-revision-conflict" };
  }
  return post.exists ? { action: "review", reason: "post-exists-without-import-record" } : null;
}

const refs = (firestore, source, story) => {
  const id = archivePostId(source, story.postId);
  return { id, postRef: firestore.collection("cmsPosts").doc(id), recordRef: firestore.collection(RECORDS).doc(id) };
};

async function commitDraft(firestore, story, context) {
  const { id, postRef, recordRef } = refs(firestore, context.source, story);
  return firestore.runTransaction(async (tx) => {
    const [post, record] = await Promise.all([tx.get(postRef), tx.get(recordRef)]);
    const decided = existing(story, post, record);
    if (decided) return decided;
    const root = preferredSlug(story);
    let slug;
    for (let attempt = 1; !slug; attempt++) {
      const candidate = postSlugCandidate(root, attempt);
      if (!(await slugTaken(tx, firestore, candidate, id))) slug = candidate;
    }
    const draft = archiveDraft(story, { ...context, slug, now: new Date().toISOString() });
    if (draft.error) return { action: "review", reason: draft.error };
    const stamp = {
      timestamp: FieldValue.serverTimestamp(),
      at: draft.post.createdAt,
      source: "wordpress-archive-import",
    };
    tx.create(postRef, draft.post);
    tx.create(recordRef, draft.record);
    tx.create(firestore.collection("cmsVersionHistory").doc(), {
      collection: "cmsPosts",
      documentId: id,
      action: "create",
      before: null,
      after: draft.post,
      userId: IMPORT_ACTOR,
      userEmail: null,
      ...stamp,
    });
    tx.create(firestore.collection("admin_logs").doc(), {
      actorUid: IMPORT_ACTOR,
      actorEmail: null,
      action: "cms.save",
      target: `cmsPosts/${id}`,
      before: null,
      after: { status: "draft", blockCount: draft.post.blocks.length, created: true },
      ...stamp,
    });
    return { action: "create", slug, slugChanged: slug !== story.slug, conversion: draft.record.conversion.status };
  });
}

// The preview reads current state but writes nothing. It remembers its planned creates,
// so a repeated source id reports what the apply would. Its slugs ignore collisions,
// which only the transaction can settle.
async function previewDraft(firestore, story, context) {
  const { id, postRef, recordRef } = refs(firestore, context.source, story);
  const planned = context.planned.get(id);
  const decided = planned
    ? existing(story, { exists: true }, { exists: true, data: () => planned })
    : existing(story, ...(await firestore.getAll(postRef, recordRef)));
  if (decided) return decided;
  const slug = preferredSlug(story);
  const draft = archiveDraft(story, { ...context, slug, now: new Date(0).toISOString() });
  if (draft.error) return { action: "review", reason: draft.error };
  context.planned.set(id, draft.record);
  return { action: "create", slug, slugChanged: slug !== story.slug, conversion: draft.record.conversion.status };
}

const increment = (counts, key) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/** Import every published article and special report; count everything else. */
export async function importArchivePosts({ firestore, file, apply = false, report = async () => {} }) {
  const { source, rows } = await readRows(file);
  const stories = rows.filter((row) => row.kind === "story");
  const context = {
    source,
    terms: storyTermMapper(mapArchiveTaxonomy(stories)),
    names: bylineNames(rows),
    planned: new Map(),
  };
  const counts = { stories: {}, excluded: {}, actions: {}, reasons: {}, conversion: {}, slugChanged: 0 };
  for (const story of stories) {
    increment(counts.stories, `${story.postType}|${story.sourceStatus}`);
    const exclusion = importExclusion(story);
    if (exclusion) {
      increment(counts.excluded, exclusion);
      continue;
    }
    const result = apply ? await commitDraft(firestore, story, context) : await previewDraft(firestore, story, context);
    increment(counts.actions, result.action);
    if (result.reason) increment(counts.reasons, result.reason);
    if (result.conversion) increment(counts.conversion, result.conversion);
    if (result.slugChanged) counts.slugChanged++;
    await report({
      phase: apply ? "apply" : "plan",
      postId: story.postId,
      id: archivePostId(source, story.postId),
      ...result,
    });
  }
  const imported = Object.values(counts.actions).reduce((sum, n) => sum + n, 0);
  const excluded = Object.values(counts.excluded).reduce((sum, n) => sum + n, 0);
  const summary = {
    phase: apply ? "apply-complete" : "plan-complete",
    source,
    ...counts,
    totals: { stories: stories.length, imported, excluded, balanced: imported + excluded === stories.length },
  };
  await report(summary);
  return summary;
}

async function main() {
  let app;
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        project: { type: "string" },
        apply: { type: "boolean", default: false },
      },
    });
    if (positionals.length !== 1 || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(values.project ?? "")) {
      throw new ArchiveInputError(
        "Usage: node scripts/import-wordpress-archive-posts.mjs <archive.ndjson> --project <project-id> [--apply]",
      );
    }
    app = initializeApp(await firebaseOptions(values.project), "wordpress-archive-posts");
    const summary = await importArchivePosts({
      firestore: getFirestore(app),
      file: positionals[0],
      apply: values.apply,
      report: writeArchiveReportRow,
    });
    if (!summary.totals.balanced) process.exitCode = 1;
  } catch (error) {
    console.error(
      error instanceof ArchiveInputError
        ? error.message
        : "Archive import stopped. Keep the input and rerun to reconcile committed Posts.",
    );
    process.exitCode = 1;
  } finally {
    if (app) await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

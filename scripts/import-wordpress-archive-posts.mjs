#!/usr/bin/env node
// Create Boardwalk draft Posts from a WordPress archive interchange file. Preview by
// default; --apply writes. A rerun skips Posts it already created.

import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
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
  archiveMediaAssetId,
  archivePostId,
  assertDevArchiveProject,
  bylineNames,
  importExclusion,
  parseBylineMap,
  preferredSlug,
} from "./lib/wordpress-archive-posts.mjs";
import postSlugContract from "../functions/lib/post-slug-contract.js";

const require = createRequire(import.meta.url);
const {
  MediaUsageError,
  collectWorkingMediaUsage,
  prepareMediaUsageWrite,
} = require("../functions/lib/media-usage.js");

const RECORDS = "wordpressArchivePosts";
const MEDIA_LOOKUP_BATCH = 200;
const MAX_BYLINE_MAP_BYTES = 1024 * 1024;
const { postSlugCandidate } = postSlugContract;

export async function readArchiveRows(file) {
  const rows = [];
  let source;
  for await (const item of readWordPressArchive(createReadStream(file))) {
    source = item.source;
    rows.push(item.row);
  }
  return { source, rows };
}

export async function loadBylineMap(file) {
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of createReadStream(file)) {
      bytes += chunk.length;
      if (bytes > MAX_BYLINE_MAP_BYTES) {
        throw new ArchiveInputError("Byline map exceeds the 1 MiB size limit.");
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof ArchiveInputError) throw error;
    throw new ArchiveInputError("Could not read the byline map file.");
  }
  return parseBylineMap(Buffer.concat(chunks).toString("utf8"));
}

function normalizeMediaUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * Look up active registered archive media in `media_assets` for the interchange's
 * attachment rows. Ambiguous URLs that resolve to multiple distinct asset IDs are
 * omitted so body conversion flags them for manual review instead of guessing.
 */
export async function loadRegisteredArchiveMedia(firestore, source, attachments) {
  const mediaByUrl = new Map();
  const ambiguousUrls = new Set();
  const featuredMediaByPostId = new Map();
  if (!attachments.length) return { mediaByUrl, featuredMediaByPostId };

  const byPostId = new Map();
  for (const row of attachments) {
    if (!byPostId.has(row.postId)) byPostId.set(row.postId, row);
  }
  const entries = [...byPostId.values()];
  for (let offset = 0; offset < entries.length; offset += MEDIA_LOOKUP_BATCH) {
    const chunk = entries.slice(offset, offset + MEDIA_LOOKUP_BATCH);
    const refs = chunk.map((row) => firestore.collection("media_assets").doc(archiveMediaAssetId(source, row.postId)));
    const snapshots = await firestore.getAll(...refs);
    for (let index = 0; index < chunk.length; index++) {
      const row = chunk[index];
      const snapshot = snapshots[index];
      if (!snapshot.exists) continue;
      const data = snapshot.data();
      if (
        data?.lifecycle !== "active" ||
        data.archiveImport?.source !== source ||
        data.archiveImport?.postId !== row.postId ||
        data.archiveImport?.revisionSha256 !== row.revision?.sha256
      ) {
        continue;
      }
      const assetId = snapshot.id;
      const isImage = data.kind === "image" && typeof data.mimeType === "string" && data.mimeType.startsWith("image/");
      featuredMediaByPostId.set(row.postId, {
        assetId,
        kind: isImage ? "image" : data.kind,
        altText: typeof data.altText === "string" ? data.altText : "",
        description: typeof data.description === "string" ? data.description : "",
      });
      if (isImage) {
        const url = normalizeMediaUrl(row.attachmentUrl);
        if (url && !ambiguousUrls.has(url)) {
          const existing = mediaByUrl.get(url);
          if (existing !== undefined && existing !== assetId) {
            mediaByUrl.delete(url);
            ambiguousUrls.add(url);
          } else {
            mediaByUrl.set(url, assetId);
          }
        }
      }
    }
  }
  return { mediaByUrl, featuredMediaByPostId };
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
    let workingMediaUsageWrite;
    try {
      workingMediaUsageWrite = await prepareMediaUsageWrite({
        firestore,
        transaction: tx,
        collection: "cmsPosts",
        documentId: id,
        state: "working",
        sourceVersion: draft.post.version,
        usage: collectWorkingMediaUsage({ collection: "cmsPosts", document: draft.post }),
      });
    } catch (error) {
      if (error instanceof MediaUsageError) return { action: "review", reason: "media-usage-unavailable" };
      throw error;
    }
    const stamp = {
      timestamp: FieldValue.serverTimestamp(),
      at: draft.post.createdAt,
      source: "wordpress-archive-import",
    };
    tx.create(postRef, draft.post);
    tx.set(workingMediaUsageWrite.ref, workingMediaUsageWrite.document);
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
    return {
      action: "create",
      slug,
      slugChanged: slug !== story.slug,
      conversion: draft.record.conversion.status,
      ...(draft.post.leadMedia ? { leadMediaAttached: true } : {}),
    };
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
  try {
    collectWorkingMediaUsage({ collection: "cmsPosts", document: draft.post });
  } catch (error) {
    if (error instanceof MediaUsageError) return { action: "review", reason: "media-usage-unavailable" };
    throw error;
  }
  context.planned.set(id, draft.record);
  return {
    action: "create",
    slug,
    slugChanged: slug !== story.slug,
    conversion: draft.record.conversion.status,
    ...(draft.post.leadMedia ? { leadMediaAttached: true } : {}),
  };
}

const increment = (counts, key) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/** Import every published article and special report; count everything else. */
export async function importArchivePosts({
  firestore,
  file,
  apply = false,
  extraBylines = null,
  report = async () => {},
}) {
  const { source, rows } = await readArchiveRows(file);
  const stories = rows.filter((row) => row.kind === "story");
  const attachments = rows.filter((row) => row.kind === "attachment");
  const { mediaByUrl, featuredMediaByPostId } = await loadRegisteredArchiveMedia(firestore, source, attachments);
  const context = {
    source,
    terms: storyTermMapper(mapArchiveTaxonomy(stories)),
    names: bylineNames(rows, extraBylines),
    mediaByUrl,
    featuredMediaByPostId,
    planned: new Map(),
  };
  const counts = {
    stories: {},
    excluded: {},
    actions: {},
    reasons: {},
    conversion: {},
    slugChanged: 0,
    leadMediaAttached: 0,
  };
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
    if (result.leadMediaAttached) counts.leadMediaAttached++;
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
    registeredMedia: { byUrl: mediaByUrl.size, byAttachmentId: featuredMediaByPostId.size },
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
        "byline-map": { type: "string" },
        apply: { type: "boolean", default: false },
      },
    });
    if (positionals.length !== 1 || !values.project) {
      throw new ArchiveInputError(
        "Usage: node scripts/import-wordpress-archive-posts.mjs <archive.ndjson> --project <project-id> [--byline-map <file.json>] [--apply]",
      );
    }
    assertDevArchiveProject(values.project);
    const extraBylines = values["byline-map"] ? await loadBylineMap(values["byline-map"]) : null;
    app = initializeApp(await firebaseOptions(values.project), "wordpress-archive-posts");
    const summary = await importArchivePosts({
      firestore: getFirestore(app),
      file: positionals[0],
      apply: values.apply,
      extraBylines,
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

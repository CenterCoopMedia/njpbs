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
import { letters } from "./lib/wordpress-archive-shortcodes.mjs";
import { mapArchiveTaxonomy, storyTermMapper } from "./lib/wordpress-archive-taxonomy.mjs";
import {
  IMPORT_ACTOR,
  archiveDraft,
  archiveMediaAssetId,
  archivePostId,
  assertDevArchiveProject,
  bylineNames,
  completeStories,
  importExclusion,
  linkIndex,
  mediaIndex,
  parseBylineMap,
  preferredSlug,
  storyLookup,
  storyTitle,
} from "./lib/wordpress-archive-posts.mjs";
import postSlugContract from "../functions/lib/post-slug-contract.js";

const require = createRequire(import.meta.url);
const {
  MediaUsageError,
  collectWorkingMediaUsage,
  prepareMediaUsageWrite,
} = require("../functions/lib/media-usage.js");

const { archiveTitleKey } = require("../functions/lib/archive-authors-contract.js");
const { STORIES: ARCHIVE_STORIES, STORY_ID } = require("../functions/lib/spotlight-archive.js");
const { ARCHIVE_MEDIA } = require("../functions/lib/spotlight-archive-media.js");
const { dataTableError } = require("../functions/lib/data-table.js");
const RECORDS = "wordpressArchivePosts";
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

/**
 * Active archive files that match the interchange's revisions: the ones in the media library and,
 * for stories in the archive collection, also the ones that only the archive holds.
 */
export async function loadRegisteredArchiveMedia(firestore, source, lookup, { archive = false } = {}) {
  const [library, archived] = await Promise.all([
    firestore.collection("media_assets").where("archiveImport.source", "==", source).get(),
    archive ? firestore.collection(ARCHIVE_MEDIA).where("record.archiveImport.source", "==", source).get() : null,
  ]);
  const records = new Map(archived?.docs.map((doc) => [doc.id, doc.data().record]));
  // A new caption on the old site changes the revision. The archive copy gets it, and the library
  // keeps the words and the revision that it has.
  const copied = new Map([...records].map(([id, { archiveImport }]) => [id, archiveImport.revisionSha256]));
  for (const doc of library.docs) records.set(doc.id, doc.data());
  const assets = [];
  for (const [assetId, data] of records) {
    const row = lookup.attachment(data.archiveImport.postId);
    if (
      !row ||
      assetId !== archiveMediaAssetId(source, row.postId) ||
      data.lifecycle !== "active" ||
      ![data.archiveImport.revisionSha256, copied.get(assetId)].includes(row.revision.sha256)
    )
      continue;
    const isImage = data.kind === "image" && data.mimeType?.startsWith("image/");
    assets.push({
      assetId,
      kind: isImage ? "image" : data.kind,
      sourceUrl: row.attachmentUrl,
      publicUrl: data.url,
      altText: data.altText ?? "",
      description: data.description ?? "",
      credit: data.credit ?? "",
      width: data.width,
    });
  }
  return { ...mediaIndex(assets), size: assets.length };
}

/** Stories whose text went into an NJ PBS Post of the same story, with the id of that Post. */
export async function replacedStories(firestore) {
  const records = await firestore.collection(RECORDS).select("postId").get();
  return new Map(
    records.docs.map((doc) => [doc.id, doc.data().postId]).filter(([id, postId]) => postId && postId !== id),
  );
}

const DAY = 86_400_000;

/**
 * Stories that staff also published here as a Post with the label, with the id of that Post. Both have
 * the same title, on the same day or one day apart. A pair counts only when neither fits another one.
 * The others are in `unclear`: each story with the ids of the Posts that it fits.
 * `held` holds the stories that have a Post already, and `replaced` the Posts that have a story.
 */
async function storiesInPosts(firestore, source, stories, held, replaced) {
  const labeled = await firestore
    .collection("cmsPosts")
    .where("published.metadata.spotlightNews", "==", true)
    .select("publiclyVisible", "published.metadata.title", "published.metadata.date")
    .get();
  const taken = new Set(replaced.values());
  // A story outside `--post` can fit the same Post, so all stories count here.
  const byTitle = Map.groupBy(
    stories.filter((story) => !importExclusion(story, null)),
    (story) => archiveTitleKey(storyTitle(story)),
  );
  const fits = labeled.docs
    .filter((doc) => doc.data().publiclyVisible && !STORY_ID.test(doc.id) && !taken.has(doc.id))
    .flatMap((doc) => {
      const { title, date } = doc.data().published.metadata;
      return (byTitle.get(archiveTitleKey(title)) ?? [])
        .filter((story) => Math.abs(Date.parse(story.postDate?.slice(0, 10)) - Date.parse(date)) <= DAY)
        .map((story) => [archivePostId(source, story.postId), doc.id]);
    });
  const [ofStory, ofPost] = [0, 1].map((side) => Map.groupBy(fits, (pair) => pair[side]));
  const inPosts = new Map();
  const unclear = new Map();
  for (const [id, pairs] of ofStory) {
    if (held.has(id)) continue;
    const posts = pairs.map(([, post]) => post);
    if (posts.length === 1 && ofPost.get(posts[0]).length === 1) inPosts.set(id, posts[0]);
    else unclear.set(id, posts);
  }
  return { inPosts, unclear };
}

/**
 * Each story's slug: the one its Post or archive story holds, else the first free one. Slugs are settled
 * before any Post is written, so links between stories in one run point to final addresses.
 */
async function planSlugs(firestore, source, stories, replaced) {
  const owners = new Map();
  const current = new Map();
  const [archived, posts] = await Promise.all(
    [ARCHIVE_STORIES, "cmsPosts"].map((name) => firestore.collection(name).select("slug", "previousSlugs").get()),
  );
  for (const doc of [...archived.docs, ...posts.docs]) {
    const { slug, previousSlugs = [] } = doc.data();
    current.set(doc.id, slug);
    for (const held of [slug, ...previousSlugs]) owners.set(held, doc.id);
  }
  // A story that an NJ PBS Post holds is at that Post's address.
  for (const [id, postId] of replaced) if (current.has(postId)) current.set(id, current.get(postId));
  const slugs = new Map();
  for (const story of stories) {
    if (slugs.has(story.postId)) continue;
    const id = archivePostId(source, story.postId);
    let slug = current.get(id);
    for (let attempt = 1; !slug; attempt++) {
      const candidate = postSlugCandidate(preferredSlug(story), attempt);
      if (!owners.has(candidate)) slug = candidate;
    }
    owners.set(slug, id);
    slugs.set(story.postId, slug);
  }
  return slugs;
}

const documentIds = async (firestore, collection) =>
  (await firestore.collection(collection).select().get()).docs.map(({ id }) => id);

/**
 * Everything a story's conversion needs, read once for the import and the verifier. Links go to the
 * stories in `only`, or to all, and to the stories whose document ids are in `linked`. With `held`, the ids of
 * the stories that have a Post, it also finds the other stories that are Posts here.
 */
export async function archiveContext({
  firestore,
  file,
  extraBylines = null,
  only = null,
  linked = null,
  archiveMedia = false,
  held = null,
  keptPhotos = [],
  gonePlayers = new Set(),
  linkedVideos = new Map(),
  oldFiles = new Map(),
  tables = [],
}) {
  for (const { slug, title, csv } of tables) {
    const problem = dataTableError({ title, csv, source: "", sourceHref: "" });
    if (problem) throw new ArchiveInputError(`Table ${slug}: ${problem}`);
  }
  const { source, rows } = await readArchiveRows(file);
  const stories = rows.filter((row) => row.kind === "story");
  completeStories(stories);
  // Without its lost video, an entry shows its other player, or its text.
  for (const story of stories)
    for (const key of ["_coveam_youtube_id", "_coveam_cove_player_id"])
      if (gonePlayers.has(story.meta[key])) {
        delete story.meta[key];
        story.lostVideo = true;
      }
  const eligible = stories.filter(
    (story) => !importExclusion(story, linked?.has(archivePostId(source, story.postId)) ? null : only),
  );
  const missing = [...(only ?? [])].filter((id) => !stories.some((story) => story.postId === id));
  if (missing.length) throw new ArchiveInputError(`The interchange file has no story ${missing.join(", ")}.`);
  const lookup = storyLookup(rows);
  const media = await loadRegisteredArchiveMedia(firestore, source, lookup, { archive: archiveMedia });
  const replaced = await replacedStories(firestore);
  const { inPosts, unclear } = held
    ? await storiesInPosts(firestore, source, stories, held, replaced)
    : { inPosts: new Map(), unclear: new Map() };
  const slugs = await planSlugs(firestore, source, eligible, new Map([...replaced, ...inPosts]));
  const context = {
    source,
    stories,
    keptPhotos,
    gonePlayers,
    linkedVideos,
    tables: new Map(tables.map(({ slug, title, csv }) => [letters(slug), { title, csv }])),
    lookup,
    media,
    inPosts,
    unclear,
    slugs,
    links: linkIndex({ stories: eligible, archive: stories, slugs, media, lookup, oldFiles }),
    terms: storyTermMapper(mapArchiveTaxonomy(stories)),
    names: bylineNames(rows, extraBylines),
  };
  // A link to a story whose draft needs review stays on its WordPress address.
  const now = new Date(0).toISOString();
  const publicMedia = new Set(media.size ? await documentIds(firestore, "media_assets_public") : []);
  if (archiveMedia) for (const id of await documentIds(firestore, ARCHIVE_MEDIA)) publicMedia.add(id);
  const importable = eligible.filter((story) => {
    const { error, post } = archiveDraft(story, { ...context, slug: slugs.get(story.postId), now });
    if (error) return false;
    try {
      const { assetIds } = collectWorkingMediaUsage({ collection: "cmsPosts", document: post });
      return assetIds.every((id) => publicMedia.has(id));
    } catch {
      return false;
    }
  });
  return { ...context, links: linkIndex({ stories: importable, archive: stories, slugs, media, lookup, oldFiles }) };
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
    const slug = context.slugs.get(story.postId);
    if (await slugTaken(tx, firestore, slug, id)) return { action: "review", reason: "slug-taken-during-run" };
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
// so a repeated source id reports what the apply would.
async function previewDraft(firestore, story, context) {
  const { id, postRef, recordRef } = refs(firestore, context.source, story);
  const planned = context.planned.get(id);
  const decided = planned
    ? existing(story, { exists: true }, { exists: true, data: () => planned })
    : existing(story, ...(await firestore.getAll(postRef, recordRef)));
  if (decided) return decided;
  const slug = context.slugs.get(story.postId);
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

/**
 * Import every published story, or only the selected ones; count everything else. An apply works
 * on a local emulator only: thousands of archive stories in cmsPosts slow down Home, the Post
 * lists and each removal (#2068). import-spotlight-archive.mjs loads the archive.
 */
export async function importArchivePosts({
  firestore,
  file,
  apply = false,
  extraBylines = null,
  only = null,
  report = async () => {},
}) {
  if (apply && !process.env.FIRESTORE_EMULATOR_HOST) {
    throw new ArchiveInputError(
      "This command does not write archive stories to cmsPosts. Load them with scripts/import-spotlight-archive.mjs.",
    );
  }
  const context = {
    ...(await archiveContext({ firestore, file, extraBylines, only })),
    planned: new Map(),
  };
  const { source, stories } = context;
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
    const exclusion = importExclusion(story, only);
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
    registeredMedia: context.media.size,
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
        post: { type: "string", multiple: true },
        apply: { type: "boolean", default: false },
      },
    });
    if (positionals.length !== 1 || !values.project) {
      throw new ArchiveInputError(
        "Usage: node scripts/import-wordpress-archive-posts.mjs <archive.ndjson> --project <project-id> [--byline-map <file.json>] [--post <id>]... [--apply]",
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
      only: values.post ? new Set(values.post) : null,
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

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
import { archiveRecords, readArchiveLists, replacedBy } from "./lib/spotlight-archive-reads.mjs";
import { mapArchiveTaxonomy, storyTermMapper } from "./lib/wordpress-archive-taxonomy.mjs";
import {
  IMPORT_ACTOR,
  addressIndex,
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
const { IMPORT_RECORDS, STORY_ID } = require("../functions/lib/spotlight-archive.js");
const { ARCHIVE_MEDIA } = require("../functions/lib/spotlight-archive-media.js");
const { dataTableError } = require("../functions/lib/data-table.js");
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
 * Active archive files that match the interchange's revisions, from their records in the media library
 * and, for stories in the archive collection, also from the ones that only the archive holds.
 */
function archiveAssets(source, lookup, { library, copies }) {
  const records = new Map([...copies.values()].map((doc) => [doc.id, doc.data().record]));
  // A new caption on the old site changes the revision. The archive copy gets it, and the library
  // keeps the words and the revision that it has.
  const copied = new Map([...records].map(([id, { archiveImport }]) => [id, archiveImport.revisionSha256]));
  for (const doc of library.values()) records.set(doc.id, doc.data());
  const assets = [];
  for (const [assetId, data] of records) {
    const row = lookup.attachment(data.archiveImport?.postId);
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

/** All active archive files that match the interchange's revisions. */
export async function loadRegisteredArchiveMedia(firestore, source, lookup) {
  const [library, archived] = await Promise.all([
    firestore.collection("media_assets").where("archiveImport.source", "==", source).get(),
    firestore.collection(ARCHIVE_MEDIA).where("record.archiveImport.source", "==", source).get(),
  ]);
  return archiveAssets(source, lookup, { library: library.docs, copies: archived.docs });
}

/** Stories whose text went into an NJ PBS Post of the same story, with the id of that Post. */
export async function replacedStories(firestore) {
  return replacedBy((await firestore.collection(IMPORT_RECORDS).select("postId").get()).docs);
}

const DAY = 86_400_000;

/** Each pair of a story and a Post with the label that have the same title, on the same day or one day apart. */
function samePosts(source, stories, labeled) {
  // A story outside `--post` can fit the same Post, so all stories count here.
  const byTitle = Map.groupBy(stories, (story) => archiveTitleKey(storyTitle(story)));
  return labeled
    .filter((doc) => doc.data().publiclyVisible && !STORY_ID.test(doc.id))
    .flatMap((doc) => {
      const { title, date } = doc.data().published.metadata;
      return (byTitle.get(archiveTitleKey(title)) ?? [])
        .filter((story) => Math.abs(Date.parse(story.postDate?.slice(0, 10)) - Date.parse(date)) <= DAY)
        .map((story) => [archivePostId(source, story.postId), doc.id]);
    });
}

/**
 * Stories that staff also published here as a Post with the label, with the id of that Post. A pair of
 * `samePosts` counts only when neither fits another one. The others are in `unclear`: each story with
 * the ids of the Posts that it fits. `held` holds the stories that have a Post already, and `joined`
 * the Posts that have a story.
 */
function storiesInPosts(pairs, held, joined) {
  const fits = pairs.filter(([, post]) => !joined.has(post));
  const [ofStory, ofPost] = [0, 1].map((side) => Map.groupBy(fits, (pair) => pair[side]));
  const inPosts = new Map();
  const unclear = new Map();
  for (const [id, found] of ofStory) {
    if (held.has(id)) continue;
    const posts = found.map(([, post]) => post);
    if (posts.length === 1 && ofPost.get(posts[0]).length === 1) inPosts.set(id, posts[0]);
    else unclear.set(id, posts);
  }
  return { inPosts, unclear };
}

/**
 * Each story's slug: the one its Post or archive story holds, else the first free one. Slugs are settled
 * before any Post is written, so links between stories in one run point to final addresses.
 */
async function planSlugs(facts, source, stories, replaced) {
  const current = new Map([...facts.stories.values(), ...facts.posts.values()].map((doc) => [doc.id, doc.data().slug]));
  // A story that an NJ PBS Post holds is at that Post's address.
  for (const [id, postId] of replaced) if (current.has(postId)) current.set(id, current.get(postId));
  const planned = new Set();
  const slugs = new Map();
  for (const story of stories) {
    if (slugs.has(story.postId)) continue;
    let slug = current.get(archivePostId(source, story.postId));
    for (let attempt = 1; !slug; attempt++) {
      const candidate = postSlugCandidate(preferredSlug(story), attempt);
      if (!planned.has(candidate) && !(await facts.holdsSlug(candidate))) slug = candidate;
    }
    planned.add(slug);
    slugs.set(story.postId, slug);
  }
  return slugs;
}

/**
 * Everything a story's conversion needs, read once for the import and the verifier. Links go to the
 * stories in `only`, or to all. With `archive`, for the archive collection, links also go to the stories that
 * the archive or Posts hold, files can come from the archive, and it finds the stories that are Posts here.
 * With `only` too, it reads the records of these stories and of the stories and files that they name, and no
 * whole list.
 */
export async function archiveContext({
  firestore,
  file,
  extraBylines = null,
  only = null,
  archive = false,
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
  const missing = [...(only ?? [])].filter((id) => !stories.some((story) => story.postId === id));
  if (missing.length) throw new ArchiveInputError(`The interchange file has no story ${missing.join(", ")}.`);
  const lookup = storyLookup(rows);
  const base = {
    source,
    stories,
    keptPhotos,
    gonePlayers,
    linkedVideos,
    tables: new Map(tables.map(({ slug, title, csv }) => [letters(slug), { title, csv }])),
    lookup,
    terms: storyTermMapper(mapArchiveTaxonomy(stories)),
    names: bylineNames(rows, extraBylines),
  };
  const named = only && archive ? { stories: new Set(only), linked: new Set(only), files: new Set() } : null;
  const facts = named ? archiveRecords(firestore, source) : await readArchiveLists(firestore, source, { archive });
  const shown = stories.filter((story) => !importExclusion(story, null));
  const pairs = archive ? samePosts(source, shown, await facts.labeled()) : [];
  const idOf = (story) => archivePostId(source, story.postId);

  /** The context for the stories in `known`. Links go to the ones in `linked` whose drafts are complete. */
  const plan = async ({ known, linked, watch = { media: (media) => media, links: (links) => links } }) => {
    const replaced = replacedBy([...facts.records.values()]);
    const held = new Set([...facts.posts.keys(), ...replaced.keys()]);
    const inDatabase = (id) => archive && (held.has(id) || facts.stories.has(id));
    const eligible = known.filter((story) => !importExclusion(story, inDatabase(idOf(story)) ? null : only));
    const ids = new Set(eligible.map(idOf));
    const posts = new Set(pairs.filter(([id]) => ids.has(id)).map(([, post]) => post));
    const { inPosts, unclear } = storiesInPosts(
      pairs.filter(([, post]) => posts.has(post)),
      held,
      await facts.joinedPosts(posts),
    );
    const slugs = await planSlugs(facts, source, eligible, new Map([...replaced, ...inPosts]));
    const media = watch.media(archiveAssets(source, lookup, facts));
    const linksTo = (some) =>
      watch.links(linkIndex({ stories: some, archive: stories, slugs, media, lookup, oldFiles }));
    const { stories: archived, records } = facts;
    const context = { ...base, archived, records, held, media, inPosts, unclear, slugs, links: linksTo(eligible) };
    // A link to a story whose draft needs review stays on its WordPress address.
    const now = new Date(0).toISOString();
    const importable = eligible.filter((story) => {
      if (linked && !linked.has(story.postId)) return false;
      const { error, post } = archiveDraft(story, { ...context, slug: slugs.get(story.postId), now });
      if (error) return false;
      try {
        const { assetIds } = collectWorkingMediaUsage({ collection: "cmsPosts", document: post });
        return assetIds.every((id) => facts.publicMedia.has(id));
      } catch {
        return false;
      }
    });
    return { ...context, links: linksTo(importable) };
  };
  if (!named) return plan({ known: stories });

  // What a story names shows only in its conversion. So this converts the stories, reads the records of
  // what they asked for, and repeats until they ask for nothing new.
  const address = addressIndex({
    stories: shown,
    archive: stories,
    files: rows.filter((row) => row.kind === "attachment"),
  });
  const watch = {
    media: (media) => ({
      ...media,
      find(url) {
        for (const id of address.files(url)) named.files.add(id);
        return media.find(url);
      },
    }),
    links: (links) => ({
      get(href) {
        for (const id of address.stories(href)) named.stories.add(id);
        return links.get(href);
      },
    }),
  };
  const size = () => named.stories.size + named.linked.size + named.files.size;
  const inFile = (ids) => stories.filter(({ postId }) => ids.has(postId));
  for (;;) {
    const before = size();
    await facts.read(named);
    const context = await plan({ known: inFile(named.stories), linked: named.linked, watch });
    // The address of a story that these stories link to counts only when that story is complete too.
    const links = {
      get(href) {
        for (const id of address.stories(href)) named.linked.add(id);
        return context.links.get(href);
      },
    };
    for (const story of inFile(only))
      if (context.slugs.has(story.postId))
        archiveDraft(story, { ...context, links, slug: context.slugs.get(story.postId), now: "" });
    if (size() === before) return context;
  }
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
  return {
    id,
    postRef: firestore.collection("cmsPosts").doc(id),
    recordRef: firestore.collection(IMPORT_RECORDS).doc(id),
  };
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

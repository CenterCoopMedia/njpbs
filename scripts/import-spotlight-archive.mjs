#!/usr/bin/env node
// Load NJ Spotlight stories into the archive collection, which readers can open and staff
// can search without a Post for each story. Preview by default; --apply writes. A rerun
// replaces the same documents. Stories that are already Posts stay out. With --since, only the
// stories that the old site published or changed after that time are loaded, each with its name.

import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import {
  archiveContext,
  fileRevisions,
  loadBylineMap,
  readArchiveRows,
  replacedStories,
} from "./import-wordpress-archive-posts.mjs";
import { firebaseOptions, writeArchiveReportRow } from "./stage-wordpress-archive.mjs";
import { ArchiveInputError } from "./lib/wordpress-archive-interchange.mjs";
import {
  IMPORT_ACTOR,
  archiveDraft,
  archiveMediaAssetId,
  archivePostId,
  assertDevArchiveProject,
  importExclusion,
  mediaIndex,
} from "./lib/wordpress-archive-posts.mjs";

const require = createRequire(import.meta.url);
const { INDEX, STORIES, indexDocuments, indexRow } = require("../functions/lib/spotlight-archive.js");
const { createPublishedSnapshot } = require("../functions/lib/publish-snapshot.js");
const { blockContentError } = require("../functions/lib/block-content-validation.js");
const { collectPublishedMediaUsage, mediaUsageDocument } = require("../functions/lib/media-usage.js");

/** The archive documents for one story, or the reason that it needs review. */
export function archiveStory(story, context) {
  const now = new Date().toISOString();
  const { error, post, record } = archiveDraft(story, { ...context, slug: context.slugs.get(story.postId), now });
  if (error) return { error };
  if (blockContentError(post.blocks, { complete: true })) return { error: "invalid-blocks" };
  const publishedAt = story.postDateUtc?.replace("Z", ".000Z") ?? now;
  let published;
  let usage;
  try {
    published = createPublishedSnapshot({
      collection: "cmsPosts",
      document: post,
      publishedAt,
      publishedBy: IMPORT_ACTOR,
    });
    usage = collectPublishedMediaUsage({ collection: "cmsPosts", snapshot: published });
  } catch {
    return { error: "invalid-snapshot" };
  }
  // A new caption changes the file and not the story, so the record names the version of each file.
  const files = Object.fromEntries(usage.assetIds.map((id) => [id, context.fileRevisions.get(id) ?? null]));
  return {
    story: { slug: post.slug, published, record: { ...record, files }, importedAt: now },
    // Media tools read these rows, so a photo that the archive shows cannot be removed.
    usage: mediaUsageDocument({ state: "published", sourceVersion: 1, usage }),
  };
}

/**
 * The stories of a new export that the archive does not hold, or holds in an older version, by their
 * WordPress ids. A story that was published or changed before `since` only counts in `older`.
 */
async function lateStories({ firestore, file, since, posts, report }) {
  const { source, rows } = await readArchiveRows(file);
  const stories = new Map(
    rows.filter(({ kind }) => kind === "story").map((story) => [archivePostId(source, story.postId), story]),
  );
  const [archive, records, state] = await Promise.all([
    firestore.collection(STORIES).select("record.sourceRevision", "record.files").get(),
    firestore.collection("wordpressArchivePosts").select("sourceRevision").get(),
    firestore.doc(`${INDEX}/state`).get(),
  ]);
  // The stories of a load that stopped can miss their photo row or the last check.
  const unfinished = new Set(state.data()?.pending);
  const revisions = fileRevisions(source, rows);
  const newFile = new Set(
    archive.docs
      .filter((doc) =>
        Object.entries(doc.data().record.files ?? {}).some(([id, sha]) => sha !== (revisions.get(id) ?? null)),
      )
      .map(({ id }) => id),
  );
  const held = new Map([
    ...archive.docs.map((doc) => [doc.id, doc.data().record.sourceRevision.sha256]),
    // The version that staff took into Boardwalk counts, also when the archive has another one.
    ...records.docs.map((doc) => [doc.id, doc.data().sourceRevision?.sha256]),
  ]);
  const missing = archive.docs.filter(({ id }) => !stories.has(id));
  // Links and topics come from all stories, so an export of some days would change them.
  if (missing.length > archive.size / 2)
    throw new ArchiveInputError("The file does not have most of the archive. Use an export of all stories.");
  const late = new Map();
  const counts = { new: 0, changed: 0, unfinished: 0, inBoardwalk: 0, notOnOldSite: 0, older: 0 };
  const name = (id, story, action) =>
    report({ id, action, ...(story && { title: story.title, permalink: story.permalink }) });
  for (const { id } of missing) {
    counts.notOnOldSite++;
    await name(id, null, "not-on-old-site");
  }
  for (const [id, story] of stories) {
    const exclusion = importExclusion(story);
    const hidden = exclusion?.startsWith("status:") || exclusion === "redirect";
    const same = held.get(id) === story.revision.sha256;
    if (hidden ? !held.has(id) : same && (posts.has(id) || !(unfinished.has(id) || newFile.has(id)))) continue;
    if (hidden) {
      counts.notOnOldSite++;
      await name(id, story, "not-on-old-site");
      continue;
    }
    // WordPress does not change the time of the last edit when it publishes a planned story.
    const times = [story.postDateUtc, story.revision.modifiedAt].filter(Boolean).map(Date.parse);
    if (!unfinished.has(id) && !newFile.has(id) && times.length && Math.max(...times) < since) {
      counts.older++;
      continue;
    }
    // Staff have this story in Boardwalk. A person decides about the change on the old site.
    if (posts.has(id)) {
      counts.inBoardwalk++;
      await name(id, story, "changed-but-in-boardwalk");
      continue;
    }
    const action = same && !newFile.has(id) ? "unfinished" : held.has(id) ? "changed" : "new";
    counts[action]++;
    late.set(story.postId, action);
    await name(id, story, action);
  }
  const files = rows
    .filter(({ kind }) => kind === "attachment")
    .map((row) => ({
      assetId: archiveMediaAssetId(source, row.postId),
      kind: /\.(?:jpe?g|png|webp|gif)$/i.test(row.attachmentUrl) ? "image" : "document",
      sourceUrl: row.attachmentUrl,
      // This address never leaves the check below.
      publicUrl: `https://missing.invalid/${archiveMediaAssetId(source, row.postId)}`,
      altText: "",
      description: "",
      credit: "",
    }));
  return { late, counts, files: mediaIndex(files) };
}

/** True when the page of this story would show or link a file of the export that the archive does not have. */
function missesFile(story, { media, links, ...context }, files) {
  const lost = new Set();
  const orLost = (find, value) => (url) => {
    const found = find(url);
    const file = found ? null : files.find(url);
    if (!file) return found;
    lost.add(file.assetId);
    return value(file);
  };
  const { story: built } = archiveStory(story, {
    ...context,
    media: { ...media, find: orLost(media.find, (file) => file) },
    links: { ...links, get: orLost(links.get, (file) => file.publicUrl) },
  });
  const shown = built && lost.size ? JSON.stringify(built.published) : "";
  return [...lost].some((id) => shown.includes(id));
}

export async function importSpotlightArchive({
  firestore,
  file,
  apply = false,
  extraBylines = null,
  keptPhotos = [],
  gonePlayers = new Set(),
  tables = [],
  only = null,
  since = null,
  report = async () => {},
}) {
  const posts = new Set((await firestore.collection("cmsPosts").select().get()).docs.map(({ id }) => id));
  for (const id of (await replacedStories(firestore)).keys()) posts.add(id);
  const found = since === null ? null : await lateStories({ firestore, file, since, posts, report });
  if (found) only = new Set(found.late.keys());
  // The archive loads in parts, so a story also links to earlier stories, in the archive or in Posts.
  const earlier = only && (await firestore.collection(STORIES).select().get()).docs.map(({ id }) => id);
  const readContext = () =>
    archiveContext({
      firestore,
      file,
      extraBylines,
      keptPhotos,
      gonePlayers,
      tables,
      only,
      linked: only && new Set([...posts, ...earlier]),
      archiveMedia: true,
    });
  let context = await readContext();
  const counts = { archived: 0, alreadyPosts: 0, review: {}, conversionIssues: {} };
  const selected = [...(only ?? [])].map((postId) => archivePostId(context.source, postId));
  if (found) {
    // A later run would not see that a story lost a file here, so the story waits until the file is copied.
    const waiting = context.stories.filter(
      (story) => !importExclusion(story, only) && missesFile(story, context, found.files),
    );
    for (const { postId } of waiting) {
      only.delete(postId);
      counts.review["file-not-copied"] = waiting.length;
      await report({ postId, action: "review", reason: "file-not-copied" });
    }
    // The other stories do not link to a story that waits.
    if (waiting.length) context = await readContext();
  }
  const writes = [];
  const loaded = [];
  const state = firestore.doc(`${INDEX}/state`);
  // Until a load is complete, the state names its stories. A load of the whole archive runs again as a whole.
  if (apply && selected.length) await state.set({ pending: FieldValue.arrayUnion(...selected) }, { merge: true });
  const writer = apply ? firestore.bulkWriter() : null;
  for (const story of context.stories) {
    const id = archivePostId(context.source, story.postId);
    const exclusion = importExclusion(story, only);
    // The page would have nothing to show, or not the facts of its candidate. A person decides about it.
    if (["no-player-or-text", "no-district-or-party"].includes(exclusion)) {
      counts.review[exclusion] = (counts.review[exclusion] ?? 0) + 1;
      await report({ postId: story.postId, action: "review", reason: exclusion });
    }
    if (exclusion) continue;
    if (posts.has(id)) {
      counts.alreadyPosts++;
      continue;
    }
    const built = archiveStory(story, context);
    if (built.error) {
      counts.review[built.error] = (counts.review[built.error] ?? 0) + 1;
      await report({ postId: story.postId, action: "review", reason: built.error });
      continue;
    }
    counts.archived++;
    // The number of stories with each kind of content that the converter could not keep as it was.
    for (const code of Object.keys(built.story.record.conversion.issues))
      counts.conversionIssues[code] = (counts.conversionIssues[code] ?? 0) + 1;
    if (writer) {
      const ref = firestore.doc(`${STORIES}/${id}`);
      loaded.push({ id, slug: built.story.slug, assetIds: built.usage.assetIds });
      writes.push(writer.set(ref, built.story), writer.set(ref.collection("mediaUsage").doc("published"), built.usage));
    }
  }
  if (writer) {
    // A write that fails before the close must not stop Node as an unhandled rejection.
    const stored = Promise.all(writes);
    stored.catch(() => {});
    await writer.close();
    await stored;
    // Staff can take an address or remove a photo between the plan and the write. From here a new
    // Post sees the archive story and a photo in use cannot be removed, so one read of each finds
    // every such change. A rerun plans the story again.
    const [posts, inactive] = await Promise.all([
      firestore.collection("cmsPosts").select("slug", "previousSlugs").get(),
      firestore.collection("media_assets").where("lifecycle", "!=", "active").select().get(),
    ]);
    const taken = new Map();
    for (const doc of posts.docs)
      for (const slug of [doc.data().slug, ...(doc.data().previousSlugs ?? [])]) taken.set(slug, doc.id);
    const removed = new Set(inactive.docs.map((doc) => doc.id));
    const done = new Set(loaded.map(({ id }) => id));
    for (const { id, slug, assetIds } of loaded) {
      const reason =
        taken.has(slug) && taken.get(slug) !== id
          ? "address-taken"
          : assetIds.some((assetId) => removed.has(assetId)) && "media-removed";
      if (!reason) continue;
      await firestore.recursiveDelete(firestore.doc(`${STORIES}/${id}`));
      done.delete(id);
      counts.archived--;
      counts.review[reason] = (counts.review[reason] ?? 0) + 1;
      await report({ id, action: "review", reason });
    }
    // Stories from earlier runs stay searchable.
    const all = await firestore.collection(STORIES).select("published.metadata").get();
    const rows = all.docs.map((doc) => indexRow(doc.id, doc.data().published));
    const revision = randomUUID();
    // One write for each part: the whole archive is near the size limit of one request.
    const parts = indexDocuments(rows);
    for (const part of parts)
      await state
        .collection("parts")
        .doc(`${revision}-${part.part}`)
        .set({ ...part, revision });
    // Remove only the parts that this run replaced, so a run beside it keeps its own.
    const replaced = await firestore.runTransaction(async (tx) => {
      const earlier = (await tx.get(state)).data();
      const pending = (earlier?.pending ?? []).filter((id) => !done.has(id));
      tx.set(state, { revision, parts: parts.length, stories: rows.length, pending });
      return earlier?.revision;
    });
    if (replaced)
      for (const doc of (await state.collection("parts").where("revision", "==", replaced).get()).docs)
        await doc.ref.delete();
  }
  const summary = {
    phase: apply ? "apply-complete" : "plan-complete",
    ...(found && { late: found.counts }),
    ...counts,
    ...(apply && {
      next: "The author lists and the story database are old. Run index-spotlight-authors.mjs, then fill-spotlight-stories.mjs.",
    }),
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
        "kept-photos": { type: "string" },
        "gone-players": { type: "string" },
        tables: { type: "string" },
        post: { type: "string", multiple: true },
        since: { type: "string" },
        apply: { type: "boolean", default: false },
      },
    });
    if (positionals.length !== 1 || !values.project) {
      throw new ArchiveInputError(
        "Usage: node scripts/import-spotlight-archive.mjs <archive.ndjson> --project <project-id> [--byline-map <file.json>] [--kept-photos <file.json>] [--gone-players <file.json>] [--tables <file.json>] [--post <id>... | --since <time>] [--apply]",
      );
    }
    const since = values.since === undefined ? null : Date.parse(values.since);
    if (since !== null && (values.post || !/^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(values.since) || !since))
      throw new ArchiveInputError("Use --since without --post, with a time such as 2026-12-24T18:00:00Z.");
    assertDevArchiveProject(values.project);
    app = initializeApp(await firebaseOptions(values.project), "spotlight-archive");
    await importSpotlightArchive({
      firestore: getFirestore(app),
      file: positionals[0],
      apply: values.apply,
      extraBylines: values["byline-map"] ? await loadBylineMap(values["byline-map"]) : null,
      // The WordPress ids of the pictures that articles before 2020 may show.
      keptPhotos: values["kept-photos"] ? JSON.parse(await readFile(values["kept-photos"], "utf8")) : [],
      // The ids of videos, recordings and charts that their services no longer have.
      gonePlayers: new Set(values["gone-players"] ? JSON.parse(await readFile(values["gone-players"], "utf8")) : []),
      // The small tables that a story shows, each with its old name, a title and CSV text.
      tables: values.tables ? JSON.parse(await readFile(values.tables, "utf8")) : [],
      only: values.post ? new Set(values.post) : null,
      since,
      report: writeArchiveReportRow,
    });
  } catch (error) {
    console.error(error instanceof ArchiveInputError ? error.message : `Archive load stopped: ${error.message}`);
    process.exitCode = 1;
  } finally {
    if (app) await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

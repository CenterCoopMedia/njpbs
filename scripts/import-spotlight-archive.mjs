#!/usr/bin/env node
// Load NJ Spotlight stories into the archive collection, which readers can open and staff
// can search without a Post for each story. Preview by default; --apply writes. A rerun
// replaces the same documents. Stories that are already Posts stay out. With --changed, only the
// stories that a new export changes are loaded, each with its name.

import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { archiveContext, loadBylineMap } from "./import-wordpress-archive-posts.mjs";
import { firebaseOptions, writeArchiveReportRow } from "./stage-wordpress-archive.mjs";
import { documents, holders } from "./lib/spotlight-archive-reads.mjs";
import { ArchiveInputError, canonicalJson, sha256 } from "./lib/wordpress-archive-interchange.mjs";
import {
  IMPORT_ACTOR,
  archiveDraft,
  archivePostId,
  assertDevArchiveProject,
  importExclusion,
} from "./lib/wordpress-archive-posts.mjs";

const require = createRequire(import.meta.url);
const { INDEX, STORIES, claimReplacement, indexDocuments, indexRow } = require("../functions/lib/spotlight-archive.js");
const { createPublishedSnapshot } = require("../functions/lib/publish-snapshot.js");
const { blockContentError } = require("../functions/lib/block-content-validation.js");
const { collectPublishedMediaUsage, mediaUsageDocument } = require("../functions/lib/media-usage.js");

const FAILED_PRECONDITION = 9;

/** Change a story, unless a load beside this one wrote it after `lastUpdateTime`. Its version then stays. */
const updateSame = (writer, ref, fields, lastUpdateTime) =>
  writer.update(ref, fields, { lastUpdateTime }).catch((error) => {
    if (error.code !== FAILED_PRECONDITION) throw error;
  });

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
  return {
    story: { slug: post.slug, published, record, importedAt: now },
    // Media tools read these rows, so a photo that the archive shows cannot be removed.
    usage: mediaUsageDocument({ state: "published", sourceVersion: 1, usage }),
  };
}

/**
 * The mark of what readers see of a story: its content, and the old address, kind and time in its record.
 * A story without a date gets the time of the load, so that time does not count.
 */
const contentMark = ({ published, record: { permalink, legacyPath, postType, postDateUtc } }) =>
  sha256(
    canonicalJson({
      ...published,
      publishedAt: null,
      record: [permalink, legacyPath, postType, postDateUtc].map((value) => value ?? null),
    }),
  );

const searchRow = (doc) => [doc.id, indexRow(doc.id, doc.data().published)];
const searchState = (firestore) => firestore.doc(`${INDEX}/state`);
const searchParts = (firestore, revision) =>
  searchState(firestore).collection("parts").where("revision", "==", revision).get();
const searchRevision = async (firestore) => (await searchState(firestore).get()).data()?.revision ?? null;

/** The rows of the search from all stories, each story read one time. */
async function allRows(firestore) {
  const base = await searchRevision(firestore);
  const all = await firestore
    .collection(STORIES)
    .select(...["title", "date", "credits", "slug"].map((field) => `published.metadata.${field}`))
    .get();
  return { base, rows: new Map(all.docs.map(searchRow)) };
}

/** The rows that the search has, with the present state of the stories in `ids`. */
async function rowsWith(firestore, ids) {
  const state = (await searchState(firestore).get()).data();
  const parts = state && (await searchParts(firestore, state.revision)).docs.map((doc) => JSON.parse(doc.data().rows));
  // Without a complete search, only the stories have all rows.
  if (parts?.length !== state?.parts || !state) return allRows(firestore);
  const rows = new Map(parts.flat().map((row) => [row[0], row]));
  for (const id of ids) rows.delete(id);
  for (const doc of await documents(firestore, STORIES, ids, ["published.metadata"])) rows.set(...searchRow(doc));
  return { base: state.revision, rows };
}

/**
 * Writes the search of the archive in Boardwalk again. `base` is the revision that the rows start from. When a
 * load beside this one wrote the search after that, `again` reads the rows once more, so no story gets lost.
 */
async function saveIndex(firestore, { base, rows }, again) {
  const state = searchState(firestore);
  const revision = randomUUID();
  // One write for each part: the whole archive is near the size limit of one request.
  const parts = indexDocuments([...rows.values()]);
  for (const part of parts)
    await state
      .collection("parts")
      .doc(`${revision}-${part.part}`)
      .set({ ...part, revision });
  const saved = await firestore.runTransaction(async (tx) => {
    if (((await tx.get(state)).data()?.revision ?? null) !== base) return false;
    tx.set(state, { revision, parts: parts.length, stories: rows.size });
    return true;
  });
  // Remove only the parts that this run replaced, so a run beside it keeps its own.
  const old = saved ? base : revision;
  if (old) for (const doc of (await searchParts(firestore, old)).docs) await doc.ref.delete();
  if (!saved) await saveIndex(firestore, await again(), again);
}

/** The addresses that Posts hold now, each with its Post: all, or the ones of these stories. */
async function takenSlugs(firestore, slugs) {
  const posts = firestore.collection("cmsPosts");
  const fields = ["slug", "previousSlugs"];
  const docs = slugs
    ? [
        ...(await holders(posts, "slug", "in", slugs, ...fields)),
        ...(await holders(posts, "previousSlugs", "array-contains-any", slugs, ...fields)),
      ]
    : (await posts.select(...fields).get()).docs;
  const taken = new Map();
  for (const doc of docs)
    for (const slug of [doc.data().slug, ...(doc.data().previousSlugs ?? [])]) taken.set(slug, doc.id);
  return taken;
}

/** The files that staff removed from the media library: all, or the ones of these stories. */
async function removedFiles(firestore, assetIds) {
  const inactive = assetIds
    ? (await documents(firestore, "media_assets", assetIds, ["lifecycle"])).filter(
        (doc) => (doc.data().lifecycle ?? "active") !== "active",
      )
    : (await firestore.collection("media_assets").where("lifecycle", "!=", "active").select().get()).docs;
  return new Set(inactive.map((doc) => doc.id));
}

export async function importSpotlightArchive({
  firestore,
  file,
  apply = false,
  extraBylines = null,
  keptPhotos = [],
  gonePlayers = new Set(),
  linkedVideos = new Map(),
  oldFiles = new Map(),
  tables = [],
  only = null,
  changed = false,
  report = async () => {},
}) {
  // Before the stories, so a search that another load writes from here on counts as a change.
  const base = apply && !only ? await searchRevision(firestore) : null;
  const context = await archiveContext({
    firestore,
    file,
    extraBylines,
    keptPhotos,
    gonePlayers,
    linkedVideos,
    oldFiles,
    tables,
    only,
    archive: true,
  });
  const { archived, records: imported, held: posts } = context;
  const ofSource = (documentsById, path) =>
    new Map(
      [...documentsById]
        .filter(([, doc]) => doc.get(`${path}sourceRef.source`) === context.source)
        .map(([id, doc]) => [id, { ...doc.data(), updateTime: doc.updateTime }]),
    );
  // What a load writes shows each change: in the text, a photo, a caption, an author or a link.
  const held = changed ? ofSource(archived, "record.") : null;
  // The import record of a Post has the revision on the old site that the Post comes from.
  const records = changed ? ofSource(imported, "") : null;
  const late = { new: 0, changed: 0, inBoardwalk: 0, notOnOldSite: 0, notLoaded: 0 };
  const name = (action, id, { title, permalink } = {}) => {
    late[action]++;
    return report({ id, action, title, permalink });
  };
  if (held) {
    const inFile = new Set(context.stories.map(({ postId }) => archivePostId(context.source, postId)));
    // Some Posts are older than the archive, which has no copy of their story.
    const known = new Set([...held.keys(), ...[...records.keys()].filter((id) => posts.has(id))]);
    const missing = [...known].filter((id) => !inFile.has(id));
    // Links and topics come from all stories, so an export of some days would change them.
    if (missing.length > known.size / 2)
      throw new ArchiveInputError("The file does not have most of the archive. Use an export of all stories.");
    for (const id of missing) await name("notOnOldSite", id);
  }
  const counts = { archived: 0, alreadyPosts: 0, unclearPosts: 0, review: {}, conversionIssues: {} };
  const writes = [];
  const loaded = [];
  const joined = [];
  const writer = apply ? firestore.bulkWriter() : null;
  for (const story of context.stories) {
    const id = archivePostId(context.source, story.postId);
    const exclusion = importExclusion(story, only);
    // The page would have nothing to show, or not the facts of its candidate. A person decides about it.
    const unfit = ["no-player-or-text", "no-district-or-party"].includes(exclusion);
    if (unfit) {
      counts.review[exclusion] = (counts.review[exclusion] ?? 0) + 1;
      await report({ postId: story.postId, action: "review", reason: exclusion });
    }
    if (exclusion) {
      if (held?.has(id) || (held && posts.has(id))) await name(unfit ? "notLoaded" : "notOnOldSite", id, story);
      continue;
    }
    if (posts.has(id)) {
      // Staff have this story in Boardwalk. A person decides about a change on the old site.
      if (held && records.get(id)?.sourceRevision?.sha256 !== story.revision.sha256)
        await name("inBoardwalk", id, story);
      counts.alreadyPosts++;
      continue;
    }
    const built = archiveStory(story, context);
    if (built.error) {
      counts.review[built.error] = (counts.review[built.error] ?? 0) + 1;
      await report({ postId: story.postId, action: "review", reason: built.error });
      if (held) await name("notLoaded", id, story);
      continue;
    }
    const post = context.inPosts.get(id);
    if (post) {
      // Staff published this story here too, and their Post stays. It gets the old addresses of the story.
      counts.alreadyPosts++;
      joined.push([id, { ...built.story.record, postId: post }]);
      await report({ id, action: "joins-post", post, slug: built.story.slug });
      continue;
    }
    // The story loads, and a person decides which Post is the same story.
    if (context.unclear.has(id)) {
      counts.unclearPosts++;
      await report({ id, action: "unclear-post", posts: context.unclear.get(id), slug: built.story.slug });
    }
    const sha = contentMark(built.story);
    if (held) {
      const { sha256: mark, record, updateTime } = held.get(id) ?? {};
      if (mark === sha) {
        // Readers see no change. A later Edit takes this revision along, so it must be the latest one.
        if (writer && record.sourceRevision.sha256 !== story.revision.sha256)
          writes.push(
            updateSame(
              writer,
              firestore.doc(`${STORIES}/${id}`),
              { "record.sourceRevision": story.revision },
              updateTime,
            ),
          );
        continue;
      }
      await name(held.has(id) ? "changed" : "new", id, story);
    }
    counts.archived++;
    // The number of stories with each kind of content that the converter could not keep as it was.
    for (const code of Object.keys(built.story.record.conversion.issues))
      counts.conversionIssues[code] = (counts.conversionIssues[code] ?? 0) + 1;
    if (writer) {
      const ref = firestore.doc(`${STORIES}/${id}`);
      const written = writer.set(ref, built.story);
      loaded.push({
        id,
        sha,
        written,
        row: indexRow(id, built.story.published),
        slug: built.story.slug,
        assetIds: built.usage.assetIds,
      });
      writes.push(written, writer.set(ref.collection("mediaUsage").doc("published"), built.usage));
    }
  }
  if (writer) {
    // A write that fails before the close must not stop Node as an unhandled rejection.
    const stored = Promise.all(writes);
    stored.catch(() => {});
    await writer.close();
    await stored;
    for (const [id, record] of joined) await claimReplacement(firestore, id, record);
    // Staff can take an address or remove a photo between the plan and the write. From here a new
    // Post sees the archive story and a photo in use cannot be removed, so one read of each finds
    // every such change. A rerun plans the story again.
    const [taken, removed] = await Promise.all([
      takenSlugs(firestore, only && new Set(loaded.map(({ slug }) => slug))),
      removedFiles(firestore, only && loaded.flatMap(({ assetIds }) => assetIds)),
    ]);
    // The search has the stories of earlier runs too.
    const rows = only ? null : new Map([...archived.values()].map(searchRow));
    if (rows) for (const { id, row } of loaded) rows.set(id, row);
    const marks = firestore.bulkWriter();
    const marked = [];
    for (const { id, sha, written, slug, assetIds } of loaded) {
      const reason =
        taken.has(slug) && taken.get(slug) !== id
          ? "address-taken"
          : assetIds.some((assetId) => removed.has(assetId)) && "media-removed";
      if (!reason) {
        // Only a complete story gets its mark, so --changed loads the stories of a stopped run again.
        const { writeTime } = await written;
        marked.push(updateSame(marks, firestore.doc(`${STORIES}/${id}`), { sha256: sha }, writeTime));
        continue;
      }
      await firestore.recursiveDelete(firestore.doc(`${STORIES}/${id}`));
      rows?.delete(id);
      counts.archived--;
      counts.review[reason] = (counts.review[reason] ?? 0) + 1;
      await report({ id, action: "review", reason });
    }
    const complete = Promise.all(marked);
    complete.catch(() => {});
    await marks.close();
    await complete;
    if (rows) await saveIndex(firestore, { base, rows }, () => allRows(firestore));
    else {
      const present = () =>
        rowsWith(
          firestore,
          [...only].map((postId) => archivePostId(context.source, postId)),
        );
      await saveIndex(firestore, await present(), present);
    }
  }
  const summary = {
    phase: apply ? "apply-complete" : "plan-complete",
    ...(held && { late }),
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
        "linked-videos": { type: "string" },
        "old-files": { type: "string" },
        tables: { type: "string" },
        post: { type: "string", multiple: true },
        changed: { type: "boolean", default: false },
        apply: { type: "boolean", default: false },
      },
    });
    if (positionals.length !== 1 || !values.project) {
      throw new ArchiveInputError(
        "Usage: node scripts/import-spotlight-archive.mjs <archive.ndjson> --project <project-id> [--byline-map <file.json>] [--kept-photos <file.json>] [--gone-players <file.json>] [--linked-videos <file.json>] [--old-files <file.json>] [--tables <file.json>] [--post <id>... | --changed] [--apply]",
      );
    }
    if (values.changed && values.post) throw new ArchiveInputError("Use --changed without --post.");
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
      // The ids and titles of the Vimeo videos that play only on vimeo.com.
      linkedVideos: new Map(
        values["linked-videos"] ? Object.entries(JSON.parse(await readFile(values["linked-videos"], "utf8"))) : [],
      ),
      // The files that were lost before WordPress, each with its copy in a web archive or null.
      oldFiles: new Map(
        values["old-files"] ? Object.entries(JSON.parse(await readFile(values["old-files"], "utf8"))) : [],
      ),
      // The small tables that a story shows, each with its old name, a title and CSV text.
      tables: values.tables ? JSON.parse(await readFile(values.tables, "utf8")) : [],
      only: values.post ? new Set(values.post) : null,
      changed: values.changed,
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

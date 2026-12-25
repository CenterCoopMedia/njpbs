#!/usr/bin/env node
// Copy the original files of the NJ Spotlight archive to the media store, each with a record that
// the archive stories use. Preview by default; --apply copies. A rerun continues where it stopped.

import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { readArchiveRows } from "./import-wordpress-archive-posts.mjs";
import { registrationClaim, targetFor, withImportProof } from "./register-wordpress-archive-media.mjs";
import { describeOriginal } from "./stage-wordpress-archive-media.mjs";
import { firebaseOptions, writeArchiveReportRow } from "./stage-wordpress-archive.mjs";
import { ArchiveInputError } from "./lib/wordpress-archive-interchange.mjs";
import { termLabel } from "./lib/wordpress-archive-taxonomy.mjs";
import { assertDevArchiveProject, uploadKeys, uploadPath } from "./lib/wordpress-archive-posts.mjs";
import { readRegularFile } from "./lib/wordpress-archive-staging.mjs";

const require = createRequire(import.meta.url);
const { assertBillingEnabled } = require("../functions/lib/billing-state.js");
const { ARCHIVE_MEDIA } = require("../functions/lib/spotlight-archive-media.js");
const { DEFAULT_MAX_UPLOAD_BYTES } = require("../functions/lib/media-contract.js");
const media = require("../functions/media.js");

/** The cost that was approved for development covers this much. */
export const MAX_TOTAL_BYTES = 50 * 1024 ** 3;
const WORKERS = 6;
const TITLE_MAX = 180;
const TYPES = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
};

/** The same file always gets the same claim, so a rerun accepts an object that it stored before. */
const attemptFor = (hash) => hash.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, "$1-$2-$3-$4-$5");

async function describe(firestore, source, row, bytes, now) {
  const path = uploadPath(row.attachmentUrl);
  const mimeType = TYPES[extname(path).toLowerCase()];
  if (!mimeType) return { reason: "unsupported-type" };
  const entry = {
    postId: row.postId,
    revisionSha256: row.revision.sha256,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    originalName: basename(path),
    mimeType,
    title: (termLabel(row.title) || basename(path)).slice(0, TITLE_MAX),
    caption: termLabel(row.excerpt) || null,
    altText: termLabel(row.meta._wp_attachment_image_alt ?? "") || null,
    credit: termLabel(row.meta.image_credit ?? "") || null,
    license: null,
  };
  const { proof, reason } = await describeOriginal(bytes, entry);
  if (!proof) return { reason };
  const target = withImportProof(targetFor(firestore, source, entry), proof);
  return { claim: { ...registrationClaim(target, proof, now), attemptId: attemptFor(entry.sha256) } };
}

export async function copySpotlightArchiveMedia({
  firestore,
  file,
  originals,
  apply = false,
  getStorage,
  publicOrigin,
  maxTotalBytes = MAX_TOTAL_BYTES,
  report = async () => {},
}) {
  const { source, rows } = await readArchiveRows(file);
  const stored = new Map(
    (await firestore.collection(ARCHIVE_MEDIA).get()).docs.map((doc) => [doc.id, doc.data().record]),
  );
  const library = await firestore.collection("media_assets").where("archiveImport.source", "==", source).get();
  const inLibrary = new Map(library.docs.map((doc) => [doc.id, doc.data()]));
  // WordPress shows the files of a published story, the files that its text names, and files that
  // were uploaded without a story.
  const published = rows.filter(({ kind, sourceStatus }) => kind === "story" && sourceStatus === "publish");
  const shownIds = new Set(
    published.flatMap(({ featuredAttachmentId, html }) => [
      featuredAttachmentId,
      ...[...html.matchAll(/<!--\s*wp:acf\/[^\n]*?"image":(\d+)/g)].map(([, id]) => id),
    ]),
  );
  // An older story can carry `wp-image` numbers of other files, so only the address counts there.
  const shownPaths = new Set(
    published.flatMap(({ html }) =>
      [...html.matchAll(/\/uploads\/(?:sites\/\d+\/)?[^\s"'<>)\\]+/g)].flatMap(([address]) => uploadKeys(address)),
    ),
  );
  const statuses = new Map(rows.filter(({ kind }) => kind === "story").map((row) => [row.postId, row.sourceStatus]));
  const isPublic = ({ postId, attachmentUrl, sourceStatus, parentPostId }) =>
    sourceStatus === "publish" ||
    (sourceStatus === "inherit" &&
      (parentPostId === null ||
        statuses.get(parentPostId) === "publish" ||
        shownIds.has(postId) ||
        shownPaths.has(uploadPath(attachmentUrl))));
  const counts = { copied: 0, alreadyStored: 0, bytes: 0, review: {} };
  for (const { sizeBytes } of stored.values()) counts.bytes += sizeBytes;
  const storage = apply ? await getStorage() : null;

  async function copy(row) {
    const { assetId } = targetFor(firestore, source, { postId: row.postId });
    const path = join(originals, uploadPath(row.attachmentUrl));
    const size = (await stat(path).catch(() => null))?.size;
    const review = (reason) => {
      counts.review[reason] = (counts.review[reason] ?? 0) + 1;
      return report({ postId: row.postId, action: "review", reason });
    };
    if (!isPublic(row)) return review("not-public");
    const own = inLibrary.get(assetId);
    const held = stored.get(assetId) ?? own;
    if (
      // Staff removed this file, or the library has this version of it.
      (own && (own.lifecycle !== "active" || own.archiveImport.revisionSha256 === row.revision.sha256)) ||
      (held && held.sizeBytes === size && held.archiveImport.revisionSha256 === row.revision.sha256)
    ) {
      counts.alreadyStored++;
      return;
    }
    if (size === undefined) return review("missing-original");
    const bytes = await readRegularFile(path, DEFAULT_MAX_UPLOAD_BYTES);
    if (!bytes) return review("empty-or-too-large");
    const now = new Date();
    const { claim, reason } = await describe(firestore, source, row, bytes, now);
    if (reason) return review(reason);
    // The stored original cannot be replaced, and a second one would not count toward the limit.
    if (held && held.contentHash !== claim.contentHash) return review("original-changed");
    const added = held ? 0 : size;
    if (counts.bytes + added > maxTotalBytes) throw new ArchiveInputError("The copy would pass the storage limit.");
    counts.bytes += added;
    if (apply) {
      const { contentHash, finalKey, mimeType } = claim;
      // The store already has a file of the library, so only its record here changes.
      if (!own) {
        await assertBillingEnabled(firestore);
        await media.putOrConfirm({
          storage,
          method: "putFinal",
          key: finalKey,
          body: bytes,
          mimeType,
          metadata: media.objectMetadata(claim),
          expected: claim,
        });
      }
      const nowIso = now.toISOString();
      // The library makes the small copies when "Edit" adds the file.
      const record = media.uploadRecordFromClaim({ contentHash, claim, publicOrigin, nowIso, thumbnailAttempt: true });
      await firestore.doc(`${ARCHIVE_MEDIA}/${assetId}`).set({ record, claim });
    }
    counts.copied++;
  }

  const queue = rows.filter((row) => row.kind === "attachment" && uploadPath(row.attachmentUrl));
  let next = 0;
  let stopped = false;
  const work = async () => {
    while (!stopped && next < queue.length) {
      await copy(queue[next++]).catch((error) => {
        stopped = true;
        throw error;
      });
      if (next % 1000 === 0) await report({ phase: "progress", files: next, ...counts });
    }
  };
  const results = await Promise.allSettled(Array.from({ length: WORKERS }, work));
  await report({ phase: stopped ? "stopped" : apply ? "apply-complete" : "plan-complete", ...counts });
  const failed = results.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
  return counts;
}

async function main() {
  let app;
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { project: { type: "string" }, apply: { type: "boolean", default: false } },
    });
    if (positionals.length !== 2 || !values.project) {
      throw new ArchiveInputError(
        "Usage: node scripts/copy-spotlight-archive-media.mjs <archive.ndjson> <uploads-dir> --project <project-id> [--apply]",
      );
    }
    assertDevArchiveProject(values.project);
    const publicOrigin = process.env.CMS_MEDIA_PUBLIC_ORIGIN;
    if (values.apply && !publicOrigin) throw new ArchiveInputError("Set the media origin for the development project.");
    app = initializeApp(await firebaseOptions(values.project), "spotlight-archive-media");
    await copySpotlightArchiveMedia({
      firestore: getFirestore(app),
      file: positionals[0],
      originals: positionals[1],
      apply: values.apply,
      getStorage: () => media.createDefaultStorage(),
      publicOrigin,
      report: writeArchiveReportRow,
    });
  } catch (error) {
    console.error(error instanceof ArchiveInputError ? error.message : `Archive media copy stopped: ${error.message}`);
    process.exitCode = 1;
  } finally {
    if (app) await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

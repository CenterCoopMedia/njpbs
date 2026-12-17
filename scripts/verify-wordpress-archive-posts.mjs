#!/usr/bin/env node
// Verify imported Boardwalk archive Posts against a WordPress interchange file:
// checks corpus counts, stored permalinks, mapped categories/tags (#1402), and a
// random sample field comparison (#1399). Read-only; dev project or emulator only.

import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { firebaseOptions, writeArchiveReportRow } from "./stage-wordpress-archive.mjs";
import { ArchiveInputError } from "./lib/wordpress-archive-interchange.mjs";
import { mapArchiveTaxonomy, storyTermMapper } from "./lib/wordpress-archive-taxonomy.mjs";
import {
  archivePostId,
  assertDevArchiveProject,
  bylineNames,
  importExclusion,
} from "./lib/wordpress-archive-posts.mjs";
import { checkCorpusPost, compareSampledPost, sampleIndices } from "./lib/wordpress-archive-posts-verify.mjs";
import { loadBylineMap, loadRegisteredArchiveMedia, readArchiveRows } from "./import-wordpress-archive-posts.mjs";

const RECORDS = "wordpressArchivePosts";
const FETCH_BATCH = 100;
const DEFAULT_SAMPLE_SIZE = 100;

const increment = (counts, key) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

function parseUintOption(raw, name, fallback) {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new ArchiveInputError(`--${name} must be a non-negative integer.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > 0xffffffff) {
    throw new ArchiveInputError(`--${name} is out of range.`);
  }
  return value;
}

/** Verify all eligible imported Posts and run a random field-by-field sample comparison. */
export async function verifyArchivePosts({
  firestore,
  file,
  extraBylines = null,
  sampleSize = DEFAULT_SAMPLE_SIZE,
  seed = randomBytes(4).readUInt32BE(0),
  report = async () => {},
}) {
  const { source, rows } = await readArchiveRows(file);
  const stories = rows.filter((row) => row.kind === "story");
  const attachments = rows.filter((row) => row.kind === "attachment");
  const terms = storyTermMapper(mapArchiveTaxonomy(stories));
  const names = bylineNames(rows, extraBylines);
  const { mediaByUrl } = await loadRegisteredArchiveMedia(firestore, source, attachments);

  const storyCounts = {};
  const excludedCounts = {};
  const eligible = [];
  const seenByPostId = new Map();
  const duplicates = { sameRevision: 0, revisionConflict: 0 };

  for (const story of stories) {
    increment(storyCounts, `${story.postType}|${story.sourceStatus}`);
    const exclusion = importExclusion(story);
    if (exclusion) {
      increment(excludedCounts, exclusion);
      continue;
    }
    const prior = seenByPostId.get(story.postId);
    if (prior) {
      if (prior.revision.sha256 === story.revision.sha256) duplicates.sameRevision++;
      else duplicates.revisionConflict++;
      continue;
    }
    seenByPostId.set(story.postId, story);
    eligible.push(story);
  }

  const sampledSet = new Set(sampleIndices(eligible.length, sampleSize, seed));
  const corpus = {
    checked: 0,
    matched: 0,
    mismatched: 0,
    reasons: {},
    taxonomyMatched: 0,
    permalinksMatched: 0,
    statuses: {},
  };
  const sample = {
    requested: sampleSize,
    checked: 0,
    matched: 0,
    mismatched: 0,
    slugChanged: 0,
    mismatchFields: {},
    sourceTextComparison: {},
    conversionIssues: {},
  };

  for (let offset = 0; offset < eligible.length; offset += FETCH_BATCH) {
    const batch = eligible.slice(offset, offset + FETCH_BATCH);
    const refs = [];
    for (const story of batch) {
      const id = archivePostId(source, story.postId);
      refs.push(firestore.collection("cmsPosts").doc(id), firestore.collection(RECORDS).doc(id));
    }
    const snapshots = refs.length ? await firestore.getAll(...refs) : [];
    for (let index = 0; index < batch.length; index++) {
      const story = batch[index];
      const globalIndex = offset + index;
      const id = archivePostId(source, story.postId);
      const postSnap = snapshots[index * 2];
      const recordSnap = snapshots[index * 2 + 1];
      const post = postSnap.exists ? postSnap.data() : null;
      const record = recordSnap.exists ? recordSnap.data() : null;

      corpus.checked++;
      if (post?.status) increment(corpus.statuses, post.status);
      const check = checkCorpusPost(story, post, record, terms);
      if (check.taxonomyOk) corpus.taxonomyMatched++;
      if (check.permalinkOk) corpus.permalinksMatched++;
      if (check.ok) {
        corpus.matched++;
      } else {
        corpus.mismatched++;
        for (const reason of check.reasons) increment(corpus.reasons, reason);
        await report({ phase: "mismatch", postId: story.postId, id, reasons: check.reasons });
      }

      if (sampledSet.has(globalIndex)) {
        const result = compareSampledPost(story, post, record, { source, terms, names, mediaByUrl });
        sample.checked++;
        if (result.ok) sample.matched++;
        else sample.mismatched++;
        if (result.slugChanged) sample.slugChanged++;
        for (const field of result.mismatches) increment(sample.mismatchFields, field);
        increment(sample.sourceTextComparison, result.sourceTextComparison);
        for (const issue of result.conversionIssues) increment(sample.conversionIssues, issue);
        await report({
          phase: "sample",
          postId: story.postId,
          id,
          ...result,
        });
      }
    }
  }

  const excludedTotal = Object.values(excludedCounts).reduce((sum, n) => sum + n, 0);
  const accounted = eligible.length + duplicates.sameRevision + duplicates.revisionConflict + excludedTotal;
  const balanced = accounted === stories.length;
  const ok = balanced && duplicates.revisionConflict === 0 && corpus.mismatched === 0 && sample.mismatched === 0;

  const summary = {
    phase: "verify-complete",
    source,
    seed,
    stories: storyCounts,
    excluded: excludedCounts,
    duplicates,
    corpus,
    sample,
    totals: {
      stories: stories.length,
      eligible: eligible.length,
      excluded: excludedTotal,
      balanced,
    },
    ok,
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
        sample: { type: "string" },
        seed: { type: "string" },
      },
    });
    if (positionals.length !== 1 || !values.project) {
      throw new ArchiveInputError(
        "Usage: node scripts/verify-wordpress-archive-posts.mjs <archive.ndjson> --project <project-id> [--byline-map <file.json>] [--sample <n>] [--seed <n>]",
      );
    }
    assertDevArchiveProject(values.project);
    const sampleSize = parseUintOption(values.sample, "sample", DEFAULT_SAMPLE_SIZE);
    const seed = parseUintOption(values.seed, "seed", randomBytes(4).readUInt32BE(0));
    const extraBylines = values["byline-map"] ? await loadBylineMap(values["byline-map"]) : null;
    app = initializeApp(await firebaseOptions(values.project), "wordpress-archive-posts-verify");
    const summary = await verifyArchivePosts({
      firestore: getFirestore(app),
      file: positionals[0],
      extraBylines,
      sampleSize,
      seed,
      report: writeArchiveReportRow,
    });
    if (!summary.ok) process.exitCode = 1;
  } catch (error) {
    console.error(
      error instanceof ArchiveInputError ? error.message : "Archive verification stopped before completing all checks.",
    );
    process.exitCode = 1;
  } finally {
    if (app) await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

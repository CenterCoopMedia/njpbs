#!/usr/bin/env node
// Brings functions/lib/video-transcript-names.js to the transcripts that are older than it:
//   1. The list gets the speaker names that staff typed before the list existed. A row that exists stays.
//   2. Each finished free transcript that nobody reviewed gets its known names, so it shows the marks too.
//   3. With --check-names, the worker hears the names of that many of these transcripts again when it has nothing else to
//      do: see functions/lib/video-transcript-name-check.js. The newest go first. Each run adds the next ones.
// A second run changes only what the first one could not reach. Delete this script after its production run.
//
//   node scripts/collect-transcript-names.mjs --project <id> < service-account.json           counts only
//   node scripts/collect-transcript-names.mjs --project <id> --apply < service-account.json   writes the list
//   node scripts/collect-transcript-names.mjs --project <id> --check-names 3 < service-account.json   0 only counts
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const require = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp, cert, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const {
  NAMES,
  NAME_CHECKS,
  knownNamesFor,
  newestRows,
  queueNameCheck,
  taughtNames,
} = require("./lib/video-transcript-names");

const PROJECTS = ["njpbs-site", "njpbs-site-dev"];

export async function collectNames({ firestore, apply = false }) {
  const jobs = await firestore
    .collection("mediaSourceTranscriptJobs")
    .where("editRevision", ">", 0)
    .select("assetId", "speakerNames", "editedAt")
    .get();
  const latest = new Map();
  for (const job of jobs.docs.map((row) => row.data())) {
    const { speakers } = taughtNames({ before: [], after: [], speakerNames: job.speakerNames });
    const at = Date.parse(job.editedAt) || 0;
    if (!(latest.get(job.assetId)?.at >= at)) latest.set(job.assetId, { speakers, at });
  }
  // Staff can clear the names again. Then the newest save has none.
  for (const [id, { speakers }] of latest) if (!speakers.length) latest.delete(id);
  const refs = [...latest.keys()].map((id) => firestore.collection("mediaSourceAssets").doc(id));
  const assets = refs.length ? await firestore.getAll(...refs, { fieldMask: ["tags"] }) : [];
  const rows = Object.fromEntries(
    assets
      .filter((asset) => asset.exists)
      .map((asset) => [asset.id, { ...latest.get(asset.id), names: [], removed: [], tags: asset.data().tags ?? [] }]),
  );
  const added = await firestore.runTransaction(async (tx) => {
    const ref = firestore.doc(NAMES);
    const videos = (await tx.get(ref)).data()?.videos ?? {};
    if (apply) tx.set(ref, { videos: newestRows({ ...rows, ...videos }) });
    return Object.keys(rows).filter((id) => !videos[id]).length;
  });
  return { transcripts: jobs.size, videos: Object.keys(rows).length, added, apply };
}

export async function nameOlderTranscripts({ firestore, apply = false }) {
  const jobs = await firestore
    .collection("mediaSourceTranscriptJobs")
    .where("provider", "==", "local")
    .where("phase", "==", "ready")
    .select("assetId", "knownNames", "reviewedRevision", "editRevision")
    .get();
  const older = jobs.docs.filter((row) => {
    const { knownNames, reviewedRevision, editRevision } = row.data();
    return !knownNames && reviewedRevision !== (editRevision ?? 0);
  });
  let withNames = 0;
  let skipped = 0;
  for (let index = 0; apply && index < older.length; index += 10) {
    await Promise.all(
      older.slice(index, index + 10).map(async (row) => {
        let failed = false;
        const knownNames = await knownNamesFor({ firestore, job: row.data(), log: { warn: () => (failed = true) } });
        // A part of the names would look complete. The next run takes this transcript again.
        if (failed) return void skipped++;
        await row.ref.update({ knownNames });
        if (knownNames.length) withNames++;
      }),
    );
  }
  return { finished: jobs.size, older: older.length, ...(apply ? { withNames, skipped } : {}), apply };
}

export async function checkOlderNames({ firestore, count }) {
  const fields = ["knownNames", "reviewedRevision", "editRevision", "createdAt", "totalSegments", "durationSeconds"];
  const jobs = await firestore
    .collection("mediaSourceTranscriptJobs")
    .where("provider", "==", "local")
    .where("phase", "==", "ready")
    .select(...fields)
    .get();
  const checks = new Set((await firestore.collection(NAME_CHECKS).select().get()).docs.map((row) => row.id));
  // The time of the transcript decides the order, so a new one always goes before all of these.
  const open = jobs.docs
    .map((row) => ({ ...row.data(), id: row.id, at: Date.parse(row.data().createdAt) || 0 }))
    .filter((job) => job.knownNames?.length && job.totalSegments > 0 && !checks.has(job.id))
    .filter((job) => job.reviewedRevision !== (job.editRevision ?? 0))
    .sort((a, b) => b.at - a.at);
  const batch = firestore.batch();
  for (const job of open.slice(0, count)) queueNameCheck(batch, firestore, job, job.at);
  await batch.commit();
  const total = (rows) => ({
    transcripts: rows.length,
    hours: Math.round(rows.reduce((sum, job) => sum + (job.durationSeconds ?? 0), 0) / 360) / 10,
  });
  return { added: total(open.slice(0, count)), left: total(open.slice(count)) };
}

async function main() {
  const [flag, project, action, number, ...rest] = process.argv.slice(2);
  const count = action === "--check-names" && /^\d{1,3}$/.test(number ?? "") ? Math.min(Number(number), 500) : null;
  const known = count !== null || ([undefined, "--apply"].includes(action) && number === undefined);
  const valid = flag === "--project" && PROJECTS.includes(project) && known;
  if (!valid || rest.length)
    throw Object.assign(new Error("Use --project <id> with nothing else, --apply or --check-names <0 to 500>"), {
      refusal: true,
    });
  const credential = JSON.parse(readFileSync(0, "utf8"));
  if (credential.project_id !== project)
    throw Object.assign(new Error("The credential is for another project"), { refusal: true });
  const app = initializeApp({ credential: cert(credential), projectId: project }, "transcript-names");
  try {
    const args = { firestore: getFirestore(app), apply: action === "--apply" };
    if (count !== null) return console.log(JSON.stringify(await checkOlderNames({ firestore: args.firestore, count })));
    console.log(JSON.stringify({ list: await collectNames(args), transcripts: await nameOlderTranscripts(args) }));
  } finally {
    await deleteApp(app);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // Class and code only: the message of a credential error can quote the credential.
    const reason = [error.constructor.name, error.code].filter((part) => part !== undefined).join(" ");
    console.error(error.refusal ? error.message : `The names command failed: ${reason}`);
    process.exitCode = 1;
  });
}

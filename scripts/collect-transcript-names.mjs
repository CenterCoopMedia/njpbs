#!/usr/bin/env node
// Fills the names list of functions/lib/video-transcript-names.js once with the speaker names that staff typed before
// the list existed. A video that already has a row keeps it. Delete this script after its production run.
//
//   node scripts/collect-transcript-names.mjs --project <id> < service-account.json           counts only
//   node scripts/collect-transcript-names.mjs --project <id> --apply < service-account.json   writes the list
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const require = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp, cert, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { NAMES, newestRows, taughtNames } = require("./lib/video-transcript-names");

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
    if (speakers.length && !(latest.get(job.assetId)?.at >= at)) latest.set(job.assetId, { speakers, at });
  }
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

async function main() {
  const [flag, project, action, ...rest] = process.argv.slice(2);
  const valid = flag === "--project" && PROJECTS.includes(project) && [undefined, "--apply"].includes(action);
  if (!valid || rest.length)
    throw Object.assign(new Error("Use --project <id> with nothing else or --apply"), { refusal: true });
  const credential = JSON.parse(readFileSync(0, "utf8"));
  if (credential.project_id !== project)
    throw Object.assign(new Error("The credential is for another project"), { refusal: true });
  const app = initializeApp({ credential: cert(credential), projectId: project }, "transcript-names");
  try {
    console.log(JSON.stringify(await collectNames({ firestore: getFirestore(app), apply: action === "--apply" })));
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

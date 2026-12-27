#!/usr/bin/env node
// Marks the library videos that have no transcript request as waiting for an automatic draft, and turns the
// draft queue on or off, or sets how many drafts are open at the same time.
// functions/lib/video-transcript-drafts.js explains the queue.
//
//   node scripts/queue-transcript-drafts.mjs --project <id> < service-account.json             counts only
//   node scripts/queue-transcript-drafts.mjs --project <id> --apply < service-account.json     marks the videos
//   node scripts/queue-transcript-drafts.mjs --project <id> --switch on|off < service-account.json
//   node scripts/queue-transcript-drafts.mjs --project <id> --at-once 1..5 < service-account.json
//
// A second --apply changes nothing for a video that already waits.
// While the queue is on, --apply also starts the first drafts.
// At most 5 at once: the server prepares the audio of 5 open requests at a time.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const require = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp, cert, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const {
  DRAFT_QUEUE,
  DRAFT_SWITCH,
  countsAsRequest,
  draftInput,
  waitingRecord,
} = require("./lib/video-transcript-drafts");

const PROJECTS = ["njpbs-site", "njpbs-site-dev"];
const refusal = (message) => Object.assign(new Error(message), { refusal: true });

export function argumentsFor(args) {
  const [flag, project, action, value, ...rest] = args;
  const valid =
    flag === "--project" &&
    PROJECTS.includes(project) &&
    !rest.length &&
    (action === undefined ||
      (action === "--apply" && value === undefined) ||
      (action === "--switch" && ["on", "off"].includes(value)) ||
      (action === "--at-once" && /^[1-5]$/.test(value)));
  if (!valid) throw refusal("Use --project <id> with nothing else, --apply, --switch on|off, or --at-once 1..5");
  const settings = { "--switch": { enabled: value === "on" }, "--at-once": { atOnce: Number(value) } }[action];
  return { project, apply: action === "--apply", ...(settings ? { settings } : {}) };
}

export async function markWaiting({ firestore, source, apply = false }) {
  const [videos, jobs, queue] = await Promise.all([
    firestore.collection("mediaSourceAssets").where("sourceId", "==", source.id).get(),
    firestore
      .collection("mediaSourceTranscriptJobs")
      .select("assetId", "sourceObjectKey", "sourceObjectVersionId", "automatic", "phase", "input")
      .get(),
    firestore.collection(DRAFT_QUEUE).select().get(),
  ]);
  const file = (id, key, version) => JSON.stringify([id, key, version]);
  const requests = Map.groupBy(
    jobs.docs.map((row) => row.data()),
    (job) => file(job.assetId, job.sourceObjectKey, job.sourceObjectVersionId),
  );
  const waiting = new Set(queue.docs.map((row) => row.id));
  const counts = { videos: videos.size, cannotHaveDraft: 0, hasRequest: 0, alreadyWaiting: 0, toMark: 0, hours: 0 };
  const writer = apply ? firestore.bulkWriter() : null;
  let seconds = 0;
  for (const snapshot of videos.docs) {
    const found = draftInput(snapshot, source);
    if (!found) counts.cannotHaveDraft++;
    else if (
      requests
        .get(file(found.asset.id, found.asset.objectKey, found.asset.objectVersionId))
        ?.some((job) => countsAsRequest(job, found.input))
    )
      counts.hasRequest++;
    else if (waiting.has(snapshot.id)) counts.alreadyWaiting++;
    else {
      counts.toMark++;
      seconds += found.input.durationSeconds;
      writer?.set(firestore.collection(DRAFT_QUEUE).doc(snapshot.id), waitingRecord(snapshot));
    }
  }
  await writer?.close();
  if (counts.toMark && apply) {
    // A write of the switch starts the next drafts. Without it the queue waits for the next upload or transcript.
    const found = await firestore.doc(DRAFT_SWITCH).get();
    if (found.exists) await found.ref.update({ markedAt: new Date().toISOString() });
  }
  counts.hours = Math.round(seconds / 360) / 10;
  return { ...counts, apply };
}

async function main() {
  const { project, apply, settings } = argumentsFor(process.argv.slice(2));
  const credential = JSON.parse(readFileSync(0, "utf8"));
  if (credential.project_id !== project) throw refusal("The credential is for another project");
  // The Functions modules above already hold the default app.
  const app = initializeApp({ credential: cert(credential), projectId: project }, "transcript-drafts");
  try {
    const firestore = getFirestore(app);
    if (settings) {
      await firestore.doc(DRAFT_SWITCH).set(settings, { merge: true });
      console.log(JSON.stringify({ switch: (await firestore.doc(DRAFT_SWITCH).get()).data() }));
      return;
    }
    // A source that takes uploads has no key prefix (lib/media-sources.js).
    const source = { id: "video-library", prefix: "" };
    console.log(JSON.stringify(await markWaiting({ firestore, source, apply })));
  } finally {
    await deleteApp(app);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // Class and code only: the message of a credential error can quote the credential.
    const reason = [error.constructor.name, error.code].filter((part) => part !== undefined).join(" ");
    console.error(error.refusal ? error.message : `The draft queue command failed: ${reason}`);
    process.exitCode = 1;
  });
}

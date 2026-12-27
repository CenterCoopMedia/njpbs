#!/usr/bin/env node
// Marks the library videos that have no transcript request as waiting for an automatic draft, and turns the
// draft queue on or off, or sets how many drafts are open at the same time.
// functions/lib/video-transcript-drafts.js explains the queue.
//
//   node scripts/queue-transcript-drafts.mjs --project <id> < service-account.json             counts only
//   node scripts/queue-transcript-drafts.mjs --project <id> --apply < service-account.json     marks the videos
//   node scripts/queue-transcript-drafts.mjs --project <id> --switch on|off < service-account.json
//   node scripts/queue-transcript-drafts.mjs --project <id> --at-once 1..5 < service-account.json
//   node scripts/queue-transcript-drafts.mjs --project <id> --again-before <time> < service-account.json   counts only
//   node scripts/queue-transcript-drafts.mjs --project <id> --again-before <time> --apply < service-account.json
//
// --again-before marks the drafts from before that time for a new run, when nobody edited, reviewed, approved, aligned
// or commented on them: see functions/lib/video-transcript-rerun.js. Give the time when the last worker got its update.
// A second run leaves out the drafts that wait, run or have a new draft. It takes a draft again whose new run failed.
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
  againRecord,
  countsAsRequest,
  draftInput,
  waitingRecord,
} = require("./lib/video-transcript-drafts");
const { isUntouched, readReplaceable } = require("./lib/video-transcript-rerun");

const PROJECTS = ["njpbs-site", "njpbs-site-dev"];
const refusal = (message) => Object.assign(new Error(message), { refusal: true });

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;

export function argumentsFor(args, now = Date.now()) {
  const [flag, project, action, value, last, ...rest] = args;
  const again = action === "--again-before" && TIME.test(value ?? "") && Date.parse(value) <= now;
  const valid =
    flag === "--project" &&
    PROJECTS.includes(project) &&
    !rest.length &&
    (last === undefined || (again && last === "--apply")) &&
    (again ||
      action === undefined ||
      (action === "--apply" && value === undefined) ||
      (action === "--switch" && ["on", "off"].includes(value)) ||
      (action === "--at-once" && /^[1-5]$/.test(value)));
  if (!valid)
    throw refusal(
      "Use --project <id> with nothing else, --apply, --again-before <past time with its zone> [--apply], --switch on|off, or --at-once 1..5",
    );
  if (again) return { project, before: Date.parse(value), apply: last === "--apply" };
  const settings = { "--switch": { enabled: value === "on" }, "--at-once": { atOnce: Number(value) } }[action];
  return { project, apply: action === "--apply", ...(settings ? { settings } : {}) };
}

/** Starts the next drafts. Without this write the queue waits for the next upload or transcript. */
async function wakeQueue(firestore) {
  const found = await firestore.doc(DRAFT_SWITCH).get();
  if (found.exists) await found.ref.update({ markedAt: new Date().toISOString() });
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
  if (counts.toMark && apply) await wakeQueue(firestore);
  counts.hours = Math.round(seconds / 360) / 10;
  return { ...counts, apply };
}

export async function markAgain({ firestore, source, before, apply = false, now = Date.now() }) {
  const jobs = firestore.collection("mediaSourceTranscriptJobs");
  const [ready, open, queue] = await Promise.all([
    jobs.where("provider", "==", "local").where("phase", "==", "ready").get(),
    jobs.where("active", "==", true).select("assetId").get(),
    firestore.collection(DRAFT_QUEUE).select().get(),
  ]);
  const taken = new Set([...queue.docs.map((row) => row.id), ...open.docs.map((row) => row.data().assetId)]);
  const drafts = ready.docs.map((row) => row.data()).filter((job) => job.automatic);
  const counts = {
    drafts: drafts.length,
    newer: 0,
    touched: 0,
    waitingOrRunning: 0,
    videoChanged: 0,
    toMark: 0,
    hours: 0,
  };
  let seconds = 0;
  for (const job of drafts) {
    if (!(Date.parse(job.completedAt) < before)) counts.newer++;
    else if (!isUntouched(job, now)) counts.touched++;
    else if (taken.has(job.assetId)) counts.waitingOrRunning++;
    else {
      const found = draftInput(await firestore.collection("mediaSourceAssets").doc(job.assetId).get(), source);
      const sameFile =
        found?.asset.objectKey === job.sourceObjectKey && found.asset.objectVersionId === job.sourceObjectVersionId;
      if (!sameFile) counts.videoChanged++;
      else if (!(await readReplaceable((ref) => ref.get(), { firestore, id: job.id, asset: found.asset, now })))
        counts.touched++;
      else {
        // Two old drafts of one video share its place in the queue.
        taken.add(job.assetId);
        counts.toMark++;
        seconds += found.input.durationSeconds;
        // A new viewing copy can put the video in the queue at the same time. That draft goes first.
        if (apply)
          await firestore
            .collection(DRAFT_QUEUE)
            .doc(job.assetId)
            .create(againRecord(job))
            .catch((error) => {
              if (error.code !== 6) throw error;
            });
      }
    }
  }
  if (counts.toMark && apply) await wakeQueue(firestore);
  counts.hours = Math.round(seconds / 360) / 10;
  return { ...counts, apply };
}

async function main() {
  const { project, apply, settings, before } = argumentsFor(process.argv.slice(2));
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
    const counts = before
      ? await markAgain({ firestore, source, before, apply })
      : await markWaiting({ firestore, source, apply });
    console.log(JSON.stringify(counts));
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

#!/usr/bin/env node
// Marks the videos whose search text has no stored vectors for the present search model. onVideoSearchShardWrite then
// encodes them, four videos at a time. Until that is done, the browser encodes them, as before.
//
//   node scripts/queue-video-vectors.mjs --project <id> < service-account.json             counts only
//   node scripts/queue-video-vectors.mjs --project <id> --apply < service-account.json     marks the videos
//
// Run it once for the first fill and after a change of the search model. A second run marks only the videos that still
// have no vectors, so it also starts the ones again whose retries ended. It never changes the text of a video.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const require = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp, cert, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { SEARCH_SHARDS } = require("./lib/video-search-outbox");
const { MODEL_REVISION } = require("./lib/video-encoder");

const PROJECTS = ["njpbs-site", "njpbs-site-dev"];
const refusal = (message) => Object.assign(new Error(message), { refusal: true });

export function argumentsFor([flag, project, action, ...rest]) {
  if (
    flag !== "--project" ||
    !PROJECTS.includes(project) ||
    rest.length ||
    (action !== undefined && action !== "--apply")
  )
    throw refusal("Use --project <id> with nothing else or with --apply");
  return { project, apply: action === "--apply" };
}

export async function markVectors({ firestore, apply = false }) {
  const { docs } = await firestore.collection(SEARCH_SHARDS).where("sourceId", "==", "video-library").get();
  const counts = { videos: docs.length, noText: 0, ready: 0, toMark: 0, changedMeanwhile: 0 };
  const writer = apply ? firestore.bulkWriter() : null;
  const writes = [];
  for (const row of docs) {
    const shard = row.data();
    // A pending shard gets its vectors when its text is ready.
    if (shard.pending || !shard.digest) counts.noText++;
    else if (shard.vectors?.model === MODEL_REVISION) counts.ready++;
    else {
      counts.toMark++;
      // The time makes the mark a change, so it starts the Function also when an older mark is still there.
      const write = writer?.update(
        row.ref,
        { vectorsPending: new Date().toISOString() },
        { lastUpdateTime: row.updateTime },
      );
      if (write)
        writes.push(
          write.catch((error) => {
            // The video changed after the read. Its new shard has its own mark.
            if (![5, 9].includes(error.code)) throw error;
            counts.changedMeanwhile++;
          }),
        );
    }
  }
  // One failed write must not stop the others, so the failure waits until all are done.
  const settled = Promise.allSettled(writes);
  await writer?.close();
  const failed = (await settled).find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
  return { ...counts, apply };
}

async function main() {
  const { project, apply } = argumentsFor(process.argv.slice(2));
  const account = JSON.parse(readFileSync(0, "utf8"));
  if (account.project_id !== project) throw refusal("The service account is for another project");
  const app = initializeApp({ credential: cert(account), projectId: project }, "queue-video-vectors");
  try {
    console.log(JSON.stringify(await markVectors({ firestore: getFirestore(app), apply })));
  } finally {
    await deleteApp(app);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // Class and code only: the message of a credential error can quote the credential.
    const reason = [error.constructor.name, error.code].filter((part) => part !== undefined).join(" ");
    console.error(error.refusal ? error.message : `The vectors command failed: ${reason}`);
    process.exitCode = 1;
  });
}

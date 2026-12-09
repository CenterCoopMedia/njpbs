// Seed jobs that were implicit before the due query. Remove this script and
// its deploy step after the first release that completes it in both environments.
import { cert, deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import thumbnailQueue from "../functions/lib/media-thumbnail-queue.js";
import { cmsTarget } from "./lib/cms-target.mjs";
import { faultKind } from "./lib/provider-call.mjs";

const { ensureThumbnailJob, jobRef } = thumbnailQueue;
const PAGE_SIZE = 100;

export async function queueLegacyThumbnailRetries(firestore) {
  const retryable = firestore
    .collection("media_assets")
    .where("thumbnailStatus", "==", "retryable")
    .where("lifecycle", "==", "active")
    .where("kind", "==", "image");
  let query = retryable.limit(PAGE_SIZE);
  let queued = 0;
  for (;;) {
    const page = await query.get();
    for (const document of page.docs) {
      const added = await firestore.runTransaction(async (transaction) => {
        const asset = (await transaction.get(document.ref)).data();
        return ensureThumbnailJob(transaction, jobRef(firestore, document.id), asset);
      });
      queued += Number(added);
    }
    if (page.size < PAGE_SIZE) return { queued };
    query = retryable.startAfter(page.docs.at(-1)).limit(PAGE_SIZE);
  }
}

async function main() {
  const projectId = cmsTarget().projectId;
  const credential = JSON.parse(readFileSync(0, "utf8"));
  if (credential.project_id !== projectId) throw new Error("Wrong Firebase project");
  const app = initializeApp({ credential: cert(credential), projectId });
  try {
    console.log(JSON.stringify(await queueLegacyThumbnailRetries(getFirestore(app))));
  } finally {
    await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`Thumbnail job backfill failed: ${faultKind(error)}`);
    process.exitCode = 1;
  });
}

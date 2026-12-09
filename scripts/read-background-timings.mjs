#!/usr/bin/env node
// Read-only report of how long recent publishes took to reach public lists, feed and search.
// Usage, with a Firestore reader credential for the target project on descriptor 3:
//   node scripts/read-background-timings.mjs [count] 3< <(<print the credential JSON>)
// Prints one line per recent background preparation (accept time, wait, stage seconds) and one
// line per background family (last verified time and file count). Nothing is written.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const count = Number(process.argv[2] ?? 10);
if (!Number.isSafeInteger(count) || count < 1 || count > 100)
  throw new Error("Usage: read-background-timings.mjs [1-100]");
const credential = JSON.parse(readFileSync(3, "utf8"));
initializeApp({ credential: cert(credential), projectId: credential.project_id });
const db = getFirestore();
const millis = (value) => value?.toMillis?.() ?? (typeof value === "number" ? value : null);
const iso = (value) => (millis(value) ? new Date(millis(value)).toISOString() : null);
const seconds = (from, to) => (millis(from) && millis(to) ? Math.round((millis(to) - millis(from)) / 1000) : null);

const preparations = (await db.collectionGroup("backgroundPreparation").get()).docs
  .sort((a, b) => (millis(b.data().progressAt) ?? 0) - (millis(a.data().progressAt) ?? 0))
  .slice(0, count);
for (const doc of preparations) {
  const data = doc.data();
  const queue = (await doc.ref.parent.parent.get()).data() ?? {};
  const accepted = queue.createdAt ?? queue.triggeredAt;
  console.log(
    JSON.stringify({
      queue: doc.ref.parent.parent.id.slice(0, 6),
      status: data.status,
      accepted: iso(accepted),
      waitS: seconds(accepted, data.reservation?.cutoffAt),
      acceptedToPreparedS: seconds(accepted, data.progressAt),
      stageS: Object.fromEntries(
        Object.entries(data.timings ?? {}).map(([stage, ms]) => [stage, Math.round(ms / 100) / 10]),
      ),
    }),
  );
}
for (const doc of (await db.collection("cmsBackgroundOutputs").get()).docs) {
  const state = doc.data();
  const receipt = state.receipt ?? state.lastGood?.receipt;
  console.log(
    JSON.stringify({
      family: doc.id,
      status: state.status,
      verifiedAt: iso(receipt?.verifiedAt),
      files: receipt?.fileManifest?.count ?? receipt?.manifest?.length ?? null,
    }),
  );
}

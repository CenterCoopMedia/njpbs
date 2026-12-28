#!/usr/bin/env node
// Puts the names with two signs into the automatic drafts that exist already.
// functions/lib/video-transcript-sure-names.js has the rule. A new draft gets its names without this command.
//
//   node scripts/correct-transcript-names.mjs --project <id> < service-account.json            counts only
//   node scripts/correct-transcript-names.mjs --project <id> --apply < service-account.json    corrects the drafts
//
// The counts need the database only. --apply marks each draft, and the function onTranscriptNameCheckWrite corrects it,
// because only Functions can write the text. It hears no video again. Run the counts again after a few minutes:
// `draftsToCorrect` is 0 when all is done. A draft that a person touched, or that waits for its second run, stays as it is.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const require = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp, cert, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { NAME_CHECKS } = require("./lib/video-transcript-names");
const { readSureNames } = require("./lib/video-transcript-sure-names");

const PROJECTS = ["njpbs-site", "njpbs-site-dev"];
const refusal = (message) => Object.assign(new Error(message), { refusal: true });

export function argumentsFor([flag, project, action, ...rest]) {
  const valid = flag === "--project" && PROJECTS.includes(project) && [undefined, "--apply"].includes(action);
  if (!valid || rest.length) throw refusal("Use --project <id> with nothing else, or with --apply");
  return { project, apply: action === "--apply" };
}

export async function correctDrafts({ firestore, apply = false, now = Date.now() }) {
  const ready = await firestore
    .collection("mediaSourceTranscriptJobs")
    .where("provider", "==", "local")
    .where("phase", "==", "ready")
    .select("automatic", "closeNames", "heardNames")
    .get();
  const suggestions = (job) => (job.closeNames?.length ?? 0) + (job.heardNames?.length ?? 0);
  const drafts = ready.docs.filter((row) => row.data().automatic && suggestions(row.data()));
  const counts = { draftsWithNames: drafts.length, waiting: 0, draftsToCorrect: 0, names: 0, toCorrect: 0, toLeave: 0 };
  for (const { id, ...row } of drafts.map((draft) => ({ id: draft.id, count: suggestions(draft.data()) }))) {
    const check = firestore.collection(NAME_CHECKS).doc(id);
    const isWaiting = (await check.get()).data()?.active === true;
    const found = isWaiting ? null : await readSureNames((ref) => ref.get(), { firestore, id });
    const sure = found?.names.sure.length ?? 0;
    counts.names += row.count;
    counts.toCorrect += sure;
    counts.toLeave += row.count - sure;
    if (isWaiting) counts.waiting++;
    if (!sure) continue;
    counts.draftsToCorrect++;
    if (apply) await check.set({ transcriptId: id, active: false, correctAt: now }, { merge: true });
  }
  return { ...counts, apply };
}

async function main() {
  const { project, apply } = argumentsFor(process.argv.slice(2));
  const credential = JSON.parse(readFileSync(0, "utf8"));
  if (credential.project_id !== project) throw refusal("The credential is for another project");
  // The Functions modules above already hold the default app.
  const app = initializeApp({ credential: cert(credential), projectId: project }, "transcript-names");
  try {
    console.log(JSON.stringify(await correctDrafts({ firestore: getFirestore(app), apply })));
  } finally {
    await deleteApp(app);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // Class and code only: the message of a credential error can quote the credential.
    const reason = [error.constructor.name, error.code].filter((part) => part !== undefined).join(" ");
    console.error(error.refusal ? error.message : `The name correction command failed: ${reason}`);
    process.exitCode = 1;
  });
}

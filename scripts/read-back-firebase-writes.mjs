// A workflow step that writes Firebase through its CLI completes only when a read shows the result (readBackWrite),
// the same reads deploy-cms.mjs uses:
//   node scripts/read-back-firebase-writes.mjs rules <project> <firebase config> <parts>
//     after `firebase deploy --only <parts>`; parts as in --only, for example firestore:rules,firestore:indexes
//   node scripts/read-back-firebase-writes.mjs cleanup-policy <project>
//     after `firebase functions:artifacts:setpolicy --days 7`
// Credentials are the job's Application Default Credentials.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { changedRules, cleanupPolicySet, rulesTargets } from "./lib/cms-firebase-deploy.mjs";
import { readBackWrite } from "./lib/provider-call.mjs";

const USAGE = "Usage: read-back-firebase-writes.mjs rules <project> <config> <parts> | cleanup-policy <project>";

export async function readBack([kind, project, config, parts], { client, wait, say = console.log } = {}) {
  if (kind === "rules" && project && config && parts) {
    const list = parts.split(",");
    const unknown = list.filter((part) => !rulesTargets(false).includes(part));
    if (unknown.length) throw new Error(`Unknown rules part: ${unknown.join(", ")}`);
    await readBackWrite(
      `Firebase ${list.join(", ")}`,
      async () => ((await changedRules({ client, project, config, parts: list })).length ? undefined : true),
      { wait },
    );
    say(`Read back the live ${list.join(", ")}: each equals its file`);
  } else if (kind === "cleanup-policy" && project && !config) {
    await readBackWrite("Functions artifact cleanup policy", () => cleanupPolicySet(client, project), { wait });
    say("Read back the Functions artifact cleanup policy");
  } else {
    throw new Error(USAGE);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GoogleAuth } = createRequire(import.meta.url)("google-auth-library");
  const client = await new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] }).getClient();
  await readBack(process.argv.slice(2), { client });
}

// After the Functions of a release are live, deletes the Functions that the drift check counts as leftovers
// (check 1, docs/release/drift-check.md) and reads back that they are gone (#754). A removal PR then ships in one release.
// All provider calls go through `http` (fetch).
import { createReader, leftoverFunctions, liveFunctions, liveRows } from "./release-drift.mjs";

const FUNCTIONS = "https://cloudfunctions.googleapis.com/v2";

/**
 * - project, environment: the target; registry: config/release-surfaces.json of the checkout
 * - exported: the source's exports; exportsAt(sha) -> Set|null; functionsSha: the Functions commit just deployed
 * - account: the Firebase service account JSON; wait(ms): a pause between reads of a delete operation
 * Returns the names it deleted. Throws when the live Functions are not at functionsSha (it then deletes nothing),
 * when a delete fails, when a leftover was not made by this deploy, or when a deleted Function is still listed.
 */
export async function removeLeftoverFunctions({ project, environment, registry, exported, exportsAt, functionsSha, account, http, wait, say = console.log }) {
  const g = await createReader(http).google(account);
  const functions = await liveFunctions(g, project);
  const { revision, names } = await leftoverFunctions({ functions, exported, exportsAt, rows: liveRows(registry, environment) });
  // A Functions deploy that did not land (development runs this step after a failed one) leaves another commit live,
  // or none: with no live commit, every Function outside this source would count as removed.
  if (revision !== functionsSha) throw new Error(`The live Functions are at ${revision ?? "no commit"}, not ${functionsSha}; nothing deleted`);
  if (!names.length) { say("Removed Functions: none"); return []; }

  // Only a Function that this deploy made carries CMS_ADMIN_BUILD_REVISION; one that another tool made under a leftover
  // name, in any region, is named and kept. Ownership is that stamp, not the component receipt of
  // retire-cms-functions.mjs: deploy-cms.mjs writes no such receipt (review decision, #754).
  const failed = [];
  for (const fn of functions.filter(fn => names.includes(fn.name))) {
    if (!fn.revision) { failed.push(`${fn.name}: ${fn.resource} has no CMS_ADMIN_BUILD_REVISION, so this deploy did not make it; not deleted`); continue; }
    try {
      // The Scheduler job of a scheduled Function goes first: the Functions API leaves it behind, and while the
      // Function is still live a repeated run finds both again.
      if (fn.scheduled) {
        const region = fn.resource.split("/")[3];
        await g.delete(`Scheduler job of ${fn.name}`, `https://cloudscheduler.googleapis.com/v1/projects/${project}/locations/${region}/jobs/firebase-schedule-${fn.name}-${region}`)
          .catch(error => { if (!/ HTTP 404$/.test(error.message)) throw error; });
      }
      let operation = await g.delete(`delete ${fn.name}`, `${FUNCTIONS}/${fn.resource}`);
      for (let reads = 0; !operation.done; reads++) {
        if (reads === 60) throw new Error("the delete did not finish in 5 minutes");
        await wait(5_000);
        operation = await g.get(`delete ${fn.name}`, `${FUNCTIONS}/${operation.name}`);
      }
      if (operation.error) throw new Error(operation.error.message ?? `code ${operation.error.code}`);
    } catch (error) { failed.push(`${fn.name}: ${error.message}`); }
  }

  const live = new Set((await liveFunctions(g, project)).map(fn => fn.name));
  const removed = names.filter(name => !live.has(name)), kept = names.filter(name => live.has(name));
  say(`Removed Functions: ${removed.length ? removed.join(", ") : "none"}`);
  if (failed.length || kept.length) {
    throw new Error([...failed, ...(kept.length ? [`still live after the deletes: ${kept.join(", ")}`] : [])].join("; "));
  }
  return removed;
}

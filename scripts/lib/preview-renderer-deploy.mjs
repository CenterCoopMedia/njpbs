// Puts one preview renderer version live: image first, then the pause, the Worker and the container.
import { isDeepStrictEqual } from "node:util";
import {
  PREVIEW_RUNTIME_DOCUMENT,
  parsePreviewRuntimeControl,
  previewRuntimeDrained,
} from "../../site/scripts/cms-preview-cloud-control.ts";
import { repeatNetworkFault } from "./network-fault.mjs";

/**
 * `api(path, init)` answers a Cloudflare result, or null for an absent resource.
 * `pushImage()` and `deploy()` run Wrangler; `deploy` uploads the Worker and names the pushed image.
 */
export async function deployPreviewRenderer({
  firestore,
  sha,
  name,
  api,
  pushImage,
  deploy,
  sleep,
  log = console.log,
}) {
  const ref = firestore.doc(PREVIEW_RUNTIME_DOCUMENT);
  const deployments = `/workers/scripts/${name}/deployments`;
  const starting = { schemaVersion: 1, phase: "starting", rendererSha: sha, serializerId: "cloudflare-preview" };
  const retry = (label, work, untilAnswered) =>
    repeatNetworkFault(label, work, { log, wait: () => sleep(10), untilAnswered });
  const request = (path, init) => retry(`Cloudflare ${path}`, () => api(path, init), false);
  // After admission closes, provider recovery must reach an answer before it can restore or reopen previews.
  const recoveryRequest = (path, init) => retry(`Cloudflare ${path}`, () => api(path, init), true);
  const readControl = () => retry("Read preview control", async () => (await ref.get()).data(), true);
  const serving = async (send) => {
    const app = (await send("/containers/applications")).find((row) => row.name === name);
    const list = app && (await send(`/containers/applications/${app.id}/rollouts?limit=10`));
    const [rollout] = (Array.isArray(list) ? list : (list?.rollouts ?? [])).sort(
      (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
    );
    return { app, rollout, worker: (await send(deployments))?.deployments?.[0] };
  };

  // Stops and error events since the new rollout began; the old renderer can stop before it.
  // A stop that the rollout asked for is not a failure. The instance read is bounded and only
  // informs: a refused or unanswered read leaves the error events and the ready check.
  let unread;
  const failedStarts = async (now, rollout) => {
    if (!rollout) return [];
    const since = Date.parse(rollout.created_at);
    const list = await request(`/containers/applications/${now.app.id}/instances-v2`).catch((error) => {
      if (!unread) log((unread = `Container instance stops are unreadable: ${error.message}`));
      return null;
    });
    const stops = (Array.isArray(list) ? list : (list?.instances ?? [])).map(({ id, last_termination: end }) =>
      end?.exit_code && !end.requested_stop_reason
        ? {
            at: end.stopped_at,
            key: `${id} ${end.stopped_at}`,
            error: `exit code ${end.exit_code}${end.runtime_reason ? ` (${end.runtime_reason})` : ""}`,
          }
        : null,
    );
    const events = [...(now.app?.health?.errors ?? []), ...(rollout.health?.errors ?? [])].map((row) =>
      row.event?.message
        ? { at: row.event.time, key: `${row.instance_id} ${row.event.time}`, error: row.event.message }
        : null,
    );
    return [...stops, ...events].filter((exit) => exit && Date.parse(exit.at) >= since);
  };

  // A refused token or a failed build ends here, while previews still work.
  await pushImage();
  const before = await serving(request);
  const versions = (state) => state.worker?.versions.map(({ version_id }) => version_id);
  const newRollout = (now) => (now.rollout && now.rollout.id !== before.rollout?.id ? now.rollout : null);

  let previous;
  const own = (control) =>
    [starting, { ...previous, phase: "paused" }].some((state) => isDeepStrictEqual(control, state));
  // Previews return on what Cloudflare serves. The old container with the new Worker serves none, so
  // the old Worker version and container image are put back. Answers false while a new container rolls out.
  const restore = () =>
    openPrevious().catch((error) => {
      log(`Previews were not restored: ${error.message}`);
      return true;
    });
  async function openPrevious() {
    if (previous?.phase !== "ready" || !own(await readControl())) return true;
    const now = await serving(recoveryRequest),
      rollout = newRollout(now);
    if (rollout && rollout.status !== "reverted") return false;
    if (before.worker && now.worker?.id !== before.worker.id) {
      log("Putting the previous Worker version back");
      await recoveryRequest(deployments, {
        method: "POST",
        body: JSON.stringify({
          strategy: "percentage",
          versions: before.worker.versions.map(({ version_id, percentage }) => ({ version_id, percentage })),
        }),
      });
    }
    const image = before.app?.configuration?.image;
    // Wrangler names the new image in the application before it asks for the rollout.
    if (image && now.app?.configuration?.image !== image) {
      log("Putting the previous container image back");
      await recoveryRequest(`/containers/applications/${before.app.id}`, {
        method: "PATCH",
        body: JSON.stringify({ configuration: before.app.configuration }),
      });
    }
    const served = await serving(recoveryRequest);
    if (image !== served.app?.configuration?.image || !isDeepStrictEqual(versions(before), versions(served)))
      throw new Error("Cloudflare does not serve the previous renderer");
    await retry(
      "Restore preview control",
      () =>
        firestore.runTransaction(async (transaction) => {
          if (own((await transaction.get(ref)).data())) transaction.set(ref, previous);
        }),
      true,
    );
    log("Previews are open on the previous renderer");
    return true;
  }

  let failure;
  try {
    // Admission stays closed until the new renderer reports ready; admitted work finishes on the old one.
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const current = snapshot.exists ? parsePreviewRuntimeControl(snapshot.data()) : { ...starting };
      // Kept also when the answer to this write is lost. A repeat reads the pause that landed.
      if (!previous || !isDeepStrictEqual(current, { ...previous, phase: "paused" })) previous = current;
      transaction.set(ref, { ...current, phase: "paused" });
    });
    // The release operator can stop a run if admitted previews never finish (#1211).
    while (!(await retry("Read admitted previews", () => previewRuntimeDrained(firestore), true))) {
      log("Waiting for admitted previews");
      await sleep(10);
    }
    await ref.set(starting);
    await deploy();
  } catch (error) {
    if (await restore()) throw error;
    failure = error;
    log(`${error.message}\nThe new container rolls out; previews return when it reports ready`);
  }

  // The rollout or runtime state ends the wait. The release operator can stop
  // a rollout that Cloudflare leaves in progress (#1211).
  // A container that exits on start leaves the rollout "completed", so the wait also reads each
  // instance's last stop and the error events. One exit can be a cold-start retry; the same exit
  // twice means the renderer cannot start, and the wait ends there (#1515).
  const exits = new Map();
  for (let last = ""; ;) {
    const control = await readControl();
    if (control?.rendererSha !== sha) throw new Error("Another renderer took over the release");
    if (control.phase === "ready") break;
    const now = await serving(recoveryRequest),
      rollout = newRollout(now);
    const errors = now.rollout?.health?.errors
      ?.map((row) => row.event?.message)
      .filter(Boolean)
      .slice(-2)
      .join("; ");
    for (const exit of await failedStarts(now, rollout)) {
      if (!exits.has(exit.error)) exits.set(exit.error, new Set());
      exits.get(exit.error).add(exit.key);
    }
    const exited = exits.size ? `, exits: ${[...exits.keys()].join("; ")}` : "";
    const line = `control ${control.phase}, rollout ${now.rollout?.status ?? "none"}, instances ${JSON.stringify(now.app?.health?.instances ?? {})}${errors ? `, ${errors}` : ""}${exited}`;
    if (line !== last) log((last = line));
    if (rollout?.status === "reverted") {
      await restore();
      throw new Error(`Container rollout reverted: ${errors}`);
    }
    const repeated = [...exits].find(([, seen]) => seen.size > 1);
    if (repeated)
      throw new Error(
        `The renderer container stops on start: ${repeated[0]} (${repeated[1].size} times)${errors ? `; last error: ${errors}` : ""}. ` +
          `Read its logs in the Cloudflare dashboard under Containers, ${name}, Instances`,
      );
    await sleep(10);
  }
  if (failure) throw failure;
}

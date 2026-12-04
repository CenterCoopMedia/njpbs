// Puts one preview renderer version live: image first, then the pause, the Worker and the container.
import { isDeepStrictEqual } from "node:util";
import { PREVIEW_RUNTIME_DOCUMENT, parsePreviewRuntimeControl, previewRuntimeDrained } from "../../site/scripts/cms-preview-cloud-control.ts";
import { waitDeadline } from "./wait-deadline.mjs";

// Each wait below ends at this limit: admitted previews to finish, then the new container to report ready.
export const PREVIEW_WAIT_LIMIT_MS = 20 * 60_000;

/**
 * `api(path, init)` answers a Cloudflare result, or null for an absent resource.
 * `pushImage()` and `deploy()` run Wrangler; `deploy` uploads the Worker and names the pushed image.
 */
export async function deployPreviewRenderer({ firestore, sha, name, api, pushImage, deploy, sleep, log = console.log,
  drained, now = Date.now }) {
  const ref = firestore.doc(PREVIEW_RUNTIME_DOCUMENT);
  const deployments = `/workers/scripts/${name}/deployments`;
  const starting = { schemaVersion: 1, phase: "starting", rendererSha: sha, serializerId: "cloudflare-preview" };
  const serving = async () => {
    const app = (await api("/containers/applications")).find(row => row.name === name);
    const list = app && await api(`/containers/applications/${app.id}/rollouts?limit=10`);
    const [rollout] = (Array.isArray(list) ? list : list?.rollouts ?? []).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    return { app, rollout, worker: (await api(deployments))?.deployments?.[0] };
  };

  // A refused token or a failed build ends here, while previews still work.
  await pushImage();
  const before = await serving();
  const versions = state => state.worker?.versions.map(({ version_id }) => version_id);
  const newRollout = now => now.rollout && now.rollout.id !== before.rollout?.id ? now.rollout : null;

  let previous;
  const own = control => [starting, { ...previous, phase: "paused" }].some(state => isDeepStrictEqual(control, state));
  // Previews return on what Cloudflare serves. The old container with the new Worker serves none, so
  // the old Worker version and container image are put back. Answers false while a new container rolls out.
  const restore = () => openPrevious().catch(error => { log(`Previews were not restored: ${error.message}`); return true; });
  async function openPrevious() {
    if (previous?.phase !== "ready" || !own((await ref.get()).data())) return true;
    const now = await serving(), rollout = newRollout(now);
    if (rollout && rollout.status !== "reverted") return false;
    if (before.worker && now.worker?.id !== before.worker.id) {
      log("Putting the previous Worker version back");
      await api(deployments, { method: "POST", body: JSON.stringify({ strategy: "percentage",
        versions: before.worker.versions.map(({ version_id, percentage }) => ({ version_id, percentage })) }) });
    }
    const image = before.app?.configuration?.image;
    // Wrangler names the new image in the application before it asks for the rollout.
    if (image && now.app?.configuration?.image !== image) {
      log("Putting the previous container image back");
      await api(`/containers/applications/${before.app.id}`, { method: "PATCH", body: JSON.stringify({ configuration: before.app.configuration }) });
    }
    const served = await serving();
    if (image !== served.app?.configuration?.image || !isDeepStrictEqual(versions(before), versions(served))) throw new Error("Cloudflare does not serve the previous renderer");
    await firestore.runTransaction(async transaction => {
      if (own((await transaction.get(ref)).data())) transaction.set(ref, previous);
    });
    log("Previews are open on the previous renderer");
    return true;
  }

  let failure;
  try {
    // Admission stays closed until the new renderer reports ready; admitted work finishes on the old one.
    await firestore.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      const current = snapshot.exists ? parsePreviewRuntimeControl(snapshot.data()) : { ...starting };
      // Kept also when the answer to this write is lost. A repeat reads the pause that landed.
      if (!previous || !isDeepStrictEqual(current, { ...previous, phase: "paused" })) previous = current;
      transaction.set(ref, { ...current, phase: "paused" });
    });
    await waitForDrain({ firestore, drained, sleep, log, now });
    await ref.set(starting);
    await deploy();
  } catch (error) {
    if (await restore()) throw error;
    failure = error;
    log(`${error.message}\nThe new container rolls out; previews return when it reports ready`);
  }

  const rolling = waitDeadline("Preview renderer", PREVIEW_WAIT_LIMIT_MS, now);
  for (let last = ""; ;) {
    const control = (await ref.get()).data();
    if (control?.rendererSha !== sha) throw new Error("Another renderer took over the release");
    if (control.phase === "ready") break;
    const now = await serving(), rollout = newRollout(now);
    const errors = now.rollout?.health?.errors?.map(row => row.event?.message).filter(Boolean).slice(-2).join("; ");
    const line = `control ${control.phase}, rollout ${now.rollout?.status ?? "none"}, instances ${JSON.stringify(now.app?.health?.instances ?? {})}${errors ? `, ${errors}` : ""}`;
    if (line !== last) log(last = line);
    if (rollout?.status === "reverted") {
      await restore();
      throw new Error(`Container rollout reverted: ${errors}`);
    }
    rolling.check(`control ${control.phase}, rollout ${now.rollout?.status ?? "none"}`, 10_000);
    await sleep(10);
  }
  if (failure) throw failure;
}

async function waitForDrain({ firestore, drained = previewRuntimeDrained, sleep, log, now }) {
  const deadline = waitDeadline("Preview renderer", PREVIEW_WAIT_LIMIT_MS, now);
  while (!await drained(firestore)) {
    deadline.check("admitted previews still open", 10_000);
    log("Waiting for admitted previews");
    await sleep(10);
  }
}

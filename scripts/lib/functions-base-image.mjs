import { setTimeout as pause } from "node:timers/promises";
import { ComponentReceiptError } from "./cms-component-receipt.mjs";
import { faultCause, providerCall } from "./provider-call.mjs";
import { WaitExpired, waitDeadline } from "./wait-deadline.mjs";

// Automatic base image updates stopped every cold start on 2026-10-22 (#808).
// Firebase creates a function with Google's default, automatic updates, and its
// update request leaves the policy as it is. So after each deploy, every deployed
// function without the on-deploy policy is set to it, and none may stay without it.

const API = "https://cloudfunctions.googleapis.com/v2";
// Cloud Functions allows 60 write calls per region per minute; leave room for others.
export const POLICY_UPDATES_PER_MINUTE = 50;
// Rounds of policy updates before a function still without the policy fails the release.
export const POLICY_ROUNDS = 3;
// A rebuild that stays DEPLOYING longer than this in one round is stuck at the provider.
export const REBUILD_LIMIT_MS = 20 * 60_000;
const shortName = (fn) => fn.name?.split("/").at(-1);

export function functionsWithoutOnDeployBaseImage(names, functions) {
  return functions.filter((fn) => names.includes(shortName(fn)) && !fn.buildConfig?.onDeployUpdatePolicy);
}

export function assertOnDeployBaseImage(names, functions) {
  const automatic = functionsWithoutOnDeployBaseImage(names, functions).map((fn) =>
    [shortName(fn), ...(fn.stateMessages ?? []).map((note) => note.message).filter(Boolean)].join(": "));
  if (automatic.length) throw new ComponentReceiptError(`Functions are not on on-deploy base image updates: ${automatic.join(", ")}`);
}

/**
 * Sets each named function in `parent` (projects/<p>/locations/<region>) that lacks
 * the on-deploy policy to it, waits until no named function is rebuilding, repeats
 * for the functions still without it up to POLICY_ROUNDS times, checks that every
 * named function has the policy, and returns the final inventory.
 * `request(options)` is one Google API call that resolves to { data }.
 */
export async function pinOnDeployBaseImage({ names, parent, request, wait = pause, now = Date.now }) {
  const send = (label, options, readBack) =>
    providerCall(label, async () => (await request({ ...options, retry: false })).data, { wait, readBack });
  const list = async () => {
    const functions = [];
    let pageToken;
    do {
      const page = await send("function inventory", { url: `${API}/${parent}/functions`, method: "GET",
        params: { pageSize: 100, ...(pageToken ? { pageToken } : {}) } });
      functions.push(...(page.functions ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return functions;
  };
  // A lost answer can hide an accepted change; a function that is rebuilding or
  // already has the policy needs no second request.
  const accepted = (fn) => async () => {
    const now = await request({ url: `${API}/${fn.name}`, method: "GET", retry: false }).then((res) => res.data, () => undefined);
    return now?.state === "DEPLOYING" || now?.buildConfig?.onDeployUpdatePolicy ? now : undefined;
  };
  // providerCall gives up after about 30 s; the write quota refills each minute, so
  // a refusal for quota waits out the minute before the next round of attempts.
  const setPolicy = async (fn) => {
    for (let round = 1; ; round++) {
      try {
        return await send(`base image policy ${shortName(fn)}`, { url: `${API}/${fn.name}`, method: "PATCH",
          params: { updateMask: "buildConfig.onDeployUpdatePolicy" }, data: { buildConfig: { onDeployUpdatePolicy: {} } } }, accepted(fn));
      } catch (error) {
        if ((error?.response?.status ?? error?.status) !== 429 || round >= 5) throw error;
        await wait(60_000);
      }
    }
  };
  // Wait on every named function, including one an interrupted earlier run left rebuilding.
  const rebuilding = (inventory) => inventory.some((fn) => names.includes(shortName(fn)) && fn.state === "DEPLOYING");
  try {
    let functions = await list();
    // A policy update the provider accepted can still end with the function serving
    // without it (dev release, Dec. 1, 2026: cmsGetPublicPage, after one update of
    // every function). Each round sends exactly the functions the inventory shows without it.
    for (let round = 1; ; round++) {
      const pending = functionsWithoutOnDeployBaseImage(names, functions);
      if (round > POLICY_ROUNDS || (round > 1 && !pending.length)) break;
      for (const [index, fn] of pending.entries()) {
        if (index && index % POLICY_UPDATES_PER_MINUTE === 0) await wait(60_000);
        await setPolicy(fn);
      }
      if (pending.length) console.log(`Setting on-deploy base image updates: ${pending.map(shortName).join(", ")}`);
      const deadline = waitDeadline("Functions base image", REBUILD_LIMIT_MS, now);
      while (pending.length || rebuilding(functions)) {
        deadline.check(`still DEPLOYING ${functions.filter((fn) => names.includes(shortName(fn)) && fn.state === "DEPLOYING").map(shortName).join(", ") || "none"}`, 15_000);
        await wait(15_000);
        functions = await list();
        if (!rebuilding(functions)) break;
      }
      // A rebuild can fail after the policy is saved; the function is then not serving.
      const failed = functions.filter((fn) => names.includes(shortName(fn)) && fn.state !== "ACTIVE");
      if (failed.length) throw new ComponentReceiptError(`Functions did not rebuild: ${failed.map(shortName).join(", ")}`);
    }
    assertOnDeployBaseImage(names, functions);
    return functions;
  } catch (error) {
    if (error instanceof ComponentReceiptError || error instanceof WaitExpired) throw error;
    throw new ComponentReceiptError("Could not set on-deploy base image updates", faultCause(error));
  }
}

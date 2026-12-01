import { setTimeout as pause } from "node:timers/promises";
import { ComponentReceiptError } from "./cms-component-receipt.mjs";
import { faultCause, providerCall } from "./provider-call.mjs";

// Automatic base image updates stopped every cold start on 2026-10-22 (#808).
// Firebase creates a function with Google's default, automatic updates, and its
// update request leaves the policy as it is. So after each deploy, every deployed
// function without the on-deploy policy is set to it, and none may stay without it.

const API = "https://cloudfunctions.googleapis.com/v2";
// Cloud Functions allows 60 write calls per region per minute; leave room for others.
export const POLICY_UPDATES_PER_MINUTE = 50;
const shortName = (fn) => fn.name?.split("/").at(-1);

export function functionsWithoutOnDeployBaseImage(names, functions) {
  return functions.filter((fn) => names.includes(shortName(fn)) && !fn.buildConfig?.onDeployUpdatePolicy);
}

export function assertOnDeployBaseImage(names, functions) {
  const automatic = functionsWithoutOnDeployBaseImage(names, functions).map(shortName);
  if (automatic.length) throw new ComponentReceiptError(`Functions are not on on-deploy base image updates: ${automatic.join(", ")}`);
}

/**
 * Sets each named function in `parent` (projects/<p>/locations/<region>) that lacks
 * the on-deploy policy to it, waits until no named function is rebuilding, checks
 * that every named function has the policy, and returns the final inventory.
 * `request(options)` is one Google API call that resolves to { data }.
 */
export async function pinOnDeployBaseImage({ names, parent, request, wait = pause }) {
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
  try {
    let functions = await list();
    const pending = functionsWithoutOnDeployBaseImage(names, functions);
    for (const [index, fn] of pending.entries()) {
      if (index && index % POLICY_UPDATES_PER_MINUTE === 0) await wait(60_000);
      await send(`base image policy ${shortName(fn)}`, { url: `${API}/${fn.name}`, method: "PATCH",
        params: { updateMask: "buildConfig.onDeployUpdatePolicy" }, data: { buildConfig: { onDeployUpdatePolicy: {} } } }, accepted(fn));
    }
    if (pending.length) console.log(`Setting on-deploy base image updates: ${pending.map(shortName).join(", ")}`);
    while (pending.length) {
      await wait(15_000);
      functions = await list();
      if (!functions.some((fn) => names.includes(shortName(fn)) && fn.state === "DEPLOYING")) break;
    }
    assertOnDeployBaseImage(names, functions);
    return functions;
  } catch (error) {
    if (error instanceof ComponentReceiptError) throw error;
    throw new ComponentReceiptError("Could not set on-deploy base image updates", faultCause(error));
  }
}

import { setTimeout as pause } from "node:timers/promises";
import { ComponentReceiptError } from "./cms-component-receipt.mjs";

// Automatic base image updates stopped every cold start on 2026-10-22 (#808).
// Firebase creates a function with Google's default, automatic updates, and its
// update request leaves the policy as it is. So after each deploy, every deployed
// function without the on-deploy policy is set to it, and none may stay without it.
export function functionsWithoutOnDeployBaseImage(names, functions) {
  return functions.filter((fn) => names.includes(fn.name?.split("/").at(-1)) && !fn.buildConfig?.onDeployUpdatePolicy);
}

export function assertOnDeployBaseImage(names, functions) {
  const automatic = functionsWithoutOnDeployBaseImage(names, functions).map((fn) => fn.name.split("/").at(-1));
  if (automatic.length) throw new ComponentReceiptError(`Functions are not on on-deploy base image updates: ${automatic.join(", ")}`);
}

// Each change rebuilds the function with its base image built in. `send` makes one
// Cloud Functions API call and returns its JSON body.
export async function pinOnDeployBaseImage(names, functions, send, wait = pause) {
  const pending = functionsWithoutOnDeployBaseImage(names, functions);
  await Promise.all(pending.map(async (fn) => {
    let operation = await send({
      url: `https://cloudfunctions.googleapis.com/v2/${fn.name}`,
      method: "PATCH",
      params: { updateMask: "buildConfig.onDeployUpdatePolicy" },
      data: { buildConfig: { onDeployUpdatePolicy: {} } },
    });
    while (!operation.done) {
      await wait(10_000);
      operation = await send({ url: `https://cloudfunctions.googleapis.com/v2/${operation.name}`, method: "GET" });
    }
    if (operation.error) {
      throw new ComponentReceiptError(`Could not set on-deploy base image updates: ${fn.name.split("/").at(-1)}`);
    }
  }));
  return pending.length;
}

import { describe, expect, it } from "vitest";
import { assertOnDeployBaseImage, pinOnDeployBaseImage } from "../../scripts/lib/functions-base-image.mjs";

const fn = (name, buildConfig) => ({ name: `projects/p/locations/us-central1/functions/${name}`, buildConfig });

// A fake Cloud Functions v2 API: PATCH starts an operation that finishes on the
// second read, and the function then reports the on-deploy policy.
function fakeApi({ fail = [] } = {}) {
  const calls = [];
  const reads = new Map();
  const send = async (options) => {
    calls.push(options);
    if (options.method === "PATCH") return { name: `operations/${options.url.split("/").at(-1)}`, done: false };
    const op = options.url.split("/").at(-1);
    reads.set(op, (reads.get(op) ?? 0) + 1);
    if (reads.get(op) < 2) return { name: `operations/${op}`, done: false };
    return fail.includes(op) ? { name: `operations/${op}`, done: true, error: { code: 13 } } : { name: `operations/${op}`, done: true, response: {} };
  };
  return { calls, send };
}

describe("on-deploy base image updates after a Functions deploy", () => {
  const functions = [
    fn("automatic", { automaticUpdatePolicy: {} }),
    fn("unset", {}),
    fn("pinned", { onDeployUpdatePolicy: {} }),
    fn("otherCodebase", { automaticUpdatePolicy: {} }),
  ];
  const names = ["automatic", "unset", "pinned"];

  it("sets every deployed function without the on-deploy policy and waits for each rebuild", async () => {
    const { calls, send } = fakeApi();
    expect(await pinOnDeployBaseImage(names, functions, send, async () => {})).toBe(2);
    const patches = calls.filter((call) => call.method === "PATCH");
    expect(patches.map((call) => call.url)).toEqual([
      "https://cloudfunctions.googleapis.com/v2/projects/p/locations/us-central1/functions/automatic",
      "https://cloudfunctions.googleapis.com/v2/projects/p/locations/us-central1/functions/unset",
    ]);
    for (const patch of patches) {
      expect(patch.params).toEqual({ updateMask: "buildConfig.onDeployUpdatePolicy" });
      expect(patch.data).toEqual({ buildConfig: { onDeployUpdatePolicy: {} } });
    }
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(4);
  });

  it("makes no call when every deployed function is already pinned", async () => {
    const { calls, send } = fakeApi();
    expect(await pinOnDeployBaseImage(["pinned"], functions, send, async () => {})).toBe(0);
    expect(calls).toEqual([]);
  });

  it("fails the deploy when a rebuild operation ends with an error", async () => {
    const { send } = fakeApi({ fail: ["unset"] });
    await expect(pinOnDeployBaseImage(names, functions, send, async () => {}))
      .rejects.toThrow("Could not set on-deploy base image updates: unset");
  });

  it("names each deployed function left without the on-deploy policy", () => {
    expect(() => assertOnDeployBaseImage(names, functions))
      .toThrow("Functions are not on on-deploy base image updates: automatic, unset");
    expect(() => assertOnDeployBaseImage(["pinned"], functions)).not.toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { POLICY_ROUNDS, POLICY_UPDATES_PER_MINUTE, pinOnDeployBaseImage } from "../../scripts/lib/functions-base-image.mjs";

const API = "https://cloudfunctions.googleapis.com/v2";
const parent = "projects/p/locations/us-central1";
const fn = (name, buildConfig, state = "ACTIVE") => ({ name: `${parent}/functions/${name}`, state, buildConfig });

// A fake Cloud Functions v2 API. A PATCH puts the function into DEPLOYING; the next
// inventory read finishes every rebuild, adding the policy unless `keepsAutomatic`.
function fakeApi(functions, { loseFirstPatchAnswer = false, keepsAutomatic = [], dropsPolicyOnce = [], quotaRefusals = 0, failsRebuild = [] } = {}) {
  const live = new Map(functions.map((value) => [value.name, structuredClone(value)]));
  const calls = [];
  const waits = [];
  let lostOne = !loseFirstPatchAnswer;
  const request = async (options) => {
    calls.push(options);
    if (options.method === "PATCH") {
      const name = options.url.slice(`${API}/`.length);
      if (quotaRefusals > 0) { quotaRefusals--; throw Object.assign(new Error("Quota exceeded"), { response: { status: 429, headers: {} } }); }
      live.get(name).state = "DEPLOYING";
      if (!lostOne) { lostOne = true; throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }); }
      return { data: { name: "operations/op", done: false } };
    }
    if (options.url === `${API}/${parent}/functions`) {
      const data = { functions: [...live.values()].map((value) => structuredClone(value)) };
      for (const value of live.values()) {
        if (value.state !== "DEPLOYING") continue;
        value.state = failsRebuild.includes(value.name.split("/").at(-1)) ? "FAILED" : "ACTIVE";
        const short = value.name.split("/").at(-1);
        if (dropsPolicyOnce.includes(short)) {
          dropsPolicyOnce = dropsPolicyOnce.filter((other) => other !== short);
          value.stateMessages = [{ severity: "WARNING", message: "update rolled back" }];
        } else if (!keepsAutomatic.includes(short)) value.buildConfig = { onDeployUpdatePolicy: {} };
      }
      return { data };
    }
    return { data: structuredClone(live.get(options.url.slice(`${API}/`.length))) };
  };
  return { calls, waits, request, wait: async (ms) => { waits.push(ms); } };
}

const patches = (calls) => calls.filter((call) => call.method === "PATCH");

describe("on-deploy base image updates after a Functions deploy", () => {
  const functions = [
    fn("automatic", { automaticUpdatePolicy: {} }),
    fn("unset", {}),
    fn("pinned", { onDeployUpdatePolicy: {} }),
    fn("otherCodebase", { automaticUpdatePolicy: {} }),
  ];
  const names = ["automatic", "unset", "pinned"];

  it("sets every deployed function without the policy, waits out the rebuild and returns the inventory", async () => {
    const api = fakeApi(functions);
    const live = await pinOnDeployBaseImage({ names, parent, request: api.request, wait: api.wait });
    expect(patches(api.calls).map((call) => call.url)).toEqual([`${API}/${parent}/functions/automatic`, `${API}/${parent}/functions/unset`]);
    for (const call of patches(api.calls)) {
      expect(call.params).toEqual({ updateMask: "buildConfig.onDeployUpdatePolicy" });
      expect(call.data).toEqual({ buildConfig: { onDeployUpdatePolicy: {} } });
    }
    expect(live.filter((value) => names.includes(value.name.split("/").at(-1))).every((value) =>
      value.state === "ACTIVE" && value.buildConfig.onDeployUpdatePolicy)).toBe(true);
    expect(live.find((value) => value.name.endsWith("/otherCodebase")).buildConfig).toEqual({ automaticUpdatePolicy: {} });
  });

  it("makes no change when every deployed function already has the policy", async () => {
    const api = fakeApi(functions);
    await pinOnDeployBaseImage({ names: ["pinned"], parent, request: api.request, wait: api.wait });
    expect(patches(api.calls)).toEqual([]);
    expect(api.waits).toEqual([]);
  });

  it("stays inside the provider's per-minute write quota", async () => {
    const many = Array.from({ length: POLICY_UPDATES_PER_MINUTE + 1 }, (_, index) => fn(`f${index}`, {}));
    const api = fakeApi(many);
    const order = [];
    const request = async (options) => { if (options.method === "PATCH") order.push("patch"); return api.request(options); };
    const wait = async (ms) => { if (ms === 60_000) order.push("minute"); };
    await pinOnDeployBaseImage({ names: many.map((value) => value.name.split("/").at(-1)), parent, request, wait });
    expect(order.indexOf("minute")).toBe(POLICY_UPDATES_PER_MINUTE);
    expect(order.filter((step) => step === "minute")).toHaveLength(1);
  });

  it("does not send a change again when a lost answer hid an accepted one", async () => {
    const api = fakeApi(functions, { loseFirstPatchAnswer: true });
    await pinOnDeployBaseImage({ names, parent, request: api.request, wait: api.wait });
    expect(patches(api.calls).map((call) => call.url.split("/").at(-1))).toEqual(["automatic", "unset"]);
  });

  it("waits out the quota minute when earlier writes used it up", async () => {
    // providerCall makes five attempts in about 30 s; the quota refills after 60 s.
    const api = fakeApi(functions, { quotaRefusals: 6 });
    await pinOnDeployBaseImage({ names, parent, request: api.request, wait: api.wait });
    expect(api.waits).toContain(60_000);
    expect(patches(api.calls).filter((call) => call.url.endsWith("/unset"))).toHaveLength(1);
  });

  it("fails and names a function whose rebuild failed after the policy was saved", async () => {
    const api = fakeApi(functions, { failsRebuild: ["unset"] });
    await expect(pinOnDeployBaseImage({ names, parent, request: api.request, wait: api.wait }))
      .rejects.toThrow("Functions did not rebuild: unset");
  });

  it("waits for a pinned function that an interrupted earlier run left rebuilding", async () => {
    const api = fakeApi([fn("pinned", { onDeployUpdatePolicy: {} }, "DEPLOYING")]);
    const live = await pinOnDeployBaseImage({ names: ["pinned"], parent, request: api.request, wait: api.wait });
    expect(patches(api.calls)).toEqual([]);
    expect(api.waits).toContain(15_000);
    expect(live[0].state).toBe("ACTIVE");
  });

  it("stops waiting for a function that stays DEPLOYING, and names it (#1211)", async () => {
    let clock = 0;
    const api = fakeApi([fn("pinned", { onDeployUpdatePolicy: {} }, "DEPLOYING")]);
    const request = async (options) => {
      const answer = await api.request(options);
      if (options.url.endsWith("/functions")) for (const value of answer.data.functions) value.state = "DEPLOYING";
      return answer;
    };
    await expect(pinOnDeployBaseImage({ names: ["pinned"], parent, request, now: () => clock,
      wait: async (ms) => { clock += ms; } }))
      .rejects.toThrow("Functions base image: still DEPLOYING pinned after 20 min; stopped waiting");
    expect(clock).toBeLessThanOrEqual(20 * 60_000);
  });

  it("sends the policy again to exactly the functions a rebuild left without it", async () => {
    const api = fakeApi(functions, { dropsPolicyOnce: ["unset"] });
    const live = await pinOnDeployBaseImage({ names, parent, request: api.request, wait: api.wait });
    expect(patches(api.calls).map((call) => call.url.split("/").at(-1))).toEqual(["automatic", "unset", "unset"]);
    expect(live.find((value) => value.name.endsWith("/unset")).buildConfig).toEqual({ onDeployUpdatePolicy: {} });
  });

  it("fails and names a function still without the policy after every round, with the provider's message", async () => {
    const api = fakeApi(functions, { keepsAutomatic: ["unset"], dropsPolicyOnce: ["unset"] });
    await expect(pinOnDeployBaseImage({ names, parent, request: api.request, wait: api.wait }))
      .rejects.toThrow("Functions are not on on-deploy base image updates: unset: update rolled back");
    expect(patches(api.calls).filter((call) => call.url.endsWith("/unset"))).toHaveLength(POLICY_ROUNDS);
  });
});

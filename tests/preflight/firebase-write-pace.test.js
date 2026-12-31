import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { paceFunctionWrites, writePace } from "../../scripts/lib/firebase-write-pace.mjs";

const require = createRequire(import.meta.url);

async function startsOf(count, nextWrite = () => 0) {
  let clock = 0;
  const waits = [], starts = [];
  const turn = writePace({ now: () => clock, wait: async ms => { waits.push(ms); } });
  for (let at = 0; at < count; at++) {
    clock += nextWrite(at);
    const before = waits.length;
    await turn();
    starts.push(clock + (waits.length > before ? waits.at(-1) : 0));
  }
  return { starts, waits };
}
const busiestMinute = starts => Math.max(...starts.map(from => starts.filter(at => at >= from && at < from + 60_000).length));

describe("function write pace", () => {
  it.each([["all at once", () => 0], ["one each 300 ms", () => 300], ["in bursts", at => at % 40 ? 0 : 25_000]])(
    "starts 197 writes %s with at most 55 in any minute", async (_, nextWrite) => {
      const { starts } = await startsOf(197, nextWrite);
      expect(starts).toHaveLength(197);
      expect(busiestMinute(starts)).toBe(55);
    });

  it("lets 55 writes start with no wait and holds the next one for the rest of the minute", async () => {
    expect((await startsOf(55, () => 100)).waits).toEqual([]);
    expect((await startsOf(56, () => 100)).waits).toEqual([60_000 - 55 * 100]);
  });

  it("goes on without a pace when firebase-tools has no such functions", () => {
    const said = [], api = { updateFunction: () => "written" };
    paceFunctionWrites(() => api, undefined, line => said.push(line));
    expect(api.updateFunction()).toBe("written");
    paceFunctionWrites(() => { throw new Error("Cannot find module"); }, undefined, line => said.push(line));
    expect(said).toEqual([expect.stringContaining("no createFunction, deleteFunction"), expect.stringContaining("Cannot find module")]);
  });
});

describe("the pinned firebase-tools", () => {
  const api = require("firebase-tools/lib/gcp/cloudfunctionsv2.js");
  const original = { ...api };
  afterEach(() => { Object.assign(api, original); vi.restoreAllMocks(); });

  it("takes a turn for each create, update and delete of a release, and for each repeat", async () => {
    const { Client } = require("firebase-tools/lib/apiv2.js");
    const { Fabricator } = require("firebase-tools/lib/deploy/functions/release/fabricator.js");
    const { QueueExecutor } = require("firebase-tools/lib/deploy/functions/release/executor.js");
    const { SourceTokenScraper } = require("firebase-tools/lib/deploy/functions/release/sourceTokenScraper.js");
    const calls = [], said = [];
    for (const method of ["post", "patch", "delete"]) {
      let status = 429;
      vi.spyOn(Client.prototype, method).mockImplementation(async () => {
        calls.push(method);
        const refusal = Object.assign(new Error(`HTTP Error: ${status}`), { context: { response: { statusCode: status } } });
        status = 400;
        throw refusal;
      });
    }
    paceFunctionWrites(require, async () => { calls.push("turn"); }, line => said.push(line));
    const executor = new QueueExecutor({ retries: 1, backoff: 1 });
    const release = new Fabricator({ functionExecutor: executor, runFunctionExecutor: executor, executor, projectId: "demo", projectNumber: "1",
      appEngineLocation: "us-central1", sources: { default: { storage: { "us-central1": { bucket: "source", object: "source.zip" } } } } });
    const endpoint = { id: "health", project: "demo", region: "us-central1", platform: "gcfv2", codebase: "default", entryPoint: "health",
      runtime: "nodejs22", httpsTrigger: {} };

    await expect(release.createV2Function(endpoint, new SourceTokenScraper())).rejects.toThrow();
    await expect(release.updateV2Function(endpoint, new SourceTokenScraper())).rejects.toThrow();
    await expect(release.deleteV2Function(endpoint)).rejects.toThrow();

    expect(said).toEqual([]);
    expect(calls).toEqual(["post", "patch", "delete"].flatMap(method => ["turn", method, "turn", method]));
  });
});

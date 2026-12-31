import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { paceFunctionWrites, writePace } from "../../scripts/lib/firebase-write-pace.mjs";

const require = createRequire(import.meta.url);

describe("function write pace", () => {
  it("starts 10 writes at once, spaces the rest, and stays below 60 a minute when requests arrive 6 s late", async () => {
    const starts = [];
    const turn = writePace({ now: () => 0, wait: async ms => { starts.push(ms); } });
    for (let write = 0; write < 197; write++) await turn();
    expect(starts).toEqual(Array.from({ length: 187 }, (_, at) => (at + 1) * 1_250));
    const arrivals = [...Array(10).fill(0), ...starts].map((at, write) => at + (write * 2_377) % 6_000);
    const busiest = Math.max(...arrivals.map(from => arrivals.filter(at => at >= from && at < from + 60_000).length));
    expect(busiest).toBeLessThan(60);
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

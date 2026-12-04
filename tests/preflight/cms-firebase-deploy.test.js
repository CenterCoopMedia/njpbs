import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { readBack } from "../../scripts/read-back-firebase-writes.mjs";
import { changedRules, deployFirebase, indexesUnchanged, readIndexInventory } from "../../scripts/lib/cms-firebase-deploy.mjs";

const quota = "Error: HTTP Error: 429, Quota exceeded for quota metric 'Per project mutation requests'\nFunctions deploy had errors with the following functions:\n\tcmsSaveContent(us-central1)\n";
// Firebase 15.36.0, a whole-codebase deploy with a live Function that the source does not export.
const asked = "\u001b[1m\u001b[31mError:\u001b[39m\u001b[22m The following functions are found in your project but do not exist in your local source code:\n" +
  "\tcmsGetBroadcastSchedule(us-central1)\n\tcmsGetPublishedSettings(us-central1)\n\nAborting because deletion cannot proceed in non-interactive mode.";
const targets = { development: ["njpbs-site-dev", "firebase.dev.json", "dev"], production: ["njpbs-site", "firebase.json", "default"] };

async function release(target, attempts = [], exported = ["health", "cmsSaveContent"], selected = null, rules = undefined, changed = async () => []) {
  const [project, config, codebase] = targets[target], calls = [], waits = [], said = [];
  await deployFirebase({ project, config, codebase, exported, selected, rules, changed, dev: target === "development", say: text => said.push(text),
    wait: async ms => { waits.push(ms); }, deploy: async args => { calls.push(args); return attempts.shift() ?? { ok: true }; } });
  return { calls, waits, said, only: calls.map(args => args[7]) };
}

describe("CMS Firebase deploy", () => {
  it("deploys only the rules parts that differ from the live release, and none when all are live", async () => {
    expect((await release("production", [], undefined, null, ["storage"])).only).toEqual(["storage", "functions"]);
    expect((await release("production", [], undefined, null, [])).only).toEqual(["functions"]);
  });

  it("completes the rules only when each deployed part reads back equal to its file", async () => {
    const reads = [];
    const settling = async parts => { reads.push(parts); return reads.length < 3 ? ["firestore:indexes"] : []; };
    const run = await release("production", [], undefined, null, ["firestore:rules", "firestore:indexes"], settling);
    expect(reads).toEqual(Array(3).fill(["firestore:rules", "firestore:indexes"]));
    expect(run.waits).toEqual([5_000, 5_000]);
    expect(run.said).toContain("Read back the live firestore:rules, firestore:indexes: each equals its file");
    expect((await release("production", [], undefined, null, [], async () => { throw new Error("no read"); })).only).toEqual(["functions"]);
  });

  it("reads every page of the live indexes and field overrides", async () => {
    const group = "projects/p/databases/(default)/collectionGroups";
    const pages = {
      "/collectionGroups/-/indexes": { indexes: [{ name: "a" }], nextPageToken: "n 2" },
      "/collectionGroups/-/indexes?pageToken=n%202": { indexes: [{ name: "b" }] },
      [`/collectionGroups/-/fields?filter=${encodeURIComponent("indexConfig.usesAncestorConfig=false OR ttlConfig:*")}`]:
        { fields: [{ name: `${group}/__default__/fields/*` }], nextPageToken: "f2" },
      [`/collectionGroups/-/fields?filter=${encodeURIComponent("indexConfig.usesAncestorConfig=false OR ttlConfig:*")}&pageToken=f2`]:
        { fields: [{ name: `${group}/events/fields/purgeAt` }] },
    };
    const read = async path => { if (!pages[path]) throw new Error(`unexpected ${path}`); return pages[path]; };
    expect(await readIndexInventory(read)).toEqual({ indexes: [{ name: "a" }, { name: "b" }],
      fields: [{ name: `${group}/events/fields/purgeAt` }] });
  });

  it("finds the indexes unchanged by the rules firebase deploy applies, and changed when one differs", () => {
    const group = "projects/p/databases/(default)/collectionGroups";
    const file = { indexes: [{ collectionGroup: "jobs", queryScope: "COLLECTION",
      fields: [{ fieldPath: "state", order: "ASCENDING" }, { fieldPath: "expiresAt", order: "ASCENDING" }] }],
    fieldOverrides: [{ collectionGroup: "events", fieldPath: "purgeAt", ttl: true, indexes: [] }] };
    // As the Admin API lists them: an implicit __name__ field and a TTL config.
    const indexes = [{ name: `${group}/jobs/indexes/a`, queryScope: "COLLECTION", state: "READY",
      fields: [{ fieldPath: "state", order: "ASCENDING" }, { fieldPath: "expiresAt", order: "ASCENDING" }, { fieldPath: "__name__", order: "ASCENDING" }] }];
    const fields = [{ name: `${group}/events/fields/purgeAt`, indexConfig: { indexes: [] }, ttlConfig: { state: "ACTIVE" } }];
    expect(indexesUnchanged({ file, indexes, fields })).toBe(true);
    expect(indexesUnchanged({ file, indexes: [], fields })).toBe(false);
    expect(indexesUnchanged({ file: { ...file, fieldOverrides: [] }, indexes, fields })).toBe(false);
    expect(indexesUnchanged({ file: { ...file, indexes: [] }, indexes, fields })).toBe(false);
    // After a deploy without --force, entries the file no longer names stay live; every file entry must be live.
    expect(indexesUnchanged({ file: { indexes: [], fieldOverrides: [] }, indexes, fields, retained: true })).toBe(true);
    expect(indexesUnchanged({ file, indexes: [], fields, retained: true })).toBe(false);
    expect(indexesUnchanged({ file, indexes, fields: [], retained: true })).toBe(false);
  });

  it.each([
    ["development", "firestore:rules,firestore:indexes"],
    ["production", "firestore:rules,firestore:indexes,storage"],
  ])("deploys the whole codebase on %s, so Firebase skips unchanged Functions", async (target, rules) => {
    const [project, config] = targets[target];
    const { calls } = await release(target);
    expect(calls).toEqual([
      ["firebase", "deploy", "--project", project, "--config", config, "--only", rules, "--non-interactive"],
      ["firebase", "deploy", "--project", project, "--config", config, "--only", "functions", "--non-interactive"],
    ]);
  });

  it.each([
    ["development", "functions:dev:cmsSaveContent"],
    ["production", "functions:cmsSaveContent"],
  ])("deploys only the selected Functions by name on %s", async (target, named) => {
    expect((await release(target, [], undefined, ["cmsSaveContent"])).only.slice(1)).toEqual([named]);
    expect((await release(target, [], undefined, [])).only).toHaveLength(1);
  });

  it.each([
    ["development", "functions:dev:health,functions:dev:cmsSaveContent"],
    ["production", "functions:health,functions:cmsSaveContent"],
  ])("names each export on %s when Firebase would delete a live Function, and deletes nothing", async (target, named) => {
    const { calls, only, said } = await release(target, [{ ok: true }, { ok: false, log: asked, error: new Error("exited 1") }]);
    expect(only.slice(1)).toEqual(["functions", named]);
    expect(said).toEqual(["Read back the live firestore:rules, firestore:indexes" + (target === "production" ? ", storage" : "") + ": each equals its file",
      "Live Functions that the source does not export: cmsGetBroadcastSchedule, cmsGetPublishedSettings. They stay; each export is deployed by name."]);
    expect(calls.flat()).not.toContain("--force");
    expect(calls.flat().join(" ")).not.toContain("functions:delete");
  });

  it("repeats only the Functions a provider limit left", async () => {
    const { only, waits } = await release("production", [{ ok: true }, { ok: false, log: quota, error: new Error("exited 1") }]);
    expect(only).toEqual(["firestore:rules,firestore:indexes,storage", "functions", "functions:cmsSaveContent"]);
    expect(waits).toEqual([60_000]);
  });

  it("stops on a failure that no repeat can change, before Functions when the rules failed", async () => {
    const refused = new Error("firebase deploy exited 1");
    await expect(release("production", [{ ok: false, log: "Error: Permission denied", error: refused }])).rejects.toBe(refused);
  });

  it("stops when the named deploy still fails", async () => {
    const refused = new Error("firebase deploy exited 1");
    await expect(release("production", [{ ok: true }, { ok: false, log: asked, error: new Error("exited 1") }, { ok: false, log: "Error: Permission denied", error: refused }]))
      .rejects.toBe(refused);
  });

  it("refuses a source with no Function instead of deploying nothing by name", async () => {
    await expect(release("production", [{ ok: true }, { ok: false, log: asked, error: new Error("exited 1") }], [])).rejects.toThrow("The source exports no Function");
  });

  it("completes a workflow rules deploy only when the live rules read back equal to the file", async () => {
    const file = readFileSync("firestore.rules", "utf8"), sources = ["old rules", file], waits = [], said = [];
    const client = { request: async ({ url }) => ({ data: url.endsWith("/releases?pageSize=100")
      ? { releases: [{ name: "projects/p/releases/cloud.firestore", rulesetName: "projects/p/rulesets/r" }] }
      : { source: { files: [{ content: sources.shift() }] } } }) };
    await readBack(["rules", "p", "firebase.dev.json", "firestore:rules"], { client, wait: async ms => { waits.push(ms); }, say: text => said.push(text) });
    expect(sources).toEqual([]);
    expect(waits).toEqual([5_000]);
    expect(said).toEqual(["Read back the live firestore:rules: each equals its file"]);
    await expect(readBack(["rules", "p", "firebase.dev.json", "firestore:rule"], { client })).rejects.toThrow("Unknown rules part: firestore:rule");
  });

  it("completes a workflow cleanup policy only when the repository shows 7 days", async () => {
    const answers = [{}, { cleanupPolicies: { "firebase-functions-cleanup": { condition: { tagState: "ANY", olderThan: "604800s" } } } }];
    const urls = [], waits = [];
    const client = { request: async ({ url }) => { urls.push(url); return { data: answers.shift() }; } };
    await readBack(["cleanup-policy", "p"], { client, wait: async ms => { waits.push(ms); }, say: () => {} });
    expect(waits).toEqual([5_000]);
    expect(urls[0]).toBe("https://artifactregistry.googleapis.com/v1/projects/p/locations/us-central1/repositories/gcf-artifacts");
    await expect(readBack(["cleanup-policy"], { client })).rejects.toThrow("Usage:");
  });

  it("reads back every rules and cleanup policy write of the staging workflow", () => {
    const steps = Object.values(parse(readFileSync(".github/workflows/cms-staging-deploy.yml", "utf8")).jobs).flatMap(job => job.steps ?? []);
    const writes = steps.filter(step => /firebase deploy[\s\S]*--only "\$CMS_TARGET_FIREBASE_RULES"|artifacts:setpolicy/.test(step.run ?? ""));
    expect(writes.map(step => step.name)).toEqual(["Configure functions artifact cleanup", "Deploy Firebase rules and indexes before the preview pause",
      "Deploy Firebase rules, indexes, and functions", "Deploy Firestore and Storage rules without Functions"]);
    for (const step of writes) expect(step.run, step.name).toContain('node "$RUNNER_TEMP/release-gate/scripts/read-back-firebase-writes.mjs"');
  });

  it("stops a rules readback on a read the provider refuses, and counts it as a change only before a deploy", async () => {
    const refused = Object.assign(new Error("HTTP 403"), { response: { status: 403 } });
    const client = { request: async () => { throw refused; } };
    await expect(readBack(["rules", "p", "firebase.dev.json", "firestore:rules"], { client, wait: async () => {}, say: () => {} })).rejects.toThrow("HTTP 403");
    expect(await changedRules({ client, project: "p", config: "firebase.dev.json", parts: ["firestore:rules"], unreadIsChanged: true, log: () => {} }))
      .toEqual(["firestore:rules"]);
  });

  it("finds the indexes unchanged before a deploy when a live index the file no longer names stays (#1240)", async () => {
    // A deploy without --force keeps that index, so counting it as a change would deploy the indexes at every release.
    const dir = mkdtempSync(join(tmpdir(), "cms-indexes-")), group = "projects/p/databases/(default)/collectionGroups";
    const fields = [{ fieldPath: "state", order: "ASCENDING" }, { fieldPath: "expiresAt", order: "ASCENDING" }];
    writeFileSync(join(dir, "firestore.indexes.json"), JSON.stringify({ indexes: [{ collectionGroup: "jobs", queryScope: "COLLECTION", fields }] }));
    writeFileSync(join(dir, "firebase.json"), JSON.stringify({ firestore: { rules: "firestore.rules", indexes: join(dir, "firestore.indexes.json") } }));
    // As the Admin API lists them, with the implicit __name__ field.
    const listed = [...fields, { fieldPath: "__name__", order: "ASCENDING" }];
    const live = [{ name: `${group}/jobs/indexes/a`, queryScope: "COLLECTION", state: "READY", fields: listed },
      { name: `${group}/removed/indexes/b`, queryScope: "COLLECTION", state: "READY", fields: listed }];
    const client = { request: async ({ url }) => ({ data: url.includes("/indexes") ? { indexes: live } : {} }) };
    expect(await changedRules({ client, project: "p", config: join(dir, "firebase.json"), parts: ["firestore:indexes"], unreadIsChanged: true,
      log: () => {} })).toEqual([]);
  });

  it("runs the staging readback from the trusted checkout, which holds every file the helper imports", () => {
    const firebase = parse(readFileSync(".github/workflows/cms-staging-deploy.yml", "utf8")).jobs.firebase.steps;
    const sparse = firebase.find(step => step.with?.path === ".release-gate").with["sparse-checkout"].trim().split("\n");
    const files = new Set(), pending = ["scripts/read-back-firebase-writes.mjs"];
    while (pending.length) {
      const file = pending.pop();
      if (files.has(file)) continue;
      files.add(file);
      for (const [, path] of readFileSync(file, "utf8").matchAll(/(?:from |import\()"(\.{1,2}\/[^"]+)"/g)) pending.push(normalize(join(dirname(file), path)));
    }
    expect([...files].filter(file => !sparse.includes(file))).toEqual([]);
  });
});

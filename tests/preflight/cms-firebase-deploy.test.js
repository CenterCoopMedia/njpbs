import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readBack } from "../../scripts/read-back-firebase-writes.mjs";
import { changedRules, deployFirebase, indexesAnswer, indexesUnchanged, indexQuery, readIndexInventory } from "../../scripts/lib/cms-firebase-deploy.mjs";
import { planFirebaseFunctions } from "../../scripts/lib/functions-deploy-inventory.mjs";
import { requireFunctionTargets } from "../../scripts/lib/functions-deploy-selection.mjs";
import { discoveryQueries } from "../../functions/lib/media-discovery-query.js";

const quota = "Error: HTTP Error: 429, Quota exceeded for quota metric 'Per project mutation requests'\nFunctions deploy had errors with the following functions:\n\tcmsSaveContent(us-central1)\n";
const retrying = ["health", "onAlignmentAudioOwnerWrite", "onTranscriptAudioOwnerWrite"];
const targets = { development: ["njpbs-site-dev", "firebase.dev.json", "dev"], production: ["njpbs-site", "firebase.json", "default"] };
const eventType = "google.cloud.firestore.document.v1.written";

async function release(target, attempts = [], exported = ["health", "cmsSaveContent"], selected = null, rules = undefined, changed = async () => [],
  checkForced = async () => {}, inventory = []) {
  const [project, config, codebase] = targets[target], calls = [], waits = [], said = [];
  const manifest = exported.map(name => ({ name, region: "us-central1", platform: "gcfv2",
    ...(retrying.includes(name) && name !== "health" ? { eventType, retry: true } : {}) }));
  const functions = planFirebaseFunctions({ project, codebase, targets: selected ?? exported, manifest, inventory });
  await deployFirebase({ project, config, codebase, functions, rules, changed, dev: target === "development", say: text => said.push(text),
    answered: async () => { calls.push(["answered"]); },
    checkForced: async names => { calls.push(["checked", ...names]); await checkForced(names); },
    wait: async ms => { waits.push(ms); }, deploy: async args => { calls.push(args); return attempts.shift() ?? { ok: true }; } });
  return { calls, waits, said, only: calls.filter(args => args[0] === "firebase").map(args => args[7]) };
}

describe("CMS Firebase deploy", () => {
  it("deploys only the rules parts that differ from the live release, and none when all are live", async () => {
    expect((await release("production", [], undefined, [], ["storage"])).only).toEqual(["storage"]);
    expect((await release("production", [], undefined, [], [])).only).toEqual([]);
  });

  it("completes the rules only when each deployed part reads back equal to its file", async () => {
    const reads = [];
    const settling = async parts => { reads.push(parts); return reads.length < 3 ? ["firestore:indexes"] : []; };
    const run = await release("production", [], undefined, null, ["firestore:rules", "firestore:indexes"], settling);
    expect(reads).toEqual(Array(3).fill(["firestore:rules", "firestore:indexes"]));
    expect(run.waits).toEqual([5_000, 5_000]);
    expect(run.said).toContain("Read back the live firestore:rules, firestore:indexes: each equals its file");
    expect((await release("production", [], undefined, [], [], async () => { throw new Error("no read"); })).only).toEqual([]);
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
    ["development", "firestore:rules,firestore:indexes", "functions:dev:health,functions:dev:cmsSaveContent"],
    ["production", "firestore:rules,firestore:indexes,storage", "functions:health,functions:cmsSaveContent"],
  ])("plans all exports by name for a first deploy on %s", async (target, rules, only) => {
    const [project, config] = targets[target];
    const { calls } = await release(target);
    expect(calls).toEqual([
      ["firebase", "deploy", "--project", project, "--config", config, "--only", rules, "--non-interactive"],
      ["answered"],
      ["firebase", "deploy", "--project", project, "--config", config, "--only", only, "--non-interactive"],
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
  ])("leaves live Functions outside the plan on %s", async (target, named) => {
    const [project, , codebase] = targets[target];
    const inventory = [{ name: `projects/${project}/locations/us-central1/functions/cmsGetBroadcastSchedule`,
      platform: "gcfv2", labels: { "firebase-functions-codebase": codebase } }];
    const { calls, only } = await release(target, [], undefined, null, undefined, undefined, undefined, inventory);
    expect(only.slice(1)).toEqual([named]);
    expect(calls.flat()).not.toContain("--force");
    expect(calls.flat().join(" ")).not.toContain("functions:delete");
  });

  it("repeats only the Functions a provider limit left", async () => {
    const { only, waits } = await release("production", [{ ok: true }, { ok: false, log: quota, error: new Error("exited 1") }]);
    expect(only).toEqual(["firestore:rules,firestore:indexes,storage", "functions:health,functions:cmsSaveContent", "functions:cmsSaveContent"]);
    expect(waits).toEqual([60_000]);
  });

  it("stops on a failure that no repeat can change, before Functions when the rules failed", async () => {
    const refused = new Error("firebase deploy exited 1");
    await expect(release("production", [{ ok: false, log: "Error: Permission denied", error: refused }])).rejects.toBe(refused);
  });

  it("stops when the named deploy still fails", async () => {
    const refused = new Error("firebase deploy exited 1");
    await expect(release("production", [{ ok: true }, { ok: false, log: "Error: Permission denied", error: refused }]))
      .rejects.toBe(refused);
  });

  it("refuses a source with no Function instead of deploying nothing by name", async () => {
    await expect(release("production", [], [])).rejects.toThrow("The source exports no Function");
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

  it("plans the new failure policies before deployment and deploys each Function once", async () => {
    const inventory = [{ name: "projects/njpbs-site-dev/locations/us-central1/functions/onAlignmentAudioOwnerWrite",
      platform: "gcfv2", eventType, eventTrigger: { retryPolicy: "RETRY_POLICY_RETRY" },
      labels: { "firebase-functions-codebase": "dev" } }];
    const { calls } = await release("development", [], retrying, null, undefined, undefined, undefined, inventory);
    const deploy = (only, ...force) => ["firebase", "deploy", "--project", "njpbs-site-dev", "--config", "firebase.dev.json", "--only", only, ...force, "--non-interactive"];
    expect(calls.slice(2)).toEqual([
      ["checked", "onTranscriptAudioOwnerWrite"],
      deploy("functions:dev:onTranscriptAudioOwnerWrite", "--force"),
      deploy("functions:dev:health,functions:dev:onAlignmentAudioOwnerWrite"),
    ]);
  });

  it("rechecks the deletion guard and retries just the remaining forced target", async () => {
    const limit = { ok: false, log: quota.replace("cmsSaveContent", "dev:onTranscriptAudioOwnerWrite") };
    const selected = await release("development", [{ ok: true }, limit], retrying);
    expect(selected.only.slice(1)).toEqual([
      "functions:dev:onAlignmentAudioOwnerWrite,functions:dev:onTranscriptAudioOwnerWrite",
      "functions:dev:onTranscriptAudioOwnerWrite",
      "functions:dev:health",
    ]);
    expect(selected.calls.filter(args => args.includes("--force")).length).toBe(2);
    expect(selected.calls.filter(args => args[0] === "checked")).toEqual([
      ["checked", "onAlignmentAudioOwnerWrite", "onTranscriptAudioOwnerWrite"],
      ["checked", "onTranscriptAudioOwnerWrite"],
    ]);
  });

  it("stops before a forced deploy when the live inventory shows an endpoint the source does not deploy", async () => {
    const deletes = new Error("Functions deployment would delete or rename a live function");
    const run = release("development", [], retrying, null, undefined, async () => [], async () => { throw deletes; });
    await expect(run).rejects.toBe(deletes);
  });

  it("refuses retry output that names a Function outside the current batch", async () => {
    const error = new Error("outside the plan");
    const outside = { ok: false, log: quota.replace("cmsSaveContent", "dev:health"), error };
    await expect(release("development", [{ ok: true }, outside], retrying, ["onTranscriptAudioOwnerWrite"])).rejects.toBe(error);
  });

  it.each(["secret_versions_unread", "function_graph_unavailable"])("refuses to plan when %s", all => {
    expect(() => requireFunctionTargets({ all, targets: ["health"] })).toThrow(`Cannot plan Functions deployment: ${all}`);
  });

  it("rejects a planned endpoint change before the rules or Functions deploy", async () => {
    const live = { name: "projects/njpbs-site/locations/us-east1/functions/health", platform: "gcfv2" };
    await expect(release("production", [], undefined, null, undefined, undefined, undefined, [live]))
      .rejects.toThrow("Functions deployment would delete or rename a live function");
  });
});

describe("Firestore index queries", () => {
  const dir = mkdtempSync(join(tmpdir(), "cms-index-queries-"));
  const index = (collectionGroup, fields, queryScope = "COLLECTION") => ({ collectionGroup, queryScope, fields });
  const indexes = [index("jobs", [{ fieldPath: "state", order: "ASCENDING" }, { fieldPath: "expiresAt", order: "DESCENDING" }]),
    index("posts", [{ fieldPath: "tags", arrayConfig: "CONTAINS" }, { fieldPath: "date", order: "DESCENDING" }], "COLLECTION_GROUP")];
  writeFileSync(join(dir, "firestore.indexes.json"), JSON.stringify({ indexes }));
  writeFileSync(join(dir, "firebase.json"), JSON.stringify({ firestore: { indexes: join(dir, "firestore.indexes.json") } }));
  const refused = (status, message) => Object.assign(new Error(`status ${status}`), { response: { status, data: [{ error: { message } }] } });
  const building = refused(400, "The query requires an index. That index is currently building and cannot be used yet.");
  async function run(answers) {
    const asked = [], waits = [], said = [];
    const request = async ({ data: { structuredQuery } }) => {
      const group = structuredQuery.from[0].collectionId, answer = answers[group].shift();
      asked.push(structuredQuery);
      if (answer instanceof Error) throw answer;
      return { data: answer };
    };
    const done = indexesAnswer({ client: { request }, project: "p", config: join(dir, "firebase.json"), wait: async ms => { waits.push(ms); }, say: text => said.push(text) });
    return { error: await done.then(() => null, error => error), groups: asked.map(query => query.from[0].collectionId), asked, waits, said };
  }
  const served = [{ readTime: "2026-12-31T00:00:00Z" }];

  it("asks each index at once and asks again only the ones that Firestore still builds", async () => {
    const { error, groups, asked, waits, said } = await run({ jobs: [served], posts: [building, building, served] });
    expect(error).toBeNull();
    expect(groups).toEqual(["jobs", "posts", "posts", "posts"]);
    expect(waits).toEqual([5_000, 5_000]);
    expect(said).toEqual(["Firestore still builds 1 of 2 indexes: posts (tags CONTAINS, date DESCENDING) COLLECTION_GROUP", "Firestore answered a query on each of 2 indexes"]);
    expect(asked[0].orderBy).toEqual([{ field: { fieldPath: "state" }, direction: "ASCENDING" }, { field: { fieldPath: "expiresAt" }, direction: "DESCENDING" }]);
    expect(asked[1]).toMatchObject({ from: [{ collectionId: "posts", allDescendants: true }], where: { compositeFilter: { filters: [{ fieldFilter: { field: { fieldPath: "tags" }, op: "ARRAY_CONTAINS" } }] } } });
  });

  it.each([
    ["a missing index", refused(400, "The query requires an index. You can create it here"), "The query requires an index. You can create it here"],
    ["a refused account", refused(403, "Missing permissions"), "Missing permissions"],
    ["an answer without a result", [], "no query result"],
  ])("stops at once on %s and names the index", async (_, answer, reason) => {
    const { error, groups, waits } = await run({ jobs: [answer], posts: [served] });
    expect(error.message).toBe(`The Firestore index jobs (state ASCENDING, expiresAt DESCENDING) COLLECTION did not answer its query: ${reason}`);
    expect(groups).toEqual(["jobs", "posts"]);
    expect(waits).toEqual([]);
  });

  it("asks again after a provider fault", async () => {
    const { error, waits } = await run({ jobs: [refused(503, "unavailable"), served], posts: [served, served] });
    expect(error).toBeNull();
    expect(waits).toEqual([2_000]);
  });

  it("asks an index with an array field in the middle as the live media search does", () => {
    const filters = [], sorted = [];
    const recorder = { collection: () => recorder, select: () => recorder, limit: () => recorder,
      where: (field, op) => { filters.push([field, { "==": "EQUAL", "array-contains": "ARRAY_CONTAINS" }[op]]); return recorder; },
      orderBy: (field, direction) => { sorted.push([typeof field === "string" ? field : "__name__", direction === "asc" ? "ASCENDING" : "DESCENDING"]); return recorder; } };
    discoveryQueries(recorder, { owners: null, kinds: null, terms: null, sort: "name", direction: "asc", limit: 1 });
    const { indexes: declared } = JSON.parse(readFileSync("firestore.indexes.json", "utf8"));
    const search = declared.map(indexQuery).find(query => query.from[0].collectionId === "media_assets" &&
      JSON.stringify(query.orderBy.map(row => [row.field.fieldPath, row.direction])) === JSON.stringify(sorted));
    expect(search.where.compositeFilter.filters.map(({ fieldFilter }) => [fieldFilter.field.fieldPath, fieldFilter.op])).toEqual(filters);
  });

  it("has a query for each index of the repository, with no sort field before the array field", () => {
    const { indexes: declared } = JSON.parse(readFileSync("firestore.indexes.json", "utf8"));
    for (const entry of declared) {
      const { where, orderBy } = indexQuery(entry), array = entry.fields.findIndex(field => field.arrayConfig);
      expect(where?.compositeFilter.filters.length ?? 0).toBe(array + 1);
      expect(orderBy).toHaveLength(entry.fields.length - array - 1);
    }
  });
});

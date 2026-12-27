import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configurationFingerprint, fingerprintFunctionGraph, fingerprintInputs, fingerprintPaths, functionGraphSource, readCommittedBlobs, RECEIPT_INPUT_PATHS, startReceipt, completeReceipt } from "../../scripts/lib/cms-component-receipt.mjs";
import { closureChanges, gitSelectionSource, plannedUpdates } from "../../scripts/lib/functions-deploy-selection.mjs";
import { INDEPENDENT_INPUTS } from "../../scripts/lib/deployment-components.mjs";
import { functionDeploymentPhase, selectedFunctionNames } from "../../scripts/deploy-cms-function-batches.mjs";
import { contractInputs, contractRecipe } from "../../scripts/lib/functions-contracts.mjs";
import { cloudWakeConfigurationFingerprint, decideRelease, deploymentVariablesFingerprint, functionSourceProof,
  runtimeParameterChanges } from "../../scripts/lib/cms-release-plan.mjs";

const directories = [];
afterEach(() => directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })));
function repository() {
  const cwd = mkdtempSync(join(tmpdir(), "cms-graph-"));
  directories.push(cwd);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (path, source) => { mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), source); };
  git("init", "-q");
  write("functions/package.json", '{"dependencies":{}}');
  write("functions/index.js", 'lazyExport("health", "./health");\nlazyExport("cmsPreview", "./preview");\nlazyExport("cmsPreviewStatus", "./preview");\n');
  write("functions/health.js", 'exports.health = require("./lib/shared");');
  write("functions/preview.js", 'exports.cmsPreview = require("./lib/shared"); exports.cmsPreviewStatus = "CMS_PREVIEW_RENDERER_SHA";');
  write("functions/lib/shared.js", 'module.exports = 1;');
  write("config/functions-configuration.json", '{"inputs":{},"parameters":{},"secrets":{},"provider":{}}');
  const commit = () => { git("add", "."); git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture"); return git("rev-parse", "HEAD"); };
  return { cwd, write, commit, graph: sha => fingerprintFunctionGraph(sha, { cwd }) };
}

async function releaseInputs(before, after, cwd) {
  const deps = { cwd, includeRuntimeInputs: true };
  const [prior, target, oldFingerprint, functionsFingerprint] = await Promise.all([
    fingerprintFunctionGraph(before, deps), fingerprintFunctionGraph(after, deps),
    fingerprintInputs(before, "functions", deps), fingerprintInputs(after, "functions", deps),
  ]);
  const configurationFingerprint = "b".repeat(64);
  const rendererFingerprint = "c".repeat(64);
  const funcs = { inventoryFingerprint: "d".repeat(64) };
  const renderer = { rendererSha: before };
  const receipt = mutation => ({ schemaVersion: 1, state: "complete", mutation });
  return {
    prior, target,
    plan: {
      deploySha: after, functionGraph: target.graph, sourceProof: functionSourceProof(prior, target, prior.graph),
      functionsFingerprint, configurationFingerprint, rendererFingerprint, rendererGraphAvailable: true,
      renderFingerprint: configurationFingerprint, receiptRenderFingerprint: configurationFingerprint,
      liveFunctionsIdentities: funcs, liveRendererIdentities: renderer,
      functionsReceipt: receipt({ sourceSha: before, inputFingerprint: oldFingerprint, configurationFingerprint,
        functionGraph: prior.graph, providerIdentities: funcs }),
      rendererReceipt: receipt({ sourceSha: before, inputFingerprint: rendererFingerprint, providerIdentities: renderer }),
    },
  };
}

// Edits functions/media-collections.js and its library, and nothing else that a Function contains.
const FUNCTION_EDIT = { before: "489a896edcdef0caaa3f8ce932855e9e9d14e4b5", after: "a51a0b8ddba16d734aa5ddb1b8d13e7d4df3e2ef" };

// A second reading of the committed modules, without esbuild, so an expected target
// list does not come from the graph under test.
function exportsReaching(sha, reaches) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const files = new Set(git("ls-tree", "-r", "--name-only", sha, "--", "functions").split("\n"));
  const sources = new Map(), imports = new Map();
  const read = path => { if (!sources.has(path)) sources.set(path, git("show", `${sha}:${path}`)); return sources.get(path); };
  const resolve = (from, specifier) => {
    const base = join(dirname(from), specifier);
    return [base, `${base}.js`, `${base}.json`, `${base}.mjs`, join(base, "index.js")].find(path => files.has(path));
  };
  const edges = path => {
    if (!imports.has(path)) imports.set(path, path.endsWith(".json") ? [] : [...read(path)
      .matchAll(/(?:require\(|import\(|from\s+|import\s+)\s*["'](\.[^"']+)["']/g)].map(match => resolve(path, match[1])).filter(Boolean));
    return imports.get(path);
  };
  const index = read("functions/index.js");
  return [...index.matchAll(/^lazyExport\("(\w+)", "(\.\/[^"]+)"/gm)].filter(([, , specifier]) => {
    const seen = new Set(), queue = [resolve("functions/index.js", specifier)];
    while (queue.length) {
      const path = queue.pop();
      if (seen.has(path)) continue;
      seen.add(path);
      queue.push(...edges(path));
    }
    return [...seen].some(path => reaches(path, read));
  }).map(([, name]) => name).sort();
}

describe("committed Functions module graph", () => {
  it("replays the November 19 rollout from both committed sources", async () => {
    const { before, after, removedVariable, count } =
      JSON.parse(readFileSync(new URL("../fixtures/cms-functions-nov-19.json", import.meta.url), "utf8"));
    const { plan, target } = await releaseInputs(before, after);
    const table = JSON.parse(execFileSync("git", ["show", `${before}:config/functions-configuration.json`], { encoding: "utf8" }));
    const nextTable = JSON.parse(execFileSync("git", ["show", `${after}:config/functions-configuration.json`], { encoding: "utf8" }));
    expect(table.inputs[removedVariable].variable).toBe(removedVariable);
    expect(nextTable.inputs[removedVariable].variable).toBeUndefined();
    const manifest = Object.keys(target.graph.exports).sort();
    expect(manifest).toHaveLength(count);
    // The run log records equality outcomes. The GitHub Variables values and
    // provider payloads are not part of the replay data.
    const edge = "e".repeat(64);
    const wake = { environment: "production", enabled: true };
    const variables = { [removedVariable]: nextTable.inputs[removedVariable].default };
    const oldVariableNames = [...new Set(Object.values(table.inputs).map(row => row.variable).filter(Boolean))].sort();
    const oldVariablesFingerprint = configurationFingerprint({ variables: JSON.stringify(Object.fromEntries(
      oldVariableNames.map(key => [key, variables[key] ?? ""]))) });
    plan.functionsReceipt.mutation.variablesFingerprint = oldVariablesFingerprint;
    plan.functionsReceipt.mutation.configurationFingerprint = cloudWakeConfigurationFingerprint(edge, wake, oldVariablesFingerprint);
    const variablesFingerprint = deploymentVariablesFingerprint(JSON.stringify(variables));
    expect(variablesFingerprint).not.toBe(oldVariablesFingerprint);
    const result = decideRelease({ ...plan, variablesFingerprint, manifestNames: manifest, runtimeChanges: {},
      configurationFingerprint: cloudWakeConfigurationFingerprint(edge, wake, variablesFingerprint),
      baselineConfigurationFingerprint: plan.functionsReceipt.mutation.configurationFingerprint });
    expect(result).toMatchObject({ functionDeployTargets: "all", releaseReason: "functions_configuration_changed" });
    expect(result.functionReasons).toEqual(Object.fromEntries(manifest.map(name => [name, ["functions_configuration_changed"]])));
    expect(selectedFunctionNames(manifest, result.functionDeployTargets)).toEqual(manifest);
  });

  // A renderer rollout selects these exports, so a reader outside the set would keep the old pin.
  it("selects each export that reaches the renderer pin at this commit", async () => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const selected = (await fingerprintFunctionGraph(head, { includeRuntimeInputs: true })).rendererReaders.sort();
    expect(selected.length).toBeGreaterThan(0);
    expect(selected).toEqual(exportsReaching(head, (path, read) => /CMS_PREVIEW_RENDERER_SHA/.test(read(path))));
  });
  it.each([
    'exports.health = process.env.CMS_PREVIEW_RENDERER_SHA;',
    'const { CMS_PREVIEW_RENDERER_SHA: sha } = process.env; exports.health = sha;',
    'const { defineString } = require("firebase-functions/params"); exports.health = defineString("CMS_PREVIEW_RENDERER_SHA");',
    'const read = (env = process.env) => env["CMS_PREVIEW_RENDERER_SHA"]; exports.health = read;',
  ])("adds a Function to the renderer rollout when it starts to read the pin: %s", async source => {
    const repo = repository();
    repo.write("functions/package.json", '{"dependencies":{"firebase-functions":"1"}}');
    const graph = () => fingerprintFunctionGraph(repo.commit(), { cwd: repo.cwd, includeRuntimeInputs: true });
    expect((await graph()).rendererReaders).not.toContain("health");
    repo.write("functions/lib/shared.js", source);
    expect((await graph()).rendererReaders).toContain("health");
  });

  it("skips a variable-list edit when the committed closures and deployed values agree", async () => {
    const repo = repository();
    repo.write("config/functions-configuration.json", '{"inputs":{"TVSS_CALLSIGN":{"variable":"TVSS_CALLSIGN"}},"parameters":{},"secrets":{},"provider":{}}');
    const before = repo.commit();
    repo.write("config/functions-configuration.json", '{"inputs":{"TVSS_CALLSIGN":{"default":"new"}},"parameters":{},"secrets":{},"provider":{}}');
    const { plan, target } = await releaseInputs(before, repo.commit(), repo.cwd);
    const environmentVariables = { TVSS_CALLSIGN: "new" };
    const live = Object.keys(target.graph.exports).map(name => ({ name, serviceConfig: { environmentVariables } }));
    const runtimeChanges = runtimeParameterChanges(live, environmentVariables, target.reads, ["TVSS_CALLSIGN"]);
    expect(plan.functionsFingerprint).not.toBe(plan.functionsReceipt.mutation.inputFingerprint);
    const inputs = { ...plan, variablesFingerprint: "e".repeat(64), runtimeChanges };
    expect(decideRelease({ ...inputs, manifestNames: null }))
      .toMatchObject({ functionDeployTargets: "", releaseReason: "unchanged",
        functionsMutated: false, configurationRequiresRelease: false, previewPaused: false });
    expect(decideRelease({ ...inputs, manifestNames: ["health"] }))
      .toMatchObject({ functionDeployTargets: "all", releaseReason: "function_manifest_mismatch" });
  });

  it("deploys every transitive reader of a changed module and proves literal parameter reads", async () => {
    const repo = repository();
    repo.write("functions/health.js", "exports.health = 42;");
    repo.write("functions/lib/shared.js", "module.exports = () => process.env.TVSS_CALLSIGN;");
    const before = repo.commit();
    repo.write("functions/lib/shared.js", "module.exports = () => process.env.TVSS_CALLSIGN.trim();");
    const { plan, target } = await releaseInputs(before, repo.commit(), repo.cwd);
    expect(target.reads.cmsPreview).toEqual({ keys: ["CMS_PREVIEW_RENDERER_SHA", "TVSS_CALLSIGN"], unknown: false });
    expect(target.reads.health).toEqual({ keys: [], unknown: false });
    expect(decideRelease(plan)).toMatchObject({ functionDeployTargets: "functions:cmsPreview,functions:cmsPreviewStatus",
      functionReasons: { cmsPreview: ["source_closure_changed"], cmsPreviewStatus: ["source_closure_changed"], health: ["unchanged"] } });
    repo.write("functions/health.js", "exports.health = key => process.env[key];");
    const opaque = await fingerprintFunctionGraph(repo.commit(), { cwd: repo.cwd, includeRuntimeInputs: true });
    expect(opaque.reads.health).toEqual({ keys: [], unknown: true });
  });
  it.each([
    ["firestoreRules", "firestore.rules"], ["firestoreIndexes", "firestore.indexes.json"], ["storageRules", "storage.rules"],
  ])("fingerprints %s independently when only %s changes", async (component, file) => {
    const repo = repository();
    repo.write(file, "before");
    repo.write("cms-api/src/index.ts", "export default {};");
    // The CMS API fingerprint discovers bundle inputs from committed Worker sources.
    for (const name of ["wrangler.jsonc", "wrangler.dev.jsonc"]) repo.write(`cms-api/${name}`, '{ "main": "src/index.ts" }\n');
    repo.write("cms-api/tsconfig.json", "{}\n");
    repo.write("package-lock.json", '{ "packages": {} }\n');
    const before = repo.commit(), graph = await repo.graph(before);
    const original = await Promise.all(["functions", "renderer", "cmsApi"].map(name => fingerprintInputs(before, name, { cwd: repo.cwd })));
    const identity = await fingerprintPaths(before, INDEPENDENT_INPUTS[component], { cwd: repo.cwd });
    repo.write(file, "after");
    const after = repo.commit();
    expect(await repo.graph(after)).toEqual(graph);
    expect(await Promise.all(["functions", "renderer", "cmsApi"].map(name => fingerprintInputs(after, name, { cwd: repo.cwd })))).toEqual(original);
    expect(await fingerprintPaths(after, INDEPENDENT_INPUTS[component], { cwd: repo.cwd })).not.toBe(identity);
  });
  it("reads immutable blobs in one byte-framed batch, including embedded headers and Unicode", async () => {
    const repo = repository();
    const source = 'π café\n' + 'a'.repeat(40) + ' blob 3\nabc\n\0';
    repo.write("payload.txt", source);
    const sha = repo.commit();
    const git = (...args) => execFileSync("git", args, { cwd: repo.cwd, encoding: "utf8" }).trim();
    const id = git("rev-parse", `${sha}:payload.txt`);
    expect(await readCommittedBlobs([id, id], { cwd: repo.cwd })).toEqual(new Map([[id, source]]));
    await expect(readCommittedBlobs(["invalid"], { cwd: repo.cwd })).rejects.toThrow();
    await expect(readCommittedBlobs([git("rev-parse", `${sha}^{tree}`)], { cwd: repo.cwd })).rejects.toThrow();
  });
  it("fingerprints shared closures, preview readers, and committed source only", async () => {
    const repo = repository(), a = repo.commit(), first = await repo.graph(a);
    expect(Object.keys(first.exports).sort()).toEqual(["cmsPreview", "cmsPreviewStatus", "health"]);
    expect(first.exports.health.preview).toBe(false);
    expect(first.exports.cmsPreview.preview).toBe(true);
    repo.write("functions/health.js", 'exports.health = 42;');
    expect(await repo.graph(a)).toEqual(first);
    const second = await repo.graph(repo.commit());
    expect(second.exports.health.fingerprint).not.toBe(first.exports.health.fingerprint);
    expect(second.exports.cmsPreview).toEqual(first.exports.cmsPreview);
    repo.write("functions/lib/shared.js", 'module.exports = 2;');
    const third = await repo.graph(repo.commit());
    expect(third.exports.cmsPreview.fingerprint).not.toBe(second.exports.cmsPreview.fingerprint);
    expect(third.exports.cmsPreviewStatus.fingerprint).toBe(third.exports.cmsPreview.fingerprint);
    expect(third.exports.health).toEqual(second.exports.health);
  });

  it("keeps independent receipt graphs isolated from caller mutation", async () => {
    const repo = repository(), sha = repo.commit(), first = await repo.graph(sha);
    const original = structuredClone(first);
    first.globalFingerprint = "0".repeat(64);
    first.exports.health.fingerprint = "0".repeat(64);
    delete first.exports.cmsPreview;
    expect(await repo.graph(sha)).toEqual(original);
  });

  it("keeps the pre-recipe build wrapper outside retained release fingerprints", async () => {
    const repo = repository();
    const fingerprints = async sha => Promise.all([
      fingerprintInputs(sha, "functions", { cwd: repo.cwd }),
      fingerprintInputs(sha, "renderer", { cwd: repo.cwd }),
    ]);
    const before = await fingerprints(repo.commit());
    // PR #201 shipped this wrapper before receipts included any contract build inputs.
    repo.write("scripts/build-functions-contracts.mjs", 'throw new Error("Retained local build wrapper");');
    expect(await fingerprints(repo.commit())).toEqual(before);
  });

  it("fingerprints a committed contract change only for the functions that use it", async () => {
    const repo = repository();
    const file = "packages/content-core/src/example.ts";
    repo.write(contractRecipe, JSON.stringify({ entries: { example: file } }));
    repo.write("package-lock.json", readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"));
    repo.write("functions/health.js", 'exports.health = require("./lib/example");');
    repo.write("config/development-inputs.json", JSON.stringify({ schemaVersion: 1, inputs: {
      CMS_DEV_MEDIA_ORIGIN: { kind: "origin", placeholder: "https://dev-media.example.org", files: [file] },
    } }));
    repo.write(file, 'export const value = "https://dev-media.example.org";');
    const before = repo.commit(), first = await repo.graph(before);
    expect(first).not.toBeNull();
    repo.write(file, 'export const value = "https://committed.fixture.test";');
    expect(await repo.graph(before)).toEqual(first);
    const second = await repo.graph(repo.commit());
    expect(second.exports.health.fingerprint).not.toBe(first.exports.health.fingerprint);
    expect(second.exports.cmsPreview).toEqual(first.exports.cmsPreview);
    const configured = await fingerprintFunctionGraph(before, {
      cwd: repo.cwd, env: { CMS_DEV_MEDIA_ORIGIN: "https://configured.fixture.test" },
    });
    expect(configured.exports.health.fingerprint).not.toBe(first.exports.health.fingerprint);
    expect(configured.exports.cmsPreview).toEqual(first.exports.cmsPreview);
  });

  it("requires the source object in the requested repository even after another repository proved it", async () => {
    const first = repository(), sha = first.commit();
    expect(await first.graph(sha)).not.toBeNull();
    const other = repository(); other.write("functions/health.js", "exports.health = 99;"); other.commit();
    expect(await other.graph(sha)).toBeNull();
  });

  it("does not parse or execute an unreferenced source blob included in the batch", async () => {
    const repo = repository(), first = await repo.graph(repo.commit());
    repo.write("functions/unreachable.js", "invalid JavaScript that must never execute (");
    const second = await repo.graph(repo.commit());
    expect(second.exports).toEqual(first.exports);
  });

  it("still fingerprints dependencies outside the prefetched Functions and package paths", async () => {
    const repo = repository();
    repo.write("functions/health.js", 'exports.health = require("../outside.js");');
    repo.write("outside.js", "module.exports = 1;");
    const first = await repo.graph(repo.commit());
    repo.write("outside.js", "module.exports = 2;");
    const second = await repo.graph(repo.commit());
    expect(second.exports.health.fingerprint).not.toBe(first.exports.health.fingerprint);
    expect(second.exports.cmsPreview).toEqual(first.exports.cmsPreview);
  });

  it("tracks static lazy imports, cycles and preview runtime readers", async () => {
    const repo = repository();
    repo.write("functions/health.js", 'exports.health = () => import("./other.mjs");');
    repo.write("functions/other.mjs", 'import "./health.js"; export const control = "cmsPreviewRuntime";');
    const first = await repo.graph(repo.commit());
    expect(first.exports.health.preview).toBe(true);
    repo.write("functions/other.mjs", 'import "./health.js"; export const control = "changed";');
    expect((await repo.graph(repo.commit())).exports.health.fingerprint).not.toBe(first.exports.health.fingerprint);
  });

  it("attributes index-level startup closures to every export and the full-release fingerprint", async () => {
    const repo = repository();
    repo.write("functions/index.js", 'const startup = require("./startup");\nlazyExport("health", "./health");\nlazyExport("cmsPreview", "./preview");\nlazyExport("cmsPreviewStatus", "./preview");\n');
    repo.write("functions/startup.js", 'module.exports = require("./target");');
    repo.write("functions/target.js", 'module.exports = 1;');
    const first = await repo.graph(repo.commit());
    repo.write("functions/target.js", 'module.exports = 2;');
    const second = await repo.graph(repo.commit());
    expect(second.globalFingerprint).not.toBe(first.globalFingerprint);
    for (const name of Object.keys(first.exports)) {
      expect(second.exports[name].fingerprint).not.toBe(first.exports[name].fingerprint);
    }
  });
  it("fails closed on a new index-level module loader too", async () => {
    const repo = repository();
    repo.write("functions/index.js", 'const { createRequire } = require("node:module");\n' +
      'lazyExport("health", "./health");\nlazyExport("cmsPreview", "./preview");\n');
    expect(await repo.graph(repo.commit())).toBeNull();
  });
  it("treats loader words in comments and strings as data", async () => {
    const repo = repository();
    repo.write("functions/health.js", '// A Cloud Function (#1261) does not eval or createRequire.\nexports.health = "getBuiltinModule mainModule eval Function (";');
    expect(await repo.graph(repo.commit())).not.toBeNull();
  });

  it.each([
    'module.exports = require(process.env.MODULE);',
    'const load = require; module.exports = load("./lib/shared");',
    'module.exports = import(process.env.MODULE);',
    'module.exports = require("./missing");',
    'module.exports = require("undeclared-package");',
    'eval(process.env.CODE);',
    'const loader = require("node:" + "module"); module.exports = loader["create" + "Require"](__filename)("./lib/shared");',
    'const execute = eval; execute(process.env.MODULE_CODE);',
    'const execute = Function; execute(process.env.MODULE_CODE)();',
    'const load = process.getBuiltinModule("node:module")["createRequire"](__filename); module.exports = load("./lib/shared");',
    'const load = process.mainModule.require; module.exports = load("./lib/shared");',
  ])("fails closed for an unresolvable graph: %s", async source => {
    const repo = repository();
    repo.write("functions/health.js", source);
    expect(await repo.graph(repo.commit())).toBeNull();
  });

  // Dev runs 45562533334 and 45583430289 deployed all 187 Functions after edits to
  // deploy tools. Each tool is in a stored fingerprint and in no Function.
  it("selects no Function when only tools change, whichever tool it is", async () => {
    const repo = repository();
    const tools = RECEIPT_INPUT_PATHS.functions.filter(path => path.startsWith("scripts/")
      && ![...contractInputs, "scripts/render-development-config.mjs"].includes(path));
    expect(tools).toEqual(expect.arrayContaining(["scripts/configure-cms-functions.mjs", "scripts/lib/functions-configuration.mjs",
      "scripts/lib/functions-secret-versions.mjs", "scripts/lib/provider-call.mjs", "scripts/resolve-media-purge.sh"]));
    const others = ["packages/content-core/src/unbuilt.ts", "admin/package.json", "cms-api/package.json"];
    const edit = value => [...tools, ...others].forEach(path => repo.write(path, `// ${value}`));
    edit(1);
    const before = repo.commit();
    edit(2);
    const changed = repo.commit();
    const { plan, prior, target } = await releaseInputs(before, changed, repo.cwd);
    expect(decideRelease(plan)).toMatchObject({ functionsMutated: false, functionDeployTargets: "", releaseReason: "unchanged" });
    // Receipts store these two values, so both still count the tools.
    expect(plan.functionsFingerprint).not.toBe(plan.functionsReceipt.mutation.inputFingerprint);
    expect(target.graph.globalFingerprint).not.toBe(prior.graph.globalFingerprint);
    edit(3);
    repo.write("functions/health.js", "exports.health = 2;");
    const { plan: both } = await releaseInputs(changed, repo.commit(), repo.cwd);
    expect(decideRelease(both)).toMatchObject({ functionsMutated: true, functionDeployTargets: "functions:health" });
  });

  it.each(["scripts/compile-functions-contracts.mjs", "scripts/render-development-config.mjs",
    "firebase.json", "firebase.dev.json", ".firebaserc", "package-lock.json", ".npmrc", "functions/assets/logo.png",
    "functions/unreached.js", "config/functions-deployment.json"])("deploys every Function for a declared build or package input: %s", async path => {
    const repo = repository(), before = (repo.write(path, "{}"), repo.commit());
    repo.write(path, '{"changed":true}');
    const { plan } = await releaseInputs(before, repo.commit(), repo.cwd);
    expect(decideRelease(plan)).toMatchObject({ functionDeployTargets: "all" });
  });

  it("selects Functions when the root workspace install or Functions build changes", async () => {
    const repo = repository();
    const source = gitSelectionSource({ cwd: repo.cwd });
    const pkg = {
      dependencies: { example: "1.0.0" },
      scripts: { test: "vitest run", "functions:build": "node build.mjs" },
    };
    const commit = (value) => {
      repo.write("package.json", JSON.stringify(value));
      return repo.commit();
    };
    const before = commit(pkg);
    const live = [{ name: "health", revision: before }, { name: "cmsPreview", revision: before }];
    const onlyTest = commit({ ...pkg, scripts: { ...pkg.scripts, test: "vitest run --reporter=dot" } });
    const skipped = await closureChanges({ head: onlyTest, live, ...source });
    expect(skipped.all).toBeNull();
    expect(skipped.changed).toEqual({});
    const { plan, prior, target } = await releaseInputs(before, onlyTest, repo.cwd);
    expect(target.graph.globalFingerprint).not.toBe(prior.graph.globalFingerprint);
    expect(decideRelease(plan)).toMatchObject({ functionDeployTargets: "", functionsMutated: false });
    for (const changed of [
      { ...pkg, dependencies: { example: "2.0.0" } },
      { ...pkg, scripts: { ...pkg.scripts, "functions:build": "node new-build.mjs" } },
      { ...pkg, scripts: { ...pkg.scripts, "prefunctions:build": "node prepare.mjs" } },
    ]) {
      const head = commit(changed);
      expect(await closureChanges({ head, live, ...source })).toEqual({ all: "shared_inputs_changed" });
      expect(decideRelease((await releaseInputs(before, head, repo.cwd)).plan)).toMatchObject({ functionDeployTargets: "all" });
    }
  });

  it("ignores documentation and types that no Function reads, and counts one that a loaded module names", async () => {
    const repo = repository(), files = ["functions/lib/pbs/README.md", "functions/lib/shared.d.ts", "functions/tsconfig.checkjs.json"];
    const edit = async value => { files.forEach(path => repo.write(path, value)); return repo.commit(); };
    const all = async (before, head) => (await closureChanges({ head, live: [{ name: "health", revision: before }],
      ...gitSelectionSource({ cwd: repo.cwd }) })).all;
    // The README of another folder.
    repo.write("functions/preview.js", 'exports.cmsPreview = "See infrastructure/worker/README.md."; exports.cmsPreviewStatus = "CMS_PREVIEW_RENDERER_SHA";');
    const before = await edit("{}"), after = await edit('{"changed":true}');
    expect(await all(before, after)).toBeNull();
    expect(decideRelease((await releaseInputs(before, after, repo.cwd)).plan)).toMatchObject({ functionDeployTargets: "" });
    for (const name of ["pbs/README.md", "README.md"]) {
      repo.write("functions/lib/shared.js", `module.exports = require("node:fs").readFileSync(require("node:path").join(__dirname, "${name}"));`);
      const reading = repo.commit();
      expect(await all(reading, await edit(name))).toBe("shared_inputs_changed");
    }
  });

  it("counts the startup code of the entry file for every export and a registration line for its own", async () => {
    const repo = repository(), before = repo.commit(), entry = readFileSync(join(repo.cwd, "functions/index.js"), "utf8");
    const changes = async source => {
      repo.write("functions/index.js", source);
      return closureChanges({ head: repo.commit(), live: ["health", "cmsPreview"].map(name => ({ name, revision: before })),
        ...gitSelectionSource({ cwd: repo.cwd }) });
    };
    const added = await changes(`${entry}// A new Function.\nlazyExport("added", "./health");\n`);
    expect(added).toMatchObject({ all: null, changed: {} });
    expect(Object.keys(added.graph.deployFingerprints)).toContain("added");
    expect(await changes(entry.replace('lazyExport("health", "./health"', 'lazyExport("health", "./preview"')))
      .toMatchObject({ all: null, changed: { health: ["source_closure_changed"] } });
    expect((await changes(entry.replace('lazyExport("health", "./health"', 'lazyExport("health", "./health", "other"'))).changed)
      .toEqual({ health: ["source_closure_changed"] });
    expect((await changes(`process.env.STARTUP = "1";\n${entry}`)).all).toBe("shared_inputs_changed");
    expect(await changes(`${entry}lazyExport("added", "./health", undefined, enabled);\n`)).toMatchObject({ all: null, changed: {} });
    // A line that can do more than register its Function counts for all.
    for (const line of ['lazyExport("added", "./health", undefined, start());', 'lazyExport("added", "./health"); start("now");'])
      expect((await changes(`${entry}${line}\n`)).all).toBe("shared_inputs_changed");
  });

  // Real releases (#2527). Each deployed all of its Functions.
  it.each([
    ["one README beside its modules", "213d18d7bf52438415282ce8b902687036c26b7c", "b6d1c1e694caadfb8a54d3f7d2393423f3e1260e",
      192, 127, ["cmsSaveContent"]],
    ["two new Functions in functions/index.js", "2865cef9e9660e311eb3f937985f49bb75735767", "23d820858aad7c8c06b56ee0c4db2953696bc1dd",
      195, 86, ["onTranscriptDraftVideoWrite", "onTranscriptDraftSwitchWrite"]],
    ["a module that functions/index.js loads at startup", "29844d7b27b1916fabaafe221e1aee34915d6bd0",
      "54c897e94166454bd72771ca2fb9482630f0a293", 192, "shared_inputs_changed", []],
  ])("deploys the Functions that a real release changed: %s", async (_change, revision, head, total, expected, included) => {
    const source = gitSelectionSource({ cwd: process.cwd() }), names = Object.keys((await source.graphAt(head)).graph.exports);
    const { all, changed = {} } = await closureChanges({ head, live: names.map(name => ({ name, revision })), ...source });
    expect([names.length, all ?? Object.keys(changed).length]).toEqual([total, expected]);
    expect(Object.keys(changed)).toEqual(expect.arrayContaining(included));
  });

  it("plans a pull request from its two commits and names the files that cause the updates", async () => {
    const repo = repository(), plan = async (base, head) => plannedUpdates({ base, head, ...gitSelectionSource({ cwd: repo.cwd }) });
    const table = parameters => repo.write("config/functions-configuration.json", JSON.stringify({ secrets: {}, provider: {}, parameters:
      Object.fromEntries(Object.keys(parameters).map(key => [key, { input: key }])), inputs: parameters }));
    const lock = (hono, esbuild) => repo.write("package-lock.json", JSON.stringify({ packages: {
      "node_modules/hono": { version: hono }, "node_modules/esbuild": { version: esbuild } } }));
    lock("1", "1");
    let base = repo.commit();
    // A tool in the root lockfile, the parameter table and the development values reach no Function by themselves.
    lock("2", "1");
    table({});
    let head = repo.commit();
    expect(await plan(base, head)).toEqual({ all: null, total: 3, targets: [], causes: [] });
    // A commit in the functions directory moves the renderer pin, which the preview Functions carry.
    base = head; repo.write("functions/.env.njpbs-site-dev", "CMS_MODE=on\n"); head = repo.commit();
    expect(await plan(base, head)).toEqual({ all: null, total: 3, targets: ["cmsPreview", "cmsPreviewStatus"], causes: [] });
    base = head; lock("2", "2"); head = repo.commit();
    expect(await plan(base, head)).toMatchObject({ all: "shared_inputs_changed", causes: [["package-lock.json", 3]] });
    base = head;
    repo.write("functions/health.js", "exports.health = process.env.CMS_MODE;");
    repo.write("functions/index.js", `${readFileSync(join(repo.cwd, "functions/index.js"), "utf8")}lazyExport("extra", "./health");\nlazyExport("report", "./report");\n`);
    repo.write("functions/report.js", "exports.report = process.env.CMS_ADMIN_BUILD_REVISION;");
    head = repo.commit();
    expect(await plan(base, head)).toMatchObject({ total: 5, targets: ["health", "cmsPreview", "cmsPreviewStatus", "extra", "report"] });
    base = head; repo.write("functions/health.js", "exports.health = [process.env.CMS_MODE];"); head = repo.commit();
    expect(await plan(base, head)).toEqual({ all: null, total: 5, targets: ["health", "cmsPreview", "cmsPreviewStatus", "extra", "report"], causes: [["functions/health.js", 2]] });
    base = head; table({ CMS_MODE: { default: "on" } }); head = repo.commit();
    expect(await plan(base, head)).toMatchObject({ targets: ["health", "extra", "report"], causes: [["CMS_MODE in config/functions-configuration.json", 2]] });
    // The drift check has no live values, so the comparison of the commits names the readers.
    expect((await closureChanges({ head, live: ["health", "cmsPreview"].map(name => ({ name, revision: base })), ...gitSelectionSource({ cwd: repo.cwd }) })).changed)
      .toEqual({ health: ["runtime_parameter:CMS_MODE"] });
    base = head;
    repo.write("config/functions-configuration.json", '{"inputs":{},"secrets":{},"provider":{},"parameters":{"CMS_MODE":{"value":"off"}}}');
    head = repo.commit();
    expect(await plan(base, head)).toMatchObject({ all: null, targets: ["health", "extra", "report"] });
    base = head; table({ CMS_MODE: { default: "on" }, CMS_NEW: { default: "" } }); head = repo.commit();
    expect(await plan(base, head)).toMatchObject({ all: "runtime_config_changed", causes: [["CMS_NEW in config/functions-configuration.json", 5]] });
    base = head; repo.write("scripts/configure-cms-functions.mjs", "// new"); head = repo.commit();
    expect(await plan(base, head)).toMatchObject({ all: "deploy_entry_changed", causes: [["scripts/configure-cms-functions.mjs", 5]] });
  });

  it("selects what a changed configuration output governs", async () => {
    const repo = repository();
    const table = value => JSON.stringify({ inputs: {}, parameters: {}, secrets: {}, provider: { ttlField: value } });
    repo.write("functions/health.js", "exports.health = process.env.TVSS_CALLSIGN;");
    repo.write("scripts/lib/functions-configuration.mjs", "// first");
    repo.write("config/functions-configuration.json", table("expireAt"));
    const before = repo.commit();
    repo.write("scripts/lib/functions-configuration.mjs", "// second");
    const tool = repo.commit();
    const { plan, target } = await releaseInputs(before, tool, repo.cwd);
    const live = Object.keys(target.graph.exports).map(name => ({ name, serviceConfig: { environmentVariables: { TVSS_CALLSIGN: "old" } } }));
    const output = value => runtimeParameterChanges(live, { TVSS_CALLSIGN: value }, target.reads, ["TVSS_CALLSIGN"]);
    expect(decideRelease({ ...plan, runtimeChanges: output("old") })).toMatchObject({ functionDeployTargets: "" });
    expect(decideRelease({ ...plan, runtimeChanges: output("new") })).toMatchObject({ functionDeployTargets: "functions:health" });
    repo.write("config/functions-configuration.json", table("expiresAt"));
    const { plan: contract } = await releaseInputs(tool, repo.commit(), repo.cwd);
    expect(decideRelease(contract)).toMatchObject({ functionDeployTargets: "all", releaseReason: "functions_configuration_changed" });
  });

  // Run 45583430289 compared these commits and deployed 187 Functions.
  it("plans no Function for real commits that change only tools", async () => {
    const tools = await releaseInputs("902756382a711cab0fdddf2aed6ff7c818a49081", "c9d9b8e36d34e6cdd394705c889f48000b1d0bd2");
    expect(tools.target.graph.globalFingerprint).not.toBe(tools.prior.graph.globalFingerprint);
    expect(decideRelease(tools.plan)).toMatchObject({ functionsMutated: false, functionDeployTargets: "", releaseReason: "unchanged" });
  });

  it("plans real commits from what their Functions contain", async () => {
    const { before, after } = FUNCTION_EDIT;
    const { plan } = await releaseInputs(before, after);
    const edited = ["functions/media-collections.js", "functions/lib/media-collections.js"];
    const changed = exportsReaching(after, path => edited.includes(path));
    expect(changed).toEqual(expect.arrayContaining(["cmsListMediaCollections", "cmsSetMediaCollectionItems"]));
    expect(changed).not.toContain("health");
    expect(decideRelease(plan)).toMatchObject({ functionDeployTargets: changed.map(name => `functions:${name}`).join(",") });
  });

  it("invalidates the full-release configuration for assets, manifests and index changes", async () => {
    const repo = repository(), first = await repo.graph(repo.commit());
    repo.write("functions/assets/logo.png", "fixture");
    const second = await repo.graph(repo.commit());
    expect(second.globalFingerprint).not.toBe(first.globalFingerprint);
    expect(second.exports).toEqual(first.exports);
    repo.write("site/view.js", "site only");
    expect(await repo.graph(repo.commit())).toEqual(second);
  });
  it("keeps shared runtime JSON in the global Functions configuration guard", async () => {
    const repo = repository();
    repo.write("functions/lib/public-asset-hosts.json", '["before.example.org"]');
    repo.write("functions/health.js", 'exports.health = require("./lib/public-asset-hosts.json");');
    const before = await repo.graph(repo.commit());
    repo.write("functions/lib/public-asset-hosts.json", '["after.example.org"]');
    const after = await repo.graph(repo.commit());
    expect(after.globalFingerprint).not.toBe(before.globalFingerprint);
    expect(after.exports.health.fingerprint).not.toBe(before.exports.health.fingerprint);
  });

  it("records module fingerprints and the actual preserved preview pin across mutation completion", async () => {
    const repo = repository(), sha = repo.commit(), pin = "b".repeat(40);
    let receipt;
    const firestore = {
      doc: () => ({ protocol: true }),
      collection: () => ({ doc: () => ({}) }),
      runTransaction: work => work({ get: async ref => ref.protocol ? { exists: false } : ({ exists: !!receipt, data: () => receipt }), set: (_ref, value) => { receipt = value; } }),
    };
    await startReceipt(firestore, { component: "functions", sourceSha: sha, previewRendererSha: pin, trustedWorkflowSha: sha, runId: "1", runAttempt: 1 }, { cwd: repo.cwd });
    const expected = await repo.graph(sha);
    expect(receipt.mutation.functionGraph).toEqual(expected);
    await completeReceipt(firestore, { component: "functions", sourceSha: sha, runId: "1", runAttempt: 1, providerIdentities: { inventoryFingerprint: "f".repeat(64) } });
    expect(receipt.mutation.functionGraph).toEqual(expected);
    expect(receipt.mutation.previewRendererSha).toBe(pin);
  });

  it("deploys only validated selections while retaining the complete inventory manifest", () => {
    const names = ["health", "cmsPreview", "cmsPreviewStatus"];
    expect(selectedFunctionNames(names, "functions:cmsPreview,functions:cmsPreviewStatus")).toEqual(["cmsPreview", "cmsPreviewStatus"]);
    expect(selectedFunctionNames(names, "all")).toEqual(names);
    for (const selection of ["", "functions:unknown", "functions:health,functions:health", "all;exit"]) {
      expect(() => selectedFunctionNames(names, selection)).toThrow();
    }
  });
  it("discovers all five retained-reader edges in the generated modules", async () => {
    const source = readFileSync(new URL("../../functions/lib/home-retained-sources.js", import.meta.url), "utf8");
    const { build } = await import("esbuild");
    const edges = [];
    await build({ stdin: { contents: functionGraphSource(source, "functions/lib/home-retained-sources.js",
      "100644 generated fixture"), resolveDir: "/" }, bundle: true, write: false,
      platform: "node", logLevel: "silent", plugins: [{ name: "collect-only", setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => { edges.push(args.path); return { path: args.path, external: true }; });
      } }] });
    for (const path of ["./public-media-manifest.js", "./media-usage.js", "./public-deployment.js", "./publication-target.js", "./current-public-code-source.js"]) {
      expect(edges).toContain(path);
    }
    expect(() => functionGraphSource(source, "functions/lib/home-retained-sources.js", "100644 blob " + "a".repeat(40))).toThrow();
    expect(() => functionGraphSource('const load = require("node:module").createRequire(__filename); load("./hidden");', "functions/new-loader.js", "100644 blob " + "a".repeat(40))).toThrow();
  });

  it("discovers static aliases only in a recognized retained reader blob", () => {
    const file = "functions/lib/home-retained-sources.js";
    const source = 'requireModule("./public-media-manifest.js");\nrequire2("./publication-target.js");';
    // The Functions reader retained by the release before generated outputs left Git.
    const retainedBlob = "100644 blob 64d39a0ef7658e8ecd5ba64f9be9e9bc578147d8";
    expect(functionGraphSource(source, file, retainedBlob))
      .toBe('require("./public-media-manifest.js");\nrequire("./publication-target.js");');
    expect(() => functionGraphSource(source, file, "100644 blob " + "a".repeat(40)))
      .toThrow("Unknown retained-reader module loader");
  });

  it("keeps preview readers out of the pre-pause phase and verifies the full inventory after it", () => {
    const names = ["health", "cmsPreview", "cmsPreviewStatus"];
    expect(functionDeploymentPhase(names, "functions:health", "before-preview", "functions:cmsPreview,functions:cmsPreviewStatus"))
      .toEqual({ selected: ["health"], readyNames: ["health"] });
    expect(functionDeploymentPhase(names, "functions:cmsPreview,functions:cmsPreviewStatus"))
      .toEqual({ selected: ["cmsPreview", "cmsPreviewStatus"], readyNames: names });
    for (const [selection, phase, preview] of [["all", "before-preview", "functions:cmsPreview"],
      ["functions:cmsPreview", "before-preview", "functions:cmsPreview"],
      ["functions:health", "unknown", "functions:cmsPreview"], ["functions:health", "before-preview", ""]]) {
      expect(() => functionDeploymentPhase(names, selection, phase, preview)).toThrow();
    }
  });
});

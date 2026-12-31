import { describe, expect, it } from "vitest";
import { describeSelection, mergeSelections, selectFunctionDeploy, selectionRecord } from "../../scripts/lib/functions-deploy-selection.mjs";
import { deploymentInputFingerprint } from "../../scripts/render-development-config.mjs";

const head = "a".repeat(40), older = "b".repeat(40), oldest = "c".repeat(40);
const names = ["cmsPreview", "cmsSaveContent", "health", "onBugReportGithubSync"];
// The graph of each commit as fingerprintFunctionGraph(sha, { includeRuntimeInputs: true }) returns it.
const graph = (fingerprints, deploySharedFingerprint = "g1") => ({
  graph: { exports: Object.fromEntries(Object.keys(fingerprints).map(name => [name, {}])) }, deployFingerprints: fingerprints,
  deploySharedFingerprint, configurationContract: "t1",
  reads: { onBugReportGithubSync: { keys: ["CMS_ADMIN_BUILD_REVISION"], unknown: false } },
  rendererReaders: ["cmsPreview"],
  parameterDefaults: {}, parameterReaders: { CMS_MODE: ["cmsSaveContent", "health"], CMS_UNREAD: [], CMS_STAFF_EMAIL_ONLY_TO_SHA256: ["health"] },
});
const same = { cmsPreview: "p", cmsSaveContent: "s", health: "h", onBugReportGithubSync: "o" };
const fn = (name, revision, extra = {}) => ({ name: `projects/njpbs-site/locations/us-central1/functions/${name}`, state: "ACTIVE",
  serviceConfig: { environmentVariables: { CMS_ADMIN_BUILD_REVISION: revision, CMS_PREVIEW_RENDERER_SHA: older, CMS_MODE: "on", ...extra } } });
const expected = { CMS_ADMIN_BUILD_REVISION: head, CMS_PREVIEW_RENDERER_SHA: older, CMS_MODE: "on" };

function select({ graphs = { [head]: graph(same), [older]: graph(same) }, live = names.map(name => fn(name, older)),
  secretChanges = {}, changed = false, env = expected, managed = [] } = {}) {
  return selectFunctionDeploy({ head, names, live, expected: env, managed, secretChanges,
    graphAt: async sha => graphs[sha] ?? null, changedSince: async () => (changed ? ["scripts/entry.mjs"] : []) });
}

describe("Functions deploy selection", () => {
  it("deploys no Function when no code or runtime input changed", async () => {
    const { all, targets, reasons } = await select();
    expect(all).toBeNull();
    expect(targets).toEqual([]);
    expect(reasons.health).toEqual(["unchanged"]);
  });

  it("requires bound secret metadata even when all Functions use new render inputs", async () => {
    const selection = await select({ secretChanges: null, env: { ...expected, CMS_FUNCTIONS_RENDER_INPUTS: "r2" },
      live: names.map(name => fn(name, older, { CMS_FUNCTIONS_RENDER_INPUTS: "r1" })) });
    expect(selection.all).toBe("secret_versions_unread");
  });

  it("deploys a Function whose module closure changed since its own deploy commit", async () => {
    const live = [fn("cmsPreview", older), fn("cmsSaveContent", oldest), fn("health", older), fn("onBugReportGithubSync", head)];
    const { targets, reasons } = await select({ live, graphs: {
      [head]: graph({ ...same, cmsSaveContent: "s2" }), [older]: graph(same), [oldest]: graph(same) } });
    // The Function that reports the deploy commit gets the new one only with a change that deploys.
    expect(targets).toEqual(["cmsSaveContent"]);
    expect(reasons.cmsSaveContent).toEqual(["source_closure_changed"]);
    const reporter = await select({ graphs: { [head]: graph({ ...same, health: "h2" }), [older]: graph(same) } });
    expect(reporter.targets).toEqual(["health", "onBugReportGithubSync"]);
    expect(reporter.reasons.onBugReportGithubSync).toEqual(["runtime_parameter:CMS_ADMIN_BUILD_REVISION"]);
  });

  it("deploys every Function when shared inputs, a deploy entry or the render inputs changed", async () => {
    expect((await select({ graphs: { [head]: graph(same, "g2"), [older]: graph(same) } })).all).toBe("shared_inputs_changed");
    expect((await select({ changed: true })).all).toBe("deploy_entry_changed");
    expect((await select({ env: { ...expected, CMS_FUNCTIONS_RENDER_INPUTS: "r2" },
      live: names.map(name => fn(name, older, { CMS_FUNCTIONS_RENDER_INPUTS: "r1" })) })).all).toBe("render_inputs_changed");
  });

  it("gives a changed runtime variable to the Functions that name it, and to all when that is unsafe", async () => {
    const reporter = "onBugReportGithubSync";
    const { targets, reasons } = await select({ env: { ...expected, CMS_MODE: "off" } });
    expect(targets).toEqual(["cmsSaveContent", "health", reporter]);
    expect(reasons.health).toEqual(["runtime_parameter:CMS_MODE"]);
    // A managed parameter that left the environment leaves its readers too.
    const { CMS_MODE, ...removed } = expected;
    expect(CMS_MODE).toBe("on");
    expect((await select({ env: removed, managed: ["CMS_MODE"] })).targets).toEqual(["cmsSaveContent", "health", reporter]);
    // The next release finds the old value on the Functions that cannot read it, and leaves them.
    const live = names.map(name => fn(name, older, ["cmsSaveContent", "health"].includes(name) ? { CMS_MODE: "off" } : {}));
    expect((await select({ live, env: { ...expected, CMS_MODE: "off" } })).targets).toEqual([]);
    for (const key of ["CMS_UNREAD", "CMS_NOT_IN_THE_TABLE", "CMS_STAFF_EMAIL_ONLY_TO_SHA256"])
      expect(await select({ env: { ...expected, [key]: "new" } })).toMatchObject({ all: "runtime_config_changed", targets: names });
  });

  it("deploys every Function when the graph or the secret versions cannot be read", async () => {
    expect((await select({ graphs: { [older]: graph(same) } })).all).toBe("function_graph_unavailable");
    expect((await select({ secretChanges: null })).all).toBe("secret_versions_unread");
  });

  it("deploys a Function that is missing, not active, at an unread commit, or bound to an older secret version", async () => {
    const live = [{ ...fn("cmsPreview", older), state: "FAILED" }, fn("cmsSaveContent", oldest), fn("onBugReportGithubSync", head)];
    const { targets, reasons } = await select({ live, secretChanges: { onBugReportGithubSync: ["secret_version:GITHUB_APP_KEY"] } });
    expect(targets).toEqual(names);
    expect(reasons).toEqual({ cmsPreview: ["not_active"], cmsSaveContent: ["revision_graph_unavailable"], health: ["not_live"],
      onBugReportGithubSync: ["secret_version:GITHUB_APP_KEY"] });
  });

  it("gives the new renderer pin only to the Functions that read it", async () => {
    const { targets, reasons } = await select({ env: { ...expected, CMS_PREVIEW_RENDERER_SHA: head } });
    expect(targets).toEqual(["cmsPreview", "onBugReportGithubSync"]);
    expect(reasons.cmsPreview).toEqual(["runtime_parameter:CMS_PREVIEW_RENDERER_SHA"]);
    expect(reasons.onBugReportGithubSync).toEqual(["runtime_parameter:CMS_ADMIN_BUILD_REVISION"]);
  });

  it("names the count and each reason", async () => {
    expect(describeSelection(await select({ secretChanges: { health: ["secret_version:KEY"] } }), 4)).toBe(
      "Functions to deploy: 2 of 4\n  secret_version:KEY: health\n  runtime_parameter:CMS_ADMIN_BUILD_REVISION: onBugReportGithubSync");
    expect(describeSelection(await select(), 4)).toBe("Functions to deploy: 0 of 4");
    expect(describeSelection(await select({ changed: true }), 4)).toBe("Functions to deploy: all 4 (deploy_entry_changed)");
    const record = line => JSON.parse(line.replace(/^FUNCTIONS_DEPLOY_RECORD /, ""));
    expect(record(selectionRecord(await select({ secretChanges: { health: ["secret_version:KEY"] } }), 4, 3.5))).toEqual({
      deployed: 2, total: 4, all: null, fallback: false, buildMinutes: 3.5,
      reasons: { "secret_version:KEY": 1, "runtime_parameter:CMS_ADMIN_BUILD_REVISION": 1 } });
    expect(record(selectionRecord(await select({ secretChanges: null }), 4))).toMatchObject({ deployed: 4, all: "secret_versions_unread", fallback: true });
    // A repeat after a lost connection finds the first attempt's Functions unchanged; the record keeps them.
    const first = await select({ secretChanges: { health: ["secret_version:KEY"] } }), repeat = await select();
    expect(record(selectionRecord(mergeSelections(first, repeat), 4))).toMatchObject({ deployed: 2,
      reasons: { "secret_version:KEY": 1, "runtime_parameter:CMS_ADMIN_BUILD_REVISION": 1 } });
    const fellBack = await select({ secretChanges: null });
    expect(record(selectionRecord(mergeSelections(await select({ changed: true }), fellBack), 4)))
      .toMatchObject({ all: "deploy_entry_changed", fallback: true });
  });
});

describe("Deployment input fingerprint", () => {
  const input = (...files) => ({ CMS_GPU_WORKER_ID: { kind: "resource", placeholder: "gpu-worker-template", files } });
  const hash = (value, ...files) =>
    deploymentInputFingerprint(["functions"], { CMS_GPU_WORKER_ID: value }, { inputs: input(...files) });

  it("follows the value and not the file that holds it", () => {
    const one = hash("gpu-one", "functions/lib/worker.js");
    expect(one).toMatch(/^[a-f0-9]{64}$/);
    // v2.32.0 moved one such line to a new file, and all 193 Functions deployed.
    expect(hash("gpu-one", "functions/lib/worker-reader.js", "site/src/worker.ts")).toBe(one);
    expect(hash("gpu-two", "functions/lib/worker.js")).not.toBe(one);
  });
});

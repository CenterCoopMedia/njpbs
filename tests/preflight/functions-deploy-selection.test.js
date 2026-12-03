import { describe, expect, it } from "vitest";
import { describeSelection, mergeSelections, selectFunctionDeploy, selectionRecord } from "../../scripts/lib/functions-deploy-selection.mjs";

const head = "a".repeat(40), older = "b".repeat(40), oldest = "c".repeat(40);
const names = ["cmsPreview", "cmsSaveContent", "health", "onBugReportGithubSync"];
// The graph of each commit as fingerprintFunctionGraph(sha, { includeRuntimeInputs: true }) returns it.
const graph = (fingerprints, deploySharedFingerprint = "g1") => ({
  graph: { exports: Object.fromEntries(Object.entries(fingerprints).map(([name, fingerprint]) => [name, { fingerprint }])) },
  deploySharedFingerprint, configurationContract: "t1",
  reads: { onBugReportGithubSync: { keys: ["CMS_ADMIN_BUILD_REVISION"], unknown: false } },
  rendererReaders: ["cmsPreview"],
});
const same = { cmsPreview: "p", cmsSaveContent: "s", health: "h", onBugReportGithubSync: "o" };
const fn = (name, revision, extra = {}) => ({ name: `projects/njpbs-site/locations/us-central1/functions/${name}`, state: "ACTIVE",
  serviceConfig: { environmentVariables: { CMS_ADMIN_BUILD_REVISION: revision, CMS_PREVIEW_RENDERER_SHA: older, CMS_MODE: "on", ...extra } } });
const expected = { CMS_ADMIN_BUILD_REVISION: head, CMS_PREVIEW_RENDERER_SHA: older, CMS_MODE: "on" };

function select({ graphs = { [head]: graph(same), [older]: graph(same) }, live = names.map(name => fn(name, older)),
  secretChanges = {}, changed = false, env = expected, managed = [] } = {}) {
  return selectFunctionDeploy({ head, names, live, expected: env, managed, secretChanges,
    graphAt: async sha => graphs[sha] ?? null, changedSince: async () => changed });
}

describe("Functions deploy selection", () => {
  it("deploys no Function when no code or runtime input changed", async () => {
    const { all, targets, reasons } = await select();
    expect(all).toBeNull();
    expect(targets).toEqual([]);
    expect(reasons.health).toEqual(["unchanged"]);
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

  it("deploys every Function when shared inputs, a deploy entry or a runtime variable changed", async () => {
    expect((await select({ graphs: { [head]: graph(same, "g2"), [older]: graph(same) } })).all).toBe("shared_inputs_changed");
    expect((await select({ changed: true })).all).toBe("deploy_entry_changed");
    expect((await select({ env: { ...expected, CMS_FUNCTIONS_RENDER_INPUTS: "r2" },
      live: names.map(name => fn(name, older, { CMS_FUNCTIONS_RENDER_INPUTS: "r1" })) })).all).toBe("render_inputs_changed");
    const all = await select({ env: { ...expected, CMS_MODE: "off" } });
    expect(all).toMatchObject({ all: "runtime_config_changed", targets: names });
    const { CMS_MODE, ...removed } = expected;
    expect(CMS_MODE).toBe("on");
    expect((await select({ env: removed, managed: ["CMS_MODE"] })).all).toBe("runtime_config_changed");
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

describe("Rendered Functions fingerprint", () => {
  it("changes with a rendered Functions file and not with the runtime variable files", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { renderedFunctionsFingerprint } = await import("../../scripts/lib/functions-deploy-selection.mjs");
    const dir = mkdtempSync(join(tmpdir(), "rendered-functions-"));
    try {
      const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.test", ...args], { cwd: dir });
      mkdirSync(join(dir, "functions/lib"), { recursive: true });
      writeFileSync(join(dir, "functions/lib/worker.js"), 'const WORKER_ID = "__CMS_GPU_WORKER_ID__";\n');
      writeFileSync(join(dir, "functions/.env.project"), "A=1\n");
      git("init", "-q"); git("add", "."); git("commit", "-qm", "source");
      const committed = await renderedFunctionsFingerprint(dir);
      writeFileSync(join(dir, "functions/.env.project"), "A=2\n");
      expect(await renderedFunctionsFingerprint(dir)).toBe(committed);
      writeFileSync(join(dir, "functions/lib/worker.js"), 'const WORKER_ID = "gpu-one";\n');
      const one = await renderedFunctionsFingerprint(dir);
      writeFileSync(join(dir, "functions/lib/worker.js"), 'const WORKER_ID = "gpu-two";\n');
      expect(new Set([committed, one, await renderedFunctionsFingerprint(dir)]).size).toBe(3);
      // A source edit elsewhere in the rendered file keeps the fingerprint of the same rendered value.
      writeFileSync(join(dir, "functions/lib/worker.js"), 'const WORKER_ID = "__CMS_GPU_WORKER_ID__";\nexport const id = 1;\n');
      git("commit", "-qam", "edit");
      writeFileSync(join(dir, "functions/lib/worker.js"), 'const WORKER_ID = "gpu-one";\nexport const id = 1;\n');
      expect(await renderedFunctionsFingerprint(dir)).toBe(one);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

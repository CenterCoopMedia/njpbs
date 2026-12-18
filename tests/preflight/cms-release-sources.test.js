import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyImportClosure } from "../helpers/isolated-checkout.mjs";
import { CMS_FUNCTION_CONTRACT_FILES, CMS_RELEASE_CHECK_FILES, requireCmsReleaseSources } from "../../.github/scripts/require-cms-release-sources.mjs";
import { requireReleaseSource } from "../../.github/scripts/require-release-source.mjs";
import { fingerprintFunctionsRenderSource, fingerprintReceiptWorkerUpload, fingerprintWorkerUpload } from "../../scripts/lib/cms-release-plan.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
let root, releaseRoot, trustedRoot, releaseSha, trustedWorkflowSha;
const git = (cwd, ...args) => execFileSync("git", args, {
  cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
}).trim();
function commit(cwd, message) {
  git(cwd, "add", ".");
  git(cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "cms-release-sources-"));
  releaseRoot = join(root, "release");
  trustedRoot = join(root, "trusted");
  mkdirSync(join(releaseRoot, "scripts"), { recursive: true });
  mkdirSync(join(releaseRoot, "functions"));
  writeFileSync(join(releaseRoot, "functions/index.js"), "exports.health = health;\n");
  for (const path of CMS_RELEASE_CHECK_FILES) {
    mkdirSync(join(releaseRoot, path, ".."), { recursive: true });
    writeFileSync(join(releaseRoot, path), "export {};\n");
  }
  await copyImportClosure(repoRoot, releaseRoot, ["scripts/component-runner.mjs"],
    { assets: [...CMS_FUNCTION_CONTRACT_FILES, "config/functions-deployment.development.json"] });
  const smoke = "scripts/smoke-cms-functions.mjs";
  const gate = ".github/scripts/require-cms-release-sources.mjs";
  await copyImportClosure(repoRoot, releaseRoot, [smoke, gate], { boundary: {
    rule: "the staged smoke and source gates' independence from release-tree modules at startup",
    files: [smoke, gate],
  } });
  cpSync(join(repoRoot, "functions/index.js"), join(releaseRoot, "functions/index.js"));
  mkdirSync(join(releaseRoot, "admin"));
  writeFileSync(join(releaseRoot, "admin/package.json"), JSON.stringify({ scripts: { "test:boot": "vitest run tests/boot.test.ts" } }));
  mkdirSync(join(releaseRoot, ".github/scripts"), { recursive: true });
  cpSync(join(repoRoot, ".github/cms-deploy-compatibility.json"), join(releaseRoot, ".github/cms-deploy-compatibility.json"));
  git(releaseRoot, "init", "-b", "main");
  releaseSha = commit(releaseRoot, "Reviewed release");
  cpSync(releaseRoot, trustedRoot, { recursive: true });
  writeFileSync(join(trustedRoot, "scripts/smoke-cms-functions.mjs"),
    'throw new Error("Later main smoke must not run");\n' + readFileSync(join(releaseRoot, "scripts/smoke-cms-functions.mjs"), "utf8"));
  trustedWorkflowSha = commit(trustedRoot, "Later trusted main changes smoke");
  git(releaseRoot, "fetch", trustedRoot, "main:refs/remotes/origin/main");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("CMS release source contract", () => {

  it("holds an old-base emergency before mutation and admits a post-adoption freeze source", () => {
    const compatibleLiveBase = releaseSha;
    writeFileSync(join(releaseRoot, ".github/cms-deploy-compatibility.json"), JSON.stringify({ contracts: {} }));
    const oldLiveBase = commit(releaseRoot, "Pre-adoption live base without release-checks contract");
    writeFileSync(join(releaseRoot, "authorized-fix.txt"), "Only the authorized application fix\n");
    releaseSha = commit(releaseRoot, "Emergency fix on the old live base");
    const authorize = base => requireReleaseSource({ sha: releaseSha, emergency: true,
      authorization: `EMERGENCY ${releaseSha} FROM ${base} #4418: Fixture authorized fix`, cwd: releaseRoot });
    expect(authorize(oldLiveBase)).toBe(releaseSha);
    expect(() => requireCmsReleaseSources({ releaseSha, trustedWorkflowSha, releaseRoot, trustedRoot })).toThrow("cmsReleaseChecks");
    git(releaseRoot, "checkout", "--detach", compatibleLiveBase);
    writeFileSync(join(releaseRoot, "authorized-fix.txt"), "Only the authorized application fix\n");
    releaseSha = commit(releaseRoot, "Emergency fix after compatible paired adoption");
    expect(authorize(compatibleLiveBase)).toBe(releaseSha);
    expect(requireCmsReleaseSources({ releaseSha, trustedWorkflowSha, releaseRoot, trustedRoot }).releaseChecksSha).toBe(releaseSha);
  });
  it.each(["missing source", "missing workflow", "unavailable source object", "unavailable workflow object"])("cannot fingerprint an unavailable Worker upload baseline: %s", async kind => {
    const mutation = { sourceSha: releaseSha, trustedWorkflowSha };
    if (kind === "missing source") delete mutation.sourceSha;
    if (kind === "missing workflow") delete mutation.trustedWorkflowSha;
    if (kind === "unavailable source object") mutation.sourceSha = "f".repeat(40);
    if (kind === "unavailable workflow object") mutation.trustedWorkflowSha = "f".repeat(40);
    const trustedReceiptFingerprint = await fingerprintReceiptWorkerUpload(mutation, { cwd: releaseRoot });
    expect(trustedReceiptFingerprint).toBeNull();
  });
  it.each([undefined, "f".repeat(40)])("treats unavailable Functions render source %s as an unknown baseline", async workflowSha => {
    expect(await fingerprintFunctionsRenderSource(workflowSha, { cwd: releaseRoot })).toBeNull();
  });
  it("fingerprints the Worker upload step at NEW and the render step at its separate workflow SHA", async () => {
    const deps = { cwd: releaseRoot };
    const original = await fingerprintWorkerUpload(releaseSha, releaseSha, deps);
    expect(await fingerprintWorkerUpload(releaseSha, trustedWorkflowSha, deps)).toBe(original);
    const write = (path, message) => {
      mkdirSync(join(trustedRoot, path, ".."), { recursive: true });
      writeFileSync(join(trustedRoot, path), `// ${message}\n`);
      const sha = commit(trustedRoot, message);
      git(releaseRoot, "fetch", trustedRoot, "main:refs/remotes/origin/main");
      return sha;
    };
    // Gates and release helpers upload nothing.
    const changedGate = write(".github/scripts/require-cms-release-sources.mjs", "Changed trusted authorization gate");
    expect(await fingerprintWorkerUpload(changedGate, changedGate, deps)).toBe(original);
    const changedRender = write("scripts/render-development-config.mjs", "Changed render step");
    expect(await fingerprintWorkerUpload(releaseSha, changedRender, deps)).not.toBe(original);
    const changedUpload = write("scripts/deploy-cms-api-worker.mjs", "Changed upload step");
    expect(await fingerprintWorkerUpload(changedUpload, releaseSha, deps)).not.toBe(original);
  });
  it("keeps a reviewed ancestor NEW and its release checks after trusted main advances", () => {
    expect(requireReleaseSource({ sha: releaseSha, cwd: releaseRoot })).toBe(releaseSha);
    execFileSync(process.execPath, [join(trustedRoot, ".github/scripts/require-cms-release-sources.mjs")], {
      cwd: releaseRoot,
      env: { ...process.env, CMS_RELEASE_CHECKS_SHA: releaseSha, CMS_TRUSTED_WORKFLOW_SHA: trustedWorkflowSha, RUNNER_TEMP: root },
    });
    expect(JSON.parse(readFileSync(join(root, "cms-release-sources.json"), "utf8"))).toEqual({
      schemaVersion: 1, deploySha: releaseSha, releaseChecksSha: releaseSha, trustedWorkflowSha, releaseChecksContractVersion: 1,
    });
    // The smoke gate refuses to run from a later main tree.
    mkdirSync(join(releaseRoot, ".cms-smoke-gate"));
    cpSync(join(trustedRoot, "scripts"), join(releaseRoot, ".cms-smoke-gate/scripts"), { recursive: true });
    expect(() => execFileSync(process.execPath, [".cms-smoke-gate/scripts/smoke-cms-functions.mjs"], {
      cwd: releaseRoot, stdio: ["ignore", "pipe", "pipe"],
    })).toThrow("Later main smoke must not run");
  });

  it.each(["", "main", "a".repeat(7)])("refuses an omitted or moving release ref %j", releaseSha => {
    expect(() => requireCmsReleaseSources({ releaseSha, trustedWorkflowSha, releaseRoot, trustedRoot })).toThrow("explicit full SHA");
  });
  it.each(["scripts/component-runner.mjs", "scripts/lib/deployment-components.mjs", "scripts/lib/functions-retirement.mjs", "scripts/retire-cms-functions.mjs",
    "scripts/lib/functions-contracts.mjs", "scripts/compile-functions-contracts.mjs"])("refuses an untracked replacement for %s", file => {
    rmSync(join(releaseRoot, file));
    releaseSha = commit(releaseRoot, "Source without component dispatcher input");
    writeFileSync(join(releaseRoot, file), "throw new Error('untracked replacement');\n");
    expect(() => requireCmsReleaseSources({ releaseSha, trustedWorkflowSha, releaseRoot, trustedRoot })).toThrow(file);
  });
  it.each(["missing contract", "unsupported contract", "missing receipt helper", "untracked receipt helper", "missing Admin boot",
    "stale IAM validator", "stale lifecycle validator"])("refuses a clean selected source with %s before mutation", kind => {
    if (kind.endsWith("receipt helper")) rmSync(join(releaseRoot, "scripts/cms-component-receipt.mjs"));
    else if (kind === "missing Admin boot") writeFileSync(join(releaseRoot, "admin/package.json"), "{}");
    else if (kind.startsWith("stale")) writeFileSync(join(releaseRoot, "scripts", kind.includes("IAM") ? "check-cms-secret-iam.mjs" : "assert-r2-lifecycle.mjs"), "// Stale native policy\n");
    else writeFileSync(join(releaseRoot, ".github/cms-deploy-compatibility.json"), JSON.stringify({ contracts: kind === "missing contract" ? {} : { cmsReleaseChecks: { version: 2 } } }));
    releaseSha = commit(releaseRoot, `Unsupported source: ${kind}`);
    if (kind === "untracked receipt helper") writeFileSync(join(releaseRoot, "scripts/cms-component-receipt.mjs"), "export {};\n");
    expect(() => requireCmsReleaseSources({ releaseSha, trustedWorkflowSha, releaseRoot, trustedRoot })).toThrow(
      kind.startsWith("stale") ? "trusted native validator" : kind.endsWith("receipt helper") ? "scripts/cms-component-receipt.mjs" : kind === "missing Admin boot" ? "test:boot" : "cmsReleaseChecks",
    );
  });
  it.each(["release", "trusted", "dirty release", "dirty trusted"])("refuses %s identity drift", kind => {
    if (kind === "release") releaseSha = trustedWorkflowSha;
    if (kind === "trusted") trustedWorkflowSha = releaseSha;
    if (kind === "dirty release" || kind === "dirty trusted") {
      writeFileSync(join(kind === "dirty release" ? releaseRoot : trustedRoot, "functions/index.js"), "changed\n");
    }
    expect(() => requireCmsReleaseSources({ releaseSha, trustedWorkflowSha, releaseRoot, trustedRoot })).toThrow("clean and equal its pinned SHA");
  });

});

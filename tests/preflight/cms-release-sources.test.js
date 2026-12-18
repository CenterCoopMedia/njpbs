import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cms-release-sources-"));
  releaseRoot = join(root, "release");
  trustedRoot = join(root, "trusted");
  for (const path of ["scripts/deploy-cms-api-worker.mjs", "scripts/render-development-config.mjs", "config/development-inputs.json"]) {
    mkdirSync(join(releaseRoot, path, ".."), { recursive: true });
    cpSync(join(repoRoot, path), join(releaseRoot, path));
  }
  git(releaseRoot, "init", "-b", "main");
  releaseSha = commit(releaseRoot, "Reviewed release");
  cpSync(releaseRoot, trustedRoot, { recursive: true });
  writeFileSync(join(trustedRoot, "later.txt"), "Later trusted main change\n");
  trustedWorkflowSha = commit(trustedRoot, "Later trusted main change");
  git(releaseRoot, "fetch", trustedRoot, "main:refs/remotes/origin/main");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("CMS Worker upload fingerprint", () => {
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
    const changedGate = write(".github/scripts/require-release-source.mjs", "Changed trusted authorization gate");
    expect(await fingerprintWorkerUpload(changedGate, changedGate, deps)).toBe(original);
    const changedRender = write("scripts/render-development-config.mjs", "Changed render step");
    expect(await fingerprintWorkerUpload(releaseSha, changedRender, deps)).not.toBe(original);
    const changedUpload = write("scripts/deploy-cms-api-worker.mjs", "Changed upload step");
    expect(await fingerprintWorkerUpload(changedUpload, releaseSha, deps)).not.toBe(original);
  });
});

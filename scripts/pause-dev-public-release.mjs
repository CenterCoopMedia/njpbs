#!/usr/bin/env node
import { assertDevelopmentSource } from "./render-development-config.mjs";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

// Protected prelaunch boundary: only built-ins run before the exact source
// check. Follow the deployment configuration before opening FDs.
function checkPacket(args) {
  if (![4, 5].includes(args.length) || args[0] !== "--packet" || !args[1] || args[2] !== "--packet-digest" ||
      !/^[a-f0-9]{64}$/.test(args[3] ?? "") || args.length === 5 && !["--apply", "--readback"].includes(args[4])) throw new Error();
  const bytes = readFileSync(args[1]);
  if (!bytes.length || bytes.length > 256 * 1024 || createHash("sha256").update(bytes).digest("hex") !== args[3]) throw new Error();
  const packet = JSON.parse(bytes.toString("utf8")), sha = packet.operatorCommitSha;
  if (!/^[a-f0-9]{40}$/.test(sha ?? "") || packet.attempt?.environment !== "development" ||
      packet.attempt.projectId !== "njpbs-site-dev" || packet.credentialIdentity?.projectId !== "njpbs-site-dev") throw new Error();
  const options = { cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } };
  const git = args => execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], options).trim();
  if (git(["rev-parse", "HEAD"]) !== sha || !assertDevelopmentSource(options.cwd) ||
      git(["rev-parse", "HEAD^{tree}"]) !== git(["rev-parse", `${sha}^{tree}`])) throw new Error();
}
export function writePauseResult(result) {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.stop) {
    process.stderr.write(`STOP: original development pause failed; drain is not complete. Preserve the packet; optional recovery owner #${result.recoveryIssue} is scripts/development-install/09a-public-pause-recovery.sh. See current ownership in JSON.\n`);
    process.exitCode = 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  (async () => {
    const args = process.argv.slice(2); checkPacket(args);
    const { runDevPublicReleasePauseOperator } = await import("./lib/dev-public-release-pause-operator.mjs");
    writePauseResult(await runDevPublicReleasePauseOperator(args));
  })().catch(error => {
    // The mark of functions/lib/operator-refusal.js, read without loading it before the source check.
    if (error instanceof Error && Object.getOwnPropertyDescriptor(error, Symbol.for("njpbs.operator-refusal"))?.value === true) {
      process.stderr.write(`${error.message}\n`);
    }
    process.stderr.write("Development public pause/drain was not confirmed; preserve the packet and use --readback with the original attempt\n");
    process.exitCode = 1;
  });
}

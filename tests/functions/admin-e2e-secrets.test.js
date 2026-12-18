// Functions test group: unit
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ADMIN_E2E_FUNCTIONS_SECRETS } from "../../scripts/lib/admin-e2e-guard.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

// The secrets that the emulator resolves: the bindings of every exported Function, loaded with the
// environment that prepare-emulator-env.mjs writes to functions/.env.local.
function emulatorBoundSecrets() {
  const env = Object.fromEntries(
    readFileSync(`${repoRoot}scripts/fixtures/functions-emulator.env.example`, "utf8")
      .split(/\r?\n/)
      .map((line) => /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line))
      .filter(Boolean)
      .map(([, key, value]) => [key, value]),
  );
  const probe = `
    const api = require(require("node:path").resolve("functions/index.js"));
    const keys = new Set();
    for (const name of Object.keys(api)) {
      for (const item of api[name]?.__endpoint?.secretEnvironmentVariables ?? []) keys.add(item.key);
    }
    process.stdout.write(JSON.stringify([...keys].sort()));
  `;
  return JSON.parse(execFileSync(process.execPath, ["-e", probe], {
    cwd: repoRoot,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GCLOUD_PROJECT: "demo-njpbs", ...env },
    timeout: 15000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }));
}

describe("Admin E2E Functions secret override", () => {
  it("covers every secret that an emulator Function binds", () => {
    const bound = emulatorBoundSecrets();
    expect(bound).toContain("CMS_EDGE_ORIGIN_SECRET");
    expect(bound.filter((name) => !(name in ADMIN_E2E_FUNCTIONS_SECRETS))).toEqual([]);
  });
});

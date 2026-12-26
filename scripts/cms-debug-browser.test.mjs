import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const launcher = fileURLToPath(new URL("./cms-debug-browser.sh", import.meta.url));

test("browser launcher keeps MCP input separate from the configured credential pipe", () => {
  const directory = mkdtempSync(join(tmpdir(), "browser-launcher-"));
  try {
    writeFileSync(
      join(directory, "pass"),
      `#!/usr/bin/python3
import sys
assert sys.argv[1:] == ['show', '--', 'example/service/credential']
assert sys.stdin.read() == ''
print('fixture-credential')
`,
      { mode: 0o700 },
    );
    writeFileSync(
      join(directory, "node"),
      `#!/usr/bin/python3
import json, os, sys
credential = os.read(3, 4096).decode().strip()
rpc = sys.stdin.read()
print(json.dumps({'separate': credential == 'fixture-credential', 'rpc': rpc == 'rpc-control'}))
`,
      { mode: 0o700 },
    );
    const result = spawnSync("bash", [launcher], {
      encoding: "utf8",
      input: "rpc-control",
      timeout: 5_000,
      env: { PATH: `${directory}:/usr/bin:/bin`, CMS_DEBUG_BROWSER_CREDENTIAL_REF: "example/service/credential" },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { separate: true, rpc: true });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("browser launcher reads no production credential when the caller check refuses", () => {
  const home = mkdtempSync(join(tmpdir(), "browser-launcher-caller-"));
  try {
    const installed = join(home, ".local/lib/jawn-ops/access");
    mkdirSync(installed, { recursive: true });
    const checkExits = (status) =>
      writeFileSync(
        join(installed, "admin_caller.py"),
        `import sys\nprint('caller refused', file=sys.stderr)\nsys.exit(${status})\n`,
      );
    // The launcher reads pass through a pipe, so only a file shows that it ran.
    for (const name of ["pass", "node"])
      writeFileSync(join(home, name), `#!/bin/sh\n: > "$HOME/${name}-ran"\n`, { mode: 0o700 });
    const run = (extra) =>
      spawnSync("setsid", ["--wait", "bash", launcher], {
        encoding: "utf8",
        input: "",
        timeout: 5_000,
        env: {
          HOME: home,
          PATH: `${home}:/usr/bin:/bin`,
          CMS_DEBUG_BROWSER_CREDENTIAL_REF: "example/service/credential",
          ...extra,
        },
      });
    // 3 is a refusal. With any other failure, a caller without a terminal is refused too.
    for (const status of [3, 1]) {
      checkExits(status);
      const production = run({});
      assert.deepEqual([production.status, production.stdout], [1, ""]);
      assert.match(production.stderr, /^caller refused\n/);
      assert.ok(!existsSync(join(home, "pass-ran")) && !existsSync(join(home, "node-ran")));
    }
    const development = run({
      CMS_DEBUG_BROWSER_TARGET: "development",
      CMS_DEBUG_BROWSER_ACCESS_REF: "example/service/access",
    });
    assert.equal(development.status, 0, development.stderr);
    assert.ok(existsSync(join(home, "node-ran")));
    checkExits(0);
    rmSync(join(home, "node-ran"));
    assert.equal(run({}).status, 0);
    assert.ok(existsSync(join(home, "node-ran")));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("browser launcher refuses an absent credential reference before starting a process", () => {
  const result = spawnSync("bash", [launcher], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 5_000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Configure CMS_DEBUG_BROWSER_CREDENTIAL_REF/);
});

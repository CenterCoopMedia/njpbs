import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const fixture = fileURLToPath(new URL("../fixtures/read-only-transaction-cli.mjs", import.meta.url));
let directory;
afterEach(() => directory && rmSync(directory, { recursive: true }));

it("reports a failed first read-only transaction read as a bounded refusal after cleanup", () => {
  directory = mkdtempSync(join(tmpdir(), "read-only-transaction-"));
  const marker = join(directory, "cleanup");
  const secret = "SYNTHETIC-SDK-PAYLOAD-7f3c";
  const child = spawnSync(process.execPath, [fixture, marker, secret], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    timeout: 30_000,
  });
  const output = child.stdout + child.stderr;

  expect(child.status).toBe(1);
  expect(existsSync(marker)).toBe(true);
  expect(output).not.toContain(secret);
  expect(output).not.toContain("synthetic SDK failure");
  expect(output).not.toMatch(/\n\s+at /);
  expect(child.stdout).toBe("");
  expect(JSON.parse(child.stderr)).toEqual({
    success: false,
    readOnly: true,
    error: "The read-only Article and Post inventory failed.",
  });
});

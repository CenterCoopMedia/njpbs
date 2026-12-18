#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const vitestEntry = join(repoRoot, "node_modules", "vitest", "vitest.mjs");
const shard = (process.env.VITEST_SHARD_ARGS ?? "").trim();
const filters = process.argv.slice(2);
const group = ["--unit", "--emulator", "--functions"].includes(filters[0]) ? filters.shift() : null;
// Concurrent transactions on one document deadlock in the Firestore emulator.
// Each deadlock waits for its fixed 2 s lock timeout, and the Admin SDK then
// backs off up to 2 s, 3 s, ... before a retry. Two or three rounds exceed
// Vitest's 5 s default, so the emulator suite gets a larger budget.
const args = ["run", "--testTimeout=20000"];
args.push(group === "--unit" ? "--maxWorkers=2" : "--no-file-parallelism");

if (shard) {
  const match = /^--shard=([1-9]\d*)\/([1-9]\d*)$/.exec(shard);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index > count) {
    throw new Error("VITEST_SHARD_ARGS must use --shard=<index>/<count>");
  }
  args.push(shard);
}

if (filters.some((filter) => !filter.startsWith("tests/functions/") || filter.includes(".."))) {
  throw new Error("Functions test filters must be paths under tests/functions/");
}

function listedFiles(name, files) {
  const listed = /^(?:tests\/functions\/[\w-]+|admin\/tests\/functions)\.test\.[cm]?[jt]sx?$/;
  if (!Array.isArray(files) || !files.length || files.some((file) => typeof file !== "string" || !listed.test(file))) {
    throw new Error(`Functions ${name} must list Functions test files`);
  }
  return files;
}
const readList = (name) => JSON.parse(readFileSync(join(repoRoot, "tests/functions", name), "utf8"));

// A test file joins the emulator-free unit group when its first line is the
// unit marker. Every other Functions test file runs with the emulators, so a
// file without the marker still runs and is never skipped.
const UNIT_MARKER = "// Functions test group: unit";
function markedUnitFiles() {
  const candidates = readdirSync(join(repoRoot, "tests/functions"))
    .filter((name) => /\.test\.[cm]?[jt]sx?$/.test(name))
    .map((name) => `tests/functions/${name}`)
    .concat("admin/tests/functions.test.ts");
  const files = candidates.filter(
    (file) => readFileSync(join(repoRoot, file), "utf8").split(/\r?\n/, 1)[0] === UNIT_MARKER,
  );
  if (!files.length) throw new Error("No Functions test file starts with the unit marker");
  return files;
}

function vitest(extra) {
  const result = spawnSync(process.execPath, [vitestEntry, ...args, ...extra], {
    cwd: repoRoot,
    env: process.env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Functions tests stopped by ${result.signal}`);
  return result.status ?? 1;
}

if (group && filters.length && group !== "--emulator") {
  throw new Error(`Run the whole Functions ${group.slice(2)} group without path filters`);
}
const unitFiles = group ? markedUnitFiles() : [];
const functionsList = group ? readList("functions-emulator-files.json") : {};
const triggerFiles = group ? listedFiles("trigger files", functionsList.triggers) : [];
const handlerFiles = group ? listedFiles("handler files", functionsList.handlers) : [];

if (group === "--functions") {
  // The handler files call Functions over HTTP and never read a trigger's
  // result, so they run with background triggers off. Re-enabling triggers
  // reloads every Functions definition, so the trigger files run first.
  const hub = process.env.FIREBASE_EMULATOR_HUB;
  if (!/^127\.0\.0\.1:\d+$/.test(hub ?? "")) throw new Error("The Functions group requires the local emulator hub");
  const status = vitest(triggerFiles);
  const disabled = await fetch(`http://${hub}/functions/disableBackgroundTriggers`, { method: "PUT" });
  if (!disabled.ok) throw new Error(`Disabling Functions background triggers failed with HTTP ${disabled.status}`);
  const handlerStatus = vitest(handlerFiles);
  process.exitCode = status || handlerStatus;
} else if (group === "--unit") {
  process.exitCode = vitest(unitFiles);
} else {
  // The in-process group runs without the Functions emulator: no Functions
  // load and no background triggers on its Firestore writes.
  const excluded = group ? [...unitFiles, ...triggerFiles, ...handlerFiles] : [];
  process.exitCode = vitest([
    ...excluded.flatMap((file) => ["--exclude", file]),
    ...(filters.length ? filters : ["tests/functions"]),
  ]);
}

// Why: twelve releases died on a timer nobody listed (Nov. 24, 2026). A timer
// on the release path decides state by the clock instead of by the event it
// stands for. This test keeps new ones out and counts the rest.
// Each change that removes sites runs
//   node tests/scripts/release-path-files.mjs --write-remaining
// so the remaining counts only go down. The test counts sites per file, not
// per line: a key by line or line text fails on every edit near a counted line
// and is rewritten by the same command, so it would not stop a swap either.
// Delete this test, release-path-files.mjs
// and the remaining file when the remaining file is {}:
// https://github.com/CenterCoopMedia/njpbs/issues/651
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { CODE_CONSTRUCTS, REMAINING, ROOT, countByFile, listReleasePathFiles, timeSites } from "./release-path-files.mjs";

const files = listReleasePathFiles();
const sites = timeSites(files);

test("no release-path file adds a time construct", () => {
  const remaining = JSON.parse(readFileSync(join(ROOT, REMAINING), "utf8"));
  const counts = countByFile(sites);
  const grown = Object.entries(counts).filter(([file, count]) => count > (remaining[file] ?? 0));
  assert.deepEqual(grown.flatMap(([file]) => sites.filter(site => site.file === file)
    .map(site => `${site.file}:${site.line} ${site.construct}: ${site.text}`)), [],
  "End the wait on the state or record it stands for, not on a clock or a count (#651)");
  const shrunk = Object.keys(remaining).filter(file => (counts[file] ?? 0) < remaining[file]);
  assert.deepEqual(shrunk, [], "Sites were removed: run node tests/scripts/release-path-files.mjs --write-remaining");
});

test("the release path includes the workflow commands under site/scripts", () => {
  for (const path of ["site/scripts/cms-dev-publication.mjs", "site/scripts/activate-public-worker-candidate.ts"]) assert.ok(files.includes(path), `${path} is on the release path`);
});

test("the release path includes every adapter the component runner loads by name", async () => {
  const { DEPLOYMENT_COMPONENTS } = await import(join(ROOT, "scripts/lib/deployment-components.mjs"));
  const adapters = new Set(Object.values(DEPLOYMENT_COMPONENTS).flatMap(row => Object.values(row.operations)).flatMap(adapter => adapter.module ?? []));
  assert.ok(adapters.size > 1);
  for (const module of adapters) assert.ok(files.includes(`scripts/${module}`), `scripts/${module} is on the release path`);
});

test("the release path includes the publisher Worker and its imports", () => {
  for (const path of ["publisher/worker.ts", "publisher/withdrawal-catalog.ts"]) assert.ok(files.includes(path), `${path} is on the release path`);
});

test("an attempt cap counts at any limit above one", () => {
  const cap = new Map(CODE_CONSTRUCTS).get("attempt cap");
  for (const line of ["attempt <= 3", "attempt <= 10", "tries < 12", "attempts >= 100"]) assert.match(line, cap);
  for (const line of ["attempt <= 1", "attempts > 0"]) assert.doesNotMatch(line, cap);
});

test("the release path includes the shell scripts and child processes that code runs by name", () => {
  for (const path of ["scripts/resolve-media-purge.sh", "scripts/resolve-cost-ledger-pulls.sh", "scripts/lib/rehearsal-qualification-child.mjs"]) {
    assert.ok(files.includes(path), `${path} is on the release path`);
  }
});

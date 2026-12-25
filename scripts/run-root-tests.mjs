#!/usr/bin/env node
// Runs every root tests/*.test.{ts,mjs,js} file that no named CI step runs.
// A new root test runs in Firebase CI by default; it needs no list entry.
// Files with a node:test import run under `node --test`; the rest run under
// the root Vitest config. Pass --list to print the plan without running it.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// Root tests that a named step already runs, and the file that names each one.
// The runner refuses to start when an owner no longer names its file, so a
// test removed from its step returns here instead of leaving CI.
export const OWNED_ROOT_TESTS = {
  "tests/data-figure.test.ts": ".github/workflows/firebase-ci.yml",
  "tests/datasets-contract.test.ts": ".github/workflows/firebase-ci.yml",
  "tests/dev-cms-config.test.mjs": ".github/workflows/firebase-ci.yml",
  "tests/dev-preview-gateways.test.ts": ".github/workflows/firebase-ci.yml",
  "tests/dev-setup-check.test.mjs": ".github/workflows/firebase-ci.yml",
  "tests/prepare-dev-preview-renderer.test.mjs": ".github/workflows/firebase-ci.yml",
  "tests/repository-identity.test.mjs": ".github/workflows/ci.yml",
  // test:public-worker
  "tests/public-background-runtime.test.ts": "package.json",
  "tests/public-worker.test.ts": "workers/vitest.public-worker.config.mts",
  "tests/public-archive-author.test.ts": "workers/vitest.public-worker.config.mts",
  "tests/public-archive-lists.test.ts": "workers/vitest.public-worker.config.mts",
  "tests/public-archive-podcast.test.ts": "workers/vitest.public-worker.config.mts",
  "tests/public-archive-search.test.ts": "workers/vitest.public-worker.config.mts",
  "tests/public-archive-topic.test.ts": "workers/vitest.public-worker.config.mts",
  "tests/ended-sections.test.ts": "workers/vitest.public-worker.config.mts",
  "tests/public-copy-addresses.test.ts": "workers/vitest.public-worker.config.mts",
  "tests/preview-worker.test.ts": "workers/vitest.preview-worker.config.mts",
  // test:staff-sites
  "tests/dev-preview-staff-origin.test.ts": "package.json",
  "tests/dev-staff-origin.test.ts": "package.json",
  "tests/durable-post-withdrawals.test.ts": "package.json",
  "tests/live-blog-feed.test.ts": "package.json",
  "tests/post-withdrawal-retirement-prep.test.ts": "package.json",
  "tests/record-background-routing.test.ts": "package.json",
  "tests/staff-site-worker.test.ts": "package.json",
  "tests/transitional-post-read-worker.test.ts": "package.json",
};

const ROOT_TEST = /^[\w.-]+\.test\.(?:ts|mjs|js)$/;
// Line-anchored so an import inside a fixture string does not count.
const NODE_TEST_IMPORT = /^import\b[^;]*\bfrom\s+["']node:test["']/m;

/** Plan the root test run. `read` returns a repository file's text. */
export function planRootTests({ files, read, owned = OWNED_ROOT_TESTS }) {
  const roots = files
    .filter((name) => ROOT_TEST.test(name))
    .map((name) => `tests/${name}`)
    .sort();
  const problems = Object.entries(owned).flatMap(([test, owner]) => {
    if (!roots.includes(test)) return [`${test} is listed as owned but does not exist.`];
    return read(owner).includes(test) ? [] : [`${owner} no longer names ${test}.`];
  });
  const run = roots.filter((test) => !Object.hasOwn(owned, test));
  const node = run.filter((test) => NODE_TEST_IMPORT.test(read(test)));
  return { problems, node, vitest: run.filter((test) => !node.includes(test)) };
}

function main() {
  const read = (path) => readFileSync(join(repoRoot, path), "utf8");
  const plan = planRootTests({ files: readdirSync(join(repoRoot, "tests")), read });
  if (plan.problems.length) {
    for (const problem of plan.problems) console.error(`::error::${problem}`);
    return 1;
  }
  if (process.argv.includes("--list")) {
    console.log(JSON.stringify({ node: plan.node, vitest: plan.vitest }, null, 2));
    return 0;
  }
  const run = (args) => {
    const result = spawnSync(process.execPath, args, { cwd: repoRoot, stdio: "inherit" });
    if (result.error) throw result.error;
    return result.status ?? 1;
  };
  const vitestEntry = join(repoRoot, "node_modules/vitest/vitest.mjs");
  const statuses = [
    plan.node.length ? run(["--test", ...plan.node]) : 0,
    plan.vitest.length ? run([vitestEntry, "run", ...plan.vitest]) : 0,
  ];
  return statuses.find((status) => status !== 0) ?? 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();

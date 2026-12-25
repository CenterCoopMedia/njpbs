#!/usr/bin/env node
// Runs every root tests/*.test.{ts,mjs,js} file that no named CI step runs.
// A root test runs here until a step names it, and again when no step does.
// Files with a node:test import run under `node --test`; the rest run under
// the root Vitest config. Pass --list to print the plan without running it.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const WORKFLOWS = [".github/workflows/ci.yml", ".github/workflows/firebase-ci.yml"];
const NAMED_TEST = /(?<![\w./-])tests\/[\w.-]+\.test\.(?:ts|mjs|js)\b/g;

/** The root tests that a CI step names, in its command, npm script or Vitest config. */
function namedRootTests(read) {
  const scripts = JSON.parse(read("package.json")).scripts;
  // A step with a working directory runs that folder's tests, not the root ones.
  const steps = WORKFLOWS.flatMap((path) => withoutComments(read(path)).split(/^ +- (?=name:|uses:|run:)/m))
    .filter((step) => !step.includes("working-directory:"))
    .join("\n");
  const commands = steps.replace(/\bnpm run ([\w:-]+)/g, (_, name) => scripts[name] ?? "");
  const configs = [...commands.matchAll(/--config (workers\/vitest[\w.-]+)/g)].map(([, path]) =>
    withoutComments(read(path)),
  );
  return new Set([commands, ...configs].join("\n").match(NAMED_TEST));
}

const withoutComments = (text) => text.replace(/^\s*(?:#|\/\/).*$/gm, "");

const ROOT_TEST = /^[\w.-]+\.test\.(?:ts|mjs|js)$/;
// Line-anchored so an import inside a fixture string does not count.
const NODE_TEST_IMPORT = /^import\b[^;]*\bfrom\s+["']node:test["']/m;

/** Plan the root test run. `read` returns a repository file's text. */
export function planRootTests({ files, read }) {
  const roots = files
    .filter((name) => ROOT_TEST.test(name))
    .map((name) => `tests/${name}`)
    .sort();
  const named = namedRootTests(read);
  const problems = [...named]
    .filter((test) => !roots.includes(test))
    .map((test) => `A CI step names ${test}, which does not exist.`);
  const run = roots.filter((test) => !named.has(test));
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

// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, it } from "vitest";
import * as move from "../../packages/content-core/src/spotlight-move";

const root = path.resolve(import.meta.dirname, "../..");
const compiled: typeof move = createRequire(import.meta.url)("../../functions/lib/spotlight-move.js");

/** This check keeps development out of the production media bucket. The move does not change it. */
const OTHER_RULE = "site/scripts/run-cms-publication-cloud.ts";

/** A place that decides by the environment name, close to words about the NJ Spotlight section. */
function ownChecks(source: string): string[] {
  const lines = source.split("\n");
  return lines.filter((line, index) => {
    if (!/(?:[!=]==\s*"development"|"development"\s*[!=]==|\bDEVELOPMENT\b|\bisDev\b)/.test(line)) return false;
    // The words on this line and on the next lines of the same expression.
    return /spotlight|archive/i.test(lines.slice(index, index + 3).join("\n"));
  });
}

it("switches the NJ Spotlight section in one place", () => {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "functions",
      "cms-api/src",
      "workers/src",
      "site/src",
      "site/scripts",
      "packages/content-core/src",
      "admin/src",
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => file !== OTHER_RULE && /\.(?:[cm]?js|tsx?|astro)$/.test(file));
  const found = files.flatMap((file) =>
    ownChecks(readFileSync(path.join(root, file), "utf8")).map((line) => `${file}: ${line.trim()}`),
  );
  expect(found, "Use spotlight-move.ts for the NJ Spotlight section").toEqual([]);
});

it("finds a new place that tests the environment name by itself", () => {
  expect(ownChecks('const spotlight = env.NAME === "development";')).toHaveLength(1);
  expect(
    ownChecks('if (target.environment === "development") {\n  return archiveStoryResponse(request);'),
  ).toHaveLength(1);
  expect(ownChecks('const origin = name === "development" ? DEV : LIVE;')).toEqual([]);
});

it("is on in development only, in the shared code and in Functions", () => {
  const environments = ["development", "production", "", undefined, null];
  for (const step of [move.spotlightPages, move.spotlightMoved, compiled.spotlightPages, compiled.spotlightMoved]) {
    expect(environments.map((name) => step(name))).toEqual([true, false, false, false, false]);
    // On the day of the step. Some sides have no environment name on production.
    const both = ["development", "production"];
    expect(environments.map((name) => step(name, both))).toEqual([true, true, true, true, false]);
  }
});

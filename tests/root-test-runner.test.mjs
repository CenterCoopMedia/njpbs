import assert from "node:assert/strict";
import test from "node:test";
import { planRootTests } from "../scripts/run-root-tests.mjs";

const files = {
  "tests/owned.test.ts": "import { it } from \"vitest\";",
  "tests/new.test.ts": "import { it } from \"vitest\";",
  "tests/plain.test.mjs": "import test from 'node:test';",
  // A node:test import inside a fixture string is not the file's runner.
  "tests/fixture.test.mjs": "import { it } from 'vitest';\nconst program = `import { mock } from 'node:test';`;",
  "package.json": "\"test:x\": \"vitest run tests/owned.test.ts\"",
};
const read = (path) => files[path];
const names = ["owned.test.ts", "new.test.ts", "plain.test.mjs", "fixture.test.mjs", "helper.ts", "fixtures"];

test("runs every root test that no named step owns, split by runner", () => {
  const plan = planRootTests({ files: names, read, owned: { "tests/owned.test.ts": "package.json" } });
  assert.deepEqual(plan, {
    problems: [],
    node: ["tests/plain.test.mjs"],
    vitest: ["tests/fixture.test.mjs", "tests/new.test.ts"],
  });
});

test("refuses an owner that no longer names its test", () => {
  const plan = planRootTests({ files: names, read, owned: { "tests/new.test.ts": "package.json" } });
  assert.deepEqual(plan.problems, ["package.json no longer names tests/new.test.ts."]);
});

test("refuses an owned entry for a missing test", () => {
  const plan = planRootTests({ files: names, read, owned: { "tests/gone.test.ts": "package.json" } });
  assert.deepEqual(plan.problems, ["tests/gone.test.ts is listed as owned but does not exist."]);
});

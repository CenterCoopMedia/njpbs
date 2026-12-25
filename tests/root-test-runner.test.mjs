import assert from "node:assert/strict";
import test from "node:test";
import { planRootTests } from "../scripts/run-root-tests.mjs";

const files = {
  "tests/new.test.ts": "import { it } from \"vitest\";",
  "tests/plain.test.mjs": "import test from 'node:test';",
  // A node:test import inside a fixture string is not the file's runner.
  "tests/fixture.test.mjs": "import { it } from 'vitest';\nconst program = `import { mock } from 'node:test';`;",
  "package.json": JSON.stringify({
    scripts: {
      "test:worker": "vitest run --config workers/vitest.worker.config.mts && vitest run tests/script.test.ts",
      "test:local": "vitest run tests/new.test.ts",
    },
  }),
  "workers/vitest.worker.config.mts": "include: [\n  // tests/new.test.ts\n  \"tests/config.test.ts\",\n]",
  ".github/workflows/ci.yml": `
      - name: Named here
        run: >-
          node --test
          tests/step.test.mjs
      - name: Tests of another folder
        working-directory: site
        run: npx vitest run tests/new.test.ts
`,
  ".github/workflows/firebase-ci.yml": `
      # tests/new.test.ts
      - run: npm run test:worker
`,
};
const read = (path) => files[path];
const named = ["step.test.mjs", "script.test.ts", "config.test.ts"];
const names = [...named, "new.test.ts", "plain.test.mjs", "fixture.test.mjs", "helper.ts", "fixtures"];

test("runs every root test that no CI step names, split by runner", () => {
  assert.deepEqual(planRootTests({ files: names, read }), {
    problems: [],
    node: ["tests/plain.test.mjs"],
    vitest: ["tests/fixture.test.mjs", "tests/new.test.ts"],
  });
});

test("refuses a step that names a missing test", () => {
  const { problems } = planRootTests({ files: names.filter((name) => name !== "config.test.ts"), read });
  assert.deepEqual(problems, ["A CI step names tests/config.test.ts, which does not exist."]);
});
